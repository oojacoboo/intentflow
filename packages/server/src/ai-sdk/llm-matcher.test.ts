import { toToolInputSchema } from '@intentflow/core'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import { llmMatcher } from '../ai-sdk.ts'
import type { ActiveFlow, MatchInput, ToolDefinition } from '../index.ts'
import { collect, createShopServer, customer, thread } from '../testing/fixtures.ts'

type Answer = Extract<
  NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>['doGenerate'],
  { content: unknown }
>
type FinishReason = Answer['finishReason']['unified']

const answer = (content: Answer['content'], finishReason: FinishReason): Answer => ({
  content,
  finishReason: { unified: finishReason, raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
})

const says = (text: string, finishReason: FinishReason = 'stop') =>
  new MockLanguageModelV4({ doGenerate: answer([{ type: 'text', text }], finishReason) })

/** A string is sent as the raw input, so it can be broken JSON */
const callContent = (calls: [toolName: string, input: unknown][]): Answer['content'] =>
  calls.map(([toolName, input], position) => ({
    type: 'tool-call',
    toolCallId: `call-${position}`,
    toolName,
    input: typeof input === 'string' ? input : JSON.stringify(input),
  }))

const calls = (...made: [toolName: string, input: unknown][]) =>
  new MockLanguageModelV4({ doGenerate: answer(callContent(made), 'tool-calls') })

const { registry } = createShopServer()

const input = (text: string, more: Partial<MatchInput> = {}): MatchInput => ({
  text,
  messages: [],
  tools: registry.toToolDefinitions({ session: customer, activeFlow: more.activeFlow?.intentId }),
  ...more,
})

const activeFlow: ActiveFlow = {
  instanceId: 'one',
  intentId: 'order.place',
  title: 'Place Order',
  state: 'review',
  props: { paymentMethods: [{ id: 'pm_1', label: 'Visa' }] },
  context: { paymentId: 'pm_1' },
  dismissable: true,
  events: [
    {
      type: 'SET_SIZE',
      inputSchema: toToolInputSchema(z.object({ size: z.enum(['small', 'large']) })),
    },
    { type: 'CONFIRM' },
  ],
}

const requestTo = (model: MockLanguageModelV4) => {
  expect(model.doGenerateCalls).toHaveLength(1)
  const { prompt, tools = [], ...rest } = model.doGenerateCalls[0]!
  const [system, ...turns] = prompt
  return {
    ...rest,
    instructions: system?.role === 'system' ? system.content : '',
    turns: turns.map(({ role, content }) => [
      role,
      (content as { text?: string }[]).map(({ text }) => text).join(''),
    ]),
    tools: tools.flatMap((tool) => (tool.type === 'function' ? [tool] : [])),
  }
}

describe('what the model answers', () => {
  test('a call for a Flow is a sure candidate, with only what the model gave', async () => {
    const model = calls(['order_place', { drink: 'latte', quantity: null }])
    expect(await llmMatcher({ model }).match(input('a latte'))).toEqual({
      type: 'candidates',
      candidates: [
        { intentId: 'order.place', confidence: 1, entities: { drink: 'latte', quantity: null } },
      ],
    })
  })

  test('a call for an event acts on the active Flow, and its payload cannot change the type', async () => {
    const model = calls(['event_SET_SIZE', { size: 'large', type: 'CONFIRM' }])
    expect(await llmMatcher({ model }).match(input('make it large', { activeFlow }))).toEqual({
      type: 'event',
      event: { type: 'SET_SIZE', size: 'large' },
    })
  })

  test.each<[string, [string, unknown][], object]>([
    ['alone', [['dismiss_flow', {}]], { type: 'dismiss' }],
    [
      'naming the next Flow',
      [['dismiss_flow', { next_tool: 'order_track', next_input: { orderId: '7' } }]],
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.track', entities: { orderId: '7' } } },
    ],
    [
      'beside a call for the next Flow',
      [
        ['order_track', { orderId: '7' }],
        ['dismiss_flow', {}],
      ],
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.track', entities: { orderId: '7' } } },
    ],
    [
      'twice, naming the same Flow as the call beside it',
      [
        ['dismiss_flow', { next_tool: 'order_track', next_input: { orderId: '7' } }],
        ['order_track', { orderId: '7' }],
        ['dismiss_flow', {}],
      ],
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.track', entities: { orderId: '7' } } },
    ],
    [
      'with no next Flow, spelled out',
      [['dismiss_flow', { next_tool: null }]],
      { type: 'dismiss' },
    ],
  ])('dismiss_flow %s', async (_, made, expected) => {
    const result = await llmMatcher({ model: calls(...made) }).match(input('no', { activeFlow }))
    expect(result).toEqual(expected)
  })

  test('ask_clarification becomes a question, whose options start a Flow or answer in words', async () => {
    const model = calls([
      'ask_clarification',
      {
        message: ' Which one? ',
        options: [
          {
            label: 'Order',
            description: 'A new one',
            tool: 'order_place',
            input: { drink: 'latte' },
          },
          { label: 'Something else', tool: 'order_refund' },
          { description: 'no label' },
          'not an option',
          { label: 'Nothing' },
          { label: 'One too many' },
        ],
      },
    ])
    expect(await llmMatcher({ model }).match(input('coffee'))).toEqual({
      type: 'clarify',
      clarify: {
        message: 'Which one?',
        options: [
          {
            label: 'Order',
            description: 'A new one',
            intentId: 'order.place',
            entities: { drink: 'latte' },
          },
          { label: 'Something else', text: 'Something else' },
          { label: 'Nothing', text: 'Nothing' },
        ],
      },
    })

    const bare = calls(['ask_clarification', { message: 'Which size?', options: 'large' }])
    expect(await llmMatcher({ model: bare }).match(input('coffee'))).toEqual({
      type: 'clarify',
      clarify: { message: 'Which size?' },
    })
  })

  test('no call is a reply', async () => {
    const result = await llmMatcher({ model: says('Good morning!') }).match(input('hi'))
    expect(result).toEqual({ type: 'reply', text: 'Good morning!' })
  })
})

const match = (...made: [string, unknown][]) =>
  llmMatcher({ model: calls(...made) }).match(input('both', { activeFlow }))

const whatFirst = {
  type: 'clarify',
  clarify: { message: 'That is more than one thing. What should I do first?' },
}

describe('several calls in one answer', () => {
  test('different Flows are candidates of equal confidence, so the server asks', async () => {
    expect(await match(['menu_browse', {}], ['order_track', { orderId: '7' }])).toEqual({
      type: 'candidates',
      candidates: [
        { intentId: 'menu.browse', confidence: 1, entities: {} },
        { intentId: 'order.track', confidence: 1, entities: { orderId: '7' } },
      ],
    })
  })

  test('the same Flow twice is one candidate, with the first entities', async () => {
    expect(
      await match(['order_place', { drink: 'latte' }], ['order_place', { drink: 'espresso' }]),
    ).toEqual({
      type: 'candidates',
      candidates: [{ intentId: 'order.place', confidence: 1, entities: { drink: 'latte' } }],
    })
  })

  test.each<[string, [string, unknown]]>([
    ['another event', ['event_SET_SIZE', { size: 'large' }]],
    ['a Flow', ['menu_browse', {}]],
    ['closing the Flow', ['dismiss_flow', {}]],
    ['an event with broken input', ['event_SET_SIZE', '{"size":"lar']],
    ['an event that does not exist', ['event_SET_MILK', { milk: 'oat' }]],
    ['a question without words', ['ask_clarification', {}]],
  ])('an event beside %s is a question; nothing is sent', async (_, other) => {
    expect(await match(['event_CONFIRM', {}], other)).toEqual(whatFirst)
    expect(await match(other, ['event_CONFIRM', {}])).toEqual(whatFirst)
  })

  test('a Flow does not open in place of an event whose input is broken', async () => {
    expect(await match(['event_SET_SIZE', '{"size":"lar'], ['menu_browse', {}])).toEqual(whatFirst)
  })

  test.each<[string, [string, unknown][]]>([
    [
      'the next Flow has broken input',
      [
        ['dismiss_flow', {}],
        ['order_track', '{"orderId":'],
      ],
    ],
    [
      'the next Flow does not exist',
      [
        ['dismiss_flow', {}],
        ['order_refund', {}],
      ],
    ],
    ['it names a next Flow that does not exist', [['dismiss_flow', { next_tool: 'order_refund' }]]],
    [
      'two Flows are to follow',
      [
        ['dismiss_flow', {}],
        ['menu_browse', {}],
        ['order_track', { orderId: '7' }],
      ],
    ],
    [
      'it names another Flow than the call beside it',
      [
        ['dismiss_flow', { next_tool: 'order_track', next_input: { orderId: '7' } }],
        ['menu_browse', {}],
      ],
    ],
    [
      'it is called twice for different Flows',
      [
        ['dismiss_flow', { next_tool: 'order_track' }],
        ['dismiss_flow', { next_tool: 'menu_browse' }],
      ],
    ],
    [
      'it names a next Flow that needs the open one',
      [['dismiss_flow', { next_tool: 'order_rush' }]],
    ],
    [
      'the Flow beside it needs the open one',
      [
        ['dismiss_flow', {}],
        ['order_rush', {}],
      ],
    ],
  ])('the open Flow is not closed when %s', async (_, made) => {
    expect(await match(...made)).toEqual(whatFirst)
  })

  test('a question goes before any action', async () => {
    const question: [string, unknown] = ['ask_clarification', { message: 'Which one?' }]
    expect(await match(['event_CONFIRM', {}], question)).toMatchObject({ type: 'clarify' })
    expect(await match(['order_place', {}], question)).toMatchObject({
      clarify: { message: 'Which one?' },
    })
  })
})

describe('answers that cannot be used', () => {
  test.each<[string, [string, unknown]]>([
    ['a tool that was never offered', ['order_refund', {}]],
    ['an event without an active Flow', ['event_CONFIRM', {}]],
    ['input that is not JSON', ['order_place', '{"drink": "lat']],
    ['a question without words', ['ask_clarification', { message: ' ' }]],
  ])('%s rejects', async (_, made) => {
    await expect(llmMatcher({ model: calls(made) }).match(input('x'))).rejects.toThrow(
      `no usable call: "${made[0]}"`,
    )
  })

  test('an unusable call does not spoil a good one', async () => {
    const model = calls(['order_refund', {}], ['menu_browse', {}])
    expect(await llmMatcher({ model }).match(input('x'))).toMatchObject({
      candidates: [{ intentId: 'menu.browse' }],
    })
  })

  test('input that is not an object counts as none', async () => {
    const model = calls(['order_place', '["latte"]'])
    expect(await llmMatcher({ model }).match(input('x'))).toMatchObject({
      candidates: [{ intentId: 'order.place', entities: {} }],
    })
  })

  test.each<FinishReason>(['length', 'stop', 'error', 'other'])(
    'a call that ends with "%s" is not trusted, nor the text beside it',
    async (finishReason) => {
      const model = new MockLanguageModelV4({
        doGenerate: answer(
          [{ type: 'text', text: 'Ordering it now' }, ...callContent([['order_place', {}]])],
          finishReason,
        ),
      })
      await expect(llmMatcher({ model }).match(input('x'))).rejects.toThrow(
        `finish reason "${finishReason}"`,
      )
    },
  )

  test('text that was cut off is still a reply; no text at all is a failure', async () => {
    const cut = says('We have latte, esp', 'length')
    expect(await llmMatcher({ model: cut }).match(input('x'))).toMatchObject({ type: 'reply' })
    await expect(llmMatcher({ model: says('', 'length') }).match(input('x'))).rejects.toThrow(
      'no usable answer',
    )
    await expect(llmMatcher({ model: says('Half', 'error') }).match(input('x'))).rejects.toThrow(
      'no usable answer',
    )
  })

  test('a refusal is an empty reply, which the server turns into what it can do', async () => {
    const model = says('I was about to', 'content-filter')
    expect(await llmMatcher({ model }).match(input('x'))).toEqual({ type: 'reply', text: '' })
  })

  test('a model error rejects', async () => {
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('overloaded')
      },
    })
    await expect(llmMatcher({ model }).match(input('x'))).rejects.toThrow('overloaded')
  })
})

describe('what the model receives', () => {
  test('one tool for each Flow and a question, by legal names and without forcing a call', async () => {
    const model = says('Hi')
    await llmMatcher({ model }).match(input('hi'))

    const request = requestTo(model)
    expect(request.tools.map(({ name }) => name)).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
      'ask_clarification',
    ])
    expect(request.tools[0]?.description).toContain('Example requests: Order a large latte')
    expect(request.toolChoice).toEqual({ type: 'auto' })
    expect(request.temperature).toBeUndefined()
    expect(request.tools.every(({ strict }) => strict === undefined)).toBe(true)
    expect(request.turns).toEqual([['user', 'hi']])
  })

  test('the active Flow, its events and closing it', async () => {
    const model = says('Hi')
    await llmMatcher({ model, instructions: 'You work for a coffee shop.' }).match(
      input('hi', { activeFlow }),
    )

    const request = requestTo(model)
    expect(request.tools.map(({ name }) => name)).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
      'order_rush',
      'event_SET_SIZE',
      'event_CONFIRM',
      'dismiss_flow',
      'ask_clarification',
    ])
    expect(request.instructions).toContain('You work for a coffee shop.')
    expect(request.instructions).toContain('"Place Order" open, in the state review')
    expect(request.tools.find(({ name }) => name === 'event_SET_SIZE')?.inputSchema).toEqual({
      type: 'object',
      properties: { size: { type: 'string', enum: ['small', 'large'] } },
    })
  })

  test('what the active Flow shows, so that words of the user lead to an id', async () => {
    const model = says('Hi')
    await llmMatcher({ model }).match(input('my Visa', { activeFlow }))
    expect(requestTo(model).instructions).toContain(
      '{"context":{"paymentId":"pm_1"},"props":{"paymentMethods":[{"id":"pm_1","label":"Visa"}]}}',
    )
  })

  test('nothing of what the active Flow shows, on request', async () => {
    const model = says('Hi')
    await llmMatcher({ model, includeActiveFlowData: false }).match(input('hi', { activeFlow }))
    const { instructions } = requestTo(model)
    expect(instructions).toContain('"Place Order" open, in the state review')
    expect(instructions).not.toContain('pm_1')
    expect(instructions).not.toContain('Visa')
  })

  test('only the start of a lot of data, marked as cut and without half a character', async () => {
    const model = says('Hi')
    const start = '{"context":{},"props":{"notes":"'
    const notes = `${'a'.repeat(4000 - start.length - 1)}😀${'b'.repeat(5000)}`
    await llmMatcher({ model }).match(
      input('hi', { activeFlow: { ...activeFlow, context: {}, props: { notes } } }),
    )
    const { instructions } = requestTo(model)
    expect(instructions).toContain('aaa [cut off here: 4000 of 9004 characters]')
    expect(instructions).not.toContain('bbb')
    expect(instructions).not.toMatch(/\p{Surrogate}/u)
  })

  test('a nested state is written out, and a Flow that must be finished cannot be closed', async () => {
    const model = says('Hi')
    const state = { paying: 'card' }
    await llmMatcher({ model }).match(
      input('hi', { activeFlow: { ...activeFlow, state, dismissable: false } }),
    )
    const request = requestTo(model)
    expect(request.instructions).toContain('in the state {"paying":"card"}')
    expect(request.tools.map(({ name }) => name)).not.toContain('dismiss_flow')
  })

  test('schemas demand nothing and show no defaults, but keep the rest', async () => {
    const line = z.object({ drink: z.string() }).meta({ id: 'line' })
    const flowTool: ToolDefinition = {
      name: 'order_place',
      intentId: 'order.place',
      title: 'Place Order',
      description: 'Order drinks',
      examples: [],
      keywords: [],
      inputSchema: toToolInputSchema(
        z.object({
          shop: z.string().describe('Where to pick it up'),
          quantity: z.int().min(1).default(1),
          lines: z.array(line).optional(),
        }),
      ),
    }
    const model = calls(['order_place', { shop: 'Main Street' }])
    const result = await llmMatcher({ model }).match(input('x', { tools: [flowTool] }))

    expect(requestTo(model).tools[0]?.inputSchema).toEqual({
      type: 'object',
      properties: {
        shop: { type: 'string', description: 'Where to pick it up' },
        quantity: { type: 'integer', minimum: 1 },
        lines: { type: 'array', items: { $ref: '#/$defs/line' } },
      },
      $defs: {
        line: expect.objectContaining({
          type: 'object',
          properties: { drink: { type: 'string' } },
          required: ['drink'],
        }),
      },
    })
    expect(result).toMatchObject({ candidates: [{ entities: { shop: 'Main Street' } }] })
    expect(flowTool.inputSchema.required).toEqual(['shop'])
  })

  test('no default is left at any depth, and what is only named "default" stays', async () => {
    const size = z.enum(['small', 'large']).default('small').meta({ id: 'Size' })
    const inputSchema = toToolInputSchema(
      z.object({
        size,
        default: z.string().optional(),
        extras: z
          .array(z.object({ milk: z.string().default('oat'), syrup: z.string() }))
          .meta({ examples: [[{ default: 'kept', syrup: 'vanilla' }]] }),
        when: z.union([z.object({ hour: z.int().default(9) }), z.literal('now')]).optional(),
      }),
    )
    expect(JSON.stringify(inputSchema)).toContain('"default":"small"')

    const model = says('Hi')
    const events = [{ type: 'CHANGE', inputSchema }]
    await llmMatcher({ model }).match(input('x', { activeFlow: { ...activeFlow, events } }))

    const sent = requestTo(model).tools.find(({ name }) => name === 'event_CHANGE')?.inputSchema
    expect(sent).toMatchObject({
      properties: {
        size: { $ref: '#/$defs/Size' },
        default: { type: 'string' },
        extras: {
          items: { properties: { milk: { type: 'string' } }, required: ['syrup'] },
          examples: [[{ default: 'kept', syrup: 'vanilla' }]],
        },
      },
      $defs: { Size: { type: 'string', enum: ['small', 'large'] } },
    })
    const text = JSON.stringify(sent)
    expect(text).not.toContain('"default":"small"')
    expect(text).not.toContain('"default":"oat"')
    expect(text).not.toContain('"default":9')
  })

  test('a Flow that needs the open one can be opened, but not after closing it', async () => {
    const model = says('Hi')
    await llmMatcher({ model }).match(input('hi', { activeFlow }))
    const { tools } = requestTo(model)
    expect(tools.map(({ name }) => name)).toContain('order_rush')
    const dismissTool = tools.find(({ name }) => name === 'dismiss_flow')
    expect(dismissTool?.inputSchema.properties).toMatchObject({
      next_tool: { enum: ['order_place', 'menu_browse', 'order_track'] },
    })
  })

  test('event types that no tool may be named after still lead back to their event', async () => {
    const long = 'A'.repeat(80)
    const events = ['item.add', 'item_add', long, `${long}B`].map((type) => ({ type }))
    const model = calls(['event_item_add_2', {}])
    const result = await llmMatcher({ model }).match(
      input('x', { activeFlow: { ...activeFlow, events } }),
    )
    expect(result).toEqual({ type: 'event', event: { type: 'item_add' } })
    const names = requestTo(model).tools.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    expect(names.filter((name) => !/^[a-zA-Z0-9_-]{1,64}$/.test(name))).toEqual([])
  })

  test('without any Flow to start, no schema has an empty enum', async () => {
    const model = says('Hi')
    await llmMatcher({ model }).match(input('hi', { tools: [], activeFlow }))
    const { tools } = requestTo(model)
    expect(JSON.stringify(tools)).not.toContain('"enum":[]')
    expect(tools.at(-1)?.name).toBe('ask_clarification')
  })

  test('earlier turns come oldest first, up to the limit, and start with the user', async () => {
    const messages = [
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'two' },
      { role: 'user', content: 'three' },
      { role: 'assistant', content: ' ' },
      { role: 'assistant', content: 'four' },
    ] as const
    const turnsWith = async (maxHistory?: number) => {
      const model = says('Hi')
      await llmMatcher({ model, maxHistory }).match(input('five', { messages: [...messages] }))
      return requestTo(model).turns.map(([, text]) => text)
    }
    expect(await turnsWith()).toEqual(['one', 'two', 'three', 'four', 'five'])
    expect(await turnsWith(3)).toEqual(['three', 'four', 'five'])
    expect(await turnsWith(1)).toEqual(['five'])
    expect(await turnsWith(0)).toEqual(['five'])
    expect(() => llmMatcher({ model: says(''), maxHistory: -1 })).toThrow(RangeError)
  })

  test('long earlier turns are cut, and the oldest left out', async () => {
    const messages = Array.from({ length: 20 }, (_, position) => ({
      role: 'user' as const,
      content: `${position}: ${'x'.repeat(100_000)}`,
    }))
    const model = says('Hi')
    await llmMatcher({ model }).match(input('five', { messages }))
    const texts = requestTo(model).turns.map(([, text]) => String(text))
    expect(texts.join('').length).toBeLessThanOrEqual(40_004)
    expect(texts.at(-2)).toMatch(/^19: x+ \[cut off here/)
  })

  test('the settings and the abort signal', async () => {
    const model = says('Hi')
    const { signal } = new AbortController()
    const settings = { maxOutputTokens: 500, reasoning: 'low' } as const
    await llmMatcher({ model, settings }).match(input('hi', { signal }))
    expect(requestTo(model)).toMatchObject({ maxOutputTokens: 500, reasoning: 'low' })
    expect(requestTo(model).abortSignal).toBe(signal)
  })
})

const ask = async (model: MockLanguageModelV4, text: string, openIntentId?: string) => {
  const server = createShopServer({ matcher: llmMatcher({ model }) })
  const opened = openIntentId === undefined ? undefined : await server.open(openIntentId)
  const outputs = await collect(server.flows.prompt({ text, session: customer, threadId: thread }))
  return { ...server, opened, outputs }
}

describe('behind the Flow server', () => {
  test('a call opens the Flow, with null read as not mentioned', async () => {
    const { outputs } = await ask(calls(['order_place', { quantity: 2, size: null }]), 'two lattes')
    expect(outputs.find(({ type }) => type === 'flow')).toMatchObject({
      snapshot: { intentId: 'order.place', props: { quantity: 2 } },
    })
  })

  test('a required entity that the model left out is asked for', async () => {
    const { outputs } = await ask(calls(['order_track', {}]), 'where is it')
    expect(outputs.at(-1)).toMatchObject({ type: 'clarify', clarify: { field: 'orderId' } })
  })

  test('two Flows in one answer become a choice between them', async () => {
    const model = calls(['menu_browse', {}], ['order_track', { orderId: '7' }])
    const { outputs } = await ask(model, 'the menu, and my order')
    expect(outputs.at(-1)).toMatchObject({
      type: 'clarify',
      clarify: { options: [{ intentId: 'menu.browse' }, { intentId: 'order.track' }] },
    })
  })

  test('an order is not placed while part of the request was lost', async () => {
    const model = calls(['event_SET_SIZE', '{"size":"lar'], ['event_CONFIRM', {}])
    const { outputs, shop } = await ask(model, 'make it large and confirm', 'order.place')
    expect(shop.placed).toEqual([])
    expect(outputs.at(-1)).toEqual(whatFirst)
  })

  test('an order stays open when what should follow it is not clear', async () => {
    const model = calls(['dismiss_flow', {}], ['order_track', '{"orderId":'])
    const { outputs, flows, opened } = await ask(
      model,
      'close it, where is my order',
      'order.place',
    )
    expect(outputs.at(-1)).toEqual(whatFirst)
    const { instanceId } = opened!
    expect(await flows.get({ instanceId, session: customer })).toEqual(opened)
  })

  test('an answer that cannot be used is reported, and the user is asked to try again', async () => {
    const { outputs, errors } = await ask(calls(['order_refund', {}]), 'refund me')
    expect(outputs.at(-1)).toMatchObject({
      type: 'text',
      text: expect.stringContaining('try again'),
    })
    expect(errors).toHaveLength(1)
  })
})

test('only the ./ai-sdk entry needs the optional "ai" package', () => {
  // @ts-expect-error Vite replaces this call; TypeScript has no type for it
  const sources = import.meta.glob(['../**/*.ts', '!../**/*.test.ts', '!../**/*.test-d.ts'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
  const importers = Object.entries(sources).filter(([, source]) =>
    /from '(ai|@ai-sdk\/[^']+|[^']*\/ai-sdk(\/[^']+|\.ts))'/.test(source),
  )
  expect(importers.map(([path]) => path).toSorted()).toEqual([
    '../ai-sdk.ts',
    './agent.ts',
    './embed.ts',
    './llm-matcher.ts',
    './tools.ts',
  ])
})
