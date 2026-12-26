import { toToolInputSchema, type ErrorCode } from '@intentflow/core'
import {
  createFlowClient,
  type ActiveFlow,
  type MatchInput,
  type ToolDefinition,
} from '@intentflow/core/runtime'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, test, vi } from 'vitest'
import * as z from 'zod'
import { llmMatcher } from '../ai-sdk.ts'
import { createShopRegistry, customer, withFit } from '../testing/fixtures.ts'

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

/** Calls as they are, whether they say how well they fit or not */
const rawCalls = (...made: [toolName: string, input: unknown][]) =>
  new MockLanguageModelV4({ doGenerate: answer(callContent(made), 'tool-calls') })

const calls = (...made: [toolName: string, input: unknown][]) =>
  rawCalls(...made.map(([name, given]): [string, unknown] => [name, withFit(name, given)]))

const fits = { unmatched: [], confidence: 1 }

const { registry } = createShopRegistry()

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
  test('a call for a Flow is a candidate, with only what the model gave and said of it', async () => {
    const reading = { unmatched: ['honey'], confidence: 0.6 }
    const model = calls(['order_place', { drink: 'latte', quantity: null, ...reading }])
    expect(await llmMatcher({ model }).match(input('a latte with honey'))).toEqual({
      type: 'candidates',
      candidates: [
        { intentId: 'order.place', entities: { drink: 'latte', quantity: null }, ...reading },
      ],
    })
  })

  test('a call for an event acts on the active Flow, and its payload cannot change the type', async () => {
    const model = calls(['event_SET_SIZE', { size: 'large', type: 'CONFIRM' }])
    expect(await llmMatcher({ model }).match(input('make it large', { activeFlow }))).toEqual({
      type: 'event',
      event: { type: 'SET_SIZE', size: 'large' },
      ...fits,
    })
  })

  test.each<[string, [string, unknown][], object]>([
    ['alone', [['dismiss_flow', {}]], { type: 'dismiss' }],
    [
      'naming the next Flow',
      [['dismiss_flow', { next_tool: 'order_track', next_input: { orderId: '7' } }]],
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.track', entities: { orderId: '7' }, ...fits } },
    ],
    [
      'beside a call for the next Flow',
      [
        ['order_track', { orderId: '7' }],
        ['dismiss_flow', {}],
      ],
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.track', entities: { orderId: '7' }, ...fits } },
    ],
    [
      'twice, naming the same Flow as the call beside it',
      [
        ['dismiss_flow', { next_tool: 'order_track', next_input: { orderId: '7' } }],
        ['order_track', { orderId: '7' }],
        ['dismiss_flow', {}],
      ],
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.track', entities: { orderId: '7' }, ...fits } },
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

/** Matches a message while the open order refuses every event for this reason */
function matchRefused(refusal: ErrorCode, model: MockLanguageModelV4) {
  const refusalOf = vi.fn<NonNullable<ActiveFlow['refusalOf']>>(() => refusal)
  const result = llmMatcher({ model }).match(
    input('make it large', { activeFlow: { ...activeFlow, refusalOf } }),
  )
  return { result, refusalOf }
}

describe('an event that the active Flow would refuse', () => {
  const event = { type: 'SET_SIZE', size: 'large' }
  const made = ['event_SET_SIZE', { size: 'large' }] satisfies [string, unknown]

  test.each([
    ['with a reading', calls(made)],
    ['without one', rawCalls(made)],
  ])('is neither sent nor offered, %s', async (_, model) => {
    const { result, refusalOf } = matchRefused('INVALID_TRANSITION', model)
    expect(await result).toEqual({
      type: 'reply',
      text: `That is not possible in ${activeFlow.title} as it is now, so I have not changed anything.`,
    })
    expect(refusalOf).toHaveBeenCalledWith(event)
  })

  test('for its values goes to the client, which says what is wrong with them', async () => {
    const { result } = matchRefused('INVALID_PAYLOAD', rawCalls(made))
    expect(await result).toEqual({ type: 'event', event })
  })
})

describe('several calls in one answer', () => {
  test('different Flows are candidates of equal confidence, so the server asks', async () => {
    expect(await match(['menu_browse', {}], ['order_track', { orderId: '7' }])).toEqual({
      type: 'candidates',
      candidates: [
        { intentId: 'menu.browse', entities: {}, ...fits },
        { intentId: 'order.track', entities: { orderId: '7' }, ...fits },
      ],
    })
  })

  test('the same Flow twice is one candidate, with the first entities', async () => {
    expect(
      await match(['order_place', { drink: 'latte' }], ['order_place', { drink: 'espresso' }]),
    ).toEqual({
      type: 'candidates',
      candidates: [{ intentId: 'order.place', entities: { drink: 'latte' }, ...fits }],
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

  test('input that is not an object counts as none, so the user is asked', async () => {
    const model = calls(['order_place', '["latte"]'])
    expect(await llmMatcher({ model }).match(input('x'))).toEqual({
      type: 'clarify',
      clarify: {
        message: 'Do you want to open Place Order?',
        options: [{ label: 'Place Order', intentId: 'order.place' }],
      },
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

describe('how well a call fits', () => {
  const none = { unmatched: undefined, confidence: undefined }
  const honey = { unmatched: ['honey'], confidence: 0.9 }

  test('several Flows get the lowest of their numbers, so that one of them alone does not open', async () => {
    const result = await match(
      ['menu_browse', { confidence: 0.95 }],
      ['order_track', { orderId: '7', confidence: 0.6, unmatched: ['honey'] }],
    )
    expect(result).toEqual({
      type: 'candidates',
      candidates: [
        { intentId: 'menu.browse', entities: {}, confidence: 0.6, unmatched: [] },
        {
          intentId: 'order.track',
          entities: { orderId: '7' },
          confidence: 0.6,
          unmatched: ['honey'],
        },
      ],
    })
  })

  test('two calls for one Flow leave out what either does', async () => {
    const result = await match(
      ['order_place', { drink: 'latte', ...honey }],
      ['order_place', { unmatched: ['honey', 'ice'], confidence: 0.7 }],
    )
    expect(result).toEqual({
      type: 'candidates',
      candidates: [
        {
          intentId: 'order.place',
          entities: { drink: 'latte' },
          unmatched: ['honey', 'ice'],
          confidence: 0.7,
        },
      ],
    })
  })

  test('what follows a closing takes it from the call it came with', async () => {
    const then = { intentId: 'order.place', entities: { drink: 'latte' }, ...honey }
    const inside = { next_tool: 'order_place', next_input: { drink: 'latte' }, ...honey }
    // oxlint-disable-next-line unicorn/no-thenable -- plain data
    expect(await match(['dismiss_flow', inside])).toEqual({ type: 'dismiss', then })
    const beside = await match(['dismiss_flow', {}], ['order_place', { drink: 'latte', ...honey }])
    // oxlint-disable-next-line unicorn/no-thenable -- plain data
    expect(beside).toEqual({ type: 'dismiss', then })
  })

  const toOpen = {
    type: 'clarify',
    clarify: {
      message: 'Do you want to open Place Order?',
      options: [
        {
          label: 'Place Order',
          description: 'Place Order, with drink "latte"',
          intentId: 'order.place',
          entities: { drink: 'latte' },
        },
      ],
    },
  }

  test.each<[string, [string, unknown][], object]>([
    ['a Flow', [['order_place', { drink: 'latte', ...none }]], toOpen],
    ['a Flow, with one of the two', [['order_place', { drink: 'latte', unmatched: [] }]], toOpen],
    [
      'a Flow, with a number that is none',
      [['order_place', { drink: 'latte', unmatched: [], confidence: 'high' }]],
      toOpen,
    ],
    [
      'an event',
      [['event_SET_SIZE', { size: 'large', ...none }]],
      {
        type: 'clarify',
        clarify: {
          message: 'Do you want to do this in Place Order?',
          options: [{ label: 'Set Size: large', text: 'set size large' }],
        },
      },
    ],
    [
      'next_tool',
      [['dismiss_flow', { next_tool: 'order_place', next_input: { drink: 'latte' }, ...none }]],
      toOpen,
    ],
    [
      'one of two Flows',
      [
        ['order_place', { drink: 'latte', ...none }],
        ['menu_browse', fits],
      ],
      {
        type: 'clarify',
        clarify: {
          message: 'Is one of these what you want?',
          options: [
            expect.objectContaining({ intentId: 'order.place' }),
            { label: 'Browse Menu', intentId: 'menu.browse' },
          ],
        },
      },
    ],
  ])('without it, %s is a question to the user', async (_, made, expected) => {
    const model = rawCalls(...made)
    expect(await llmMatcher({ model }).match(input('x', { activeFlow }))).toEqual(expected)
  })

  test('the tools ask for it, closing only for what comes next', async () => {
    const model = says('Hi')
    await llmMatcher({ model }).match(input('hi', { activeFlow }))
    const schemaOf = (name: string) =>
      requestTo(model).tools.find((tool) => tool.name === name)!.inputSchema as {
        required?: string[]
        properties: Record<string, { description: string }>
      }
    expect(schemaOf('order_place').required).toEqual(['unmatched', 'confidence'])
    expect(schemaOf('event_CONFIRM').required).toEqual(['unmatched', 'confidence'])
    const closing = schemaOf('dismiss_flow')
    expect(closing).not.toHaveProperty('required')
    expect(closing.properties.unmatched!.description).toMatch(
      /^Only with next_tool: What the user asked for that no field/,
    )
    expect(closing.properties.confidence!.description).toMatch(
      /^Only with next_tool: How sure you are/,
    )
  })

  test('the instructions say what to do with a part that has no place', async () => {
    const model = says('Hi')
    await llmMatcher({ model }).match(input('hi'))
    expect(requestTo(model).instructions).toContain(
      '\n- When the request fits several tools, is too vague to choose, or has a part that no tool takes, call ask_clarification. In the last case say what is not offered, and give the closest that is as the answers.\n',
    )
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
      properties: {
        unmatched: expect.objectContaining({ type: 'array' }),
        size: { type: 'string', enum: ['small', 'large'] },
        confidence: expect.objectContaining({ type: 'number' }),
      },
      required: ['unmatched', 'confidence'],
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

  test('schemas demand only a reading and show no defaults, but keep the rest', async () => {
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
        unmatched: expect.objectContaining({ type: 'array' }),
        shop: { type: 'string', description: 'Where to pick it up' },
        quantity: { type: 'integer', minimum: 1 },
        lines: { type: 'array', items: { $ref: '#/$defs/line' } },
        confidence: expect.objectContaining({ type: 'number' }),
      },
      required: ['unmatched', 'confidence'],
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
    expect(result).toEqual({ type: 'event', event: { type: 'item_add' }, ...fits })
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

/** Says something to a client whose matcher is on the model */
const ask = async (model: MockLanguageModelV4, text: string, openIntentId?: string) => {
  const shop = createShopRegistry()
  const errors: unknown[] = []
  const client = createFlowClient({
    registry: shop.registry,
    session: customer,
    matcher: llmMatcher({ model }),
    onError: (error) => errors.push(error),
  })
  if (openIntentId !== undefined) await client.invoke(openIntentId)
  const before = client.getState().flows
  await client.prompt(text)
  const { flows, messages, clarification } = client.getState()
  return { ...shop, errors, before, flows, clarification, lastMessage: messages.at(-1) }
}

describe('behind a client', () => {
  test('a call opens the Flow, with null read as not mentioned', async () => {
    const { flows } = await ask(calls(['order_place', { quantity: 2, size: null }]), 'two lattes')
    expect(flows).toMatchObject([{ intentId: 'order.place', props: { quantity: 2 } }])
  })

  test('a required entity that the model left out is asked for', async () => {
    const { clarification } = await ask(calls(['order_track', {}]), 'where is it')
    expect(clarification).toMatchObject({ field: 'orderId' })
  })

  test('two Flows in one answer become a choice between them', async () => {
    const model = calls(['menu_browse', {}], ['order_track', { orderId: '7' }])
    const { clarification } = await ask(model, 'the menu, and my order')
    expect(clarification).toMatchObject({
      options: [{ intentId: 'menu.browse' }, { intentId: 'order.track' }],
    })
  })

  test('what has no place is a question, and nothing opens or closes before the answer', async () => {
    const wanted = { drink: 'latte' }
    const honey = { unmatched: ['honey'], confidence: 0.9 }
    const message = 'I do not know what to do with "honey". Do you want to go on without it?'
    const opening = await ask(calls(['order_place', { ...wanted, ...honey }]), 'a latte with honey')
    expect(opening.flows).toEqual([])
    expect(opening.clarification).toMatchObject({ message })

    const closing = calls([
      'dismiss_flow',
      { next_tool: 'order_place', next_input: wanted, ...honey },
    ])
    const asked = await ask(closing, 'no, a latte with honey', 'menu.browse')
    expect(asked.clarification).toMatchObject({ message })
    expect(asked.before).toHaveLength(1)
    expect(asked.flows).toEqual(asked.before)
  })

  test('a call without a reading asks, and is no error', async () => {
    const { clarification, errors } = await ask(rawCalls(['order_place', {}]), 'a latte')
    expect(clarification).toMatchObject({ message: 'Do you want to open Place Order?' })
    expect(errors).toEqual([])
  })

  test('an order is not placed while part of the request was lost', async () => {
    const model = calls(['event_SET_SIZE', '{"size":"lar'], ['event_CONFIRM', {}])
    const { lastMessage, placed } = await ask(model, 'make it large and confirm', 'order.place')
    expect(placed).toEqual([])
    expect(lastMessage).toMatchObject({ text: whatFirst.clarify.message })
  })

  test('an order stays open when what should follow it is not clear', async () => {
    const model = calls(['dismiss_flow', {}], ['order_track', '{"orderId":'])
    const asked = await ask(model, 'close it, where is my order', 'order.place')
    expect(asked.lastMessage).toMatchObject({ text: whatFirst.clarify.message })
    expect(asked.before).toHaveLength(1)
    expect(asked.flows).toEqual(asked.before)
  })

  test('an answer that cannot be used is reported, and the user is asked to try again', async () => {
    const { lastMessage, errors } = await ask(calls(['order_refund', {}]), 'refund me')
    expect(lastMessage).toMatchObject({ text: expect.stringContaining('try again') })
    expect(errors).toHaveLength(1)
  })
})

test('only the ./ai-sdk entry needs the optional "ai" package', () => {
  // @ts-expect-error Vite replaces this call; TypeScript has no type for it
  const sources = import.meta.glob(
    ['../**/*.ts', '!../**/*.test.ts', '!../**/*.test-d.ts', '!../testing/**'],
    { query: '?raw', import: 'default', eager: true },
  ) as Record<string, string>
  const importers = Object.entries(sources).filter(([, source]) =>
    /from '(ai|@ai-sdk\/[^']+|[^']*\/ai-sdk(\/[^']+|\.ts))'/.test(source),
  )
  expect(importers.map(([path]) => path).toSorted()).toEqual([
    '../ai-sdk.ts',
    './agent.ts',
    './embed.ts',
    './history.ts',
    './llm-matcher.ts',
    './tools.ts',
  ])
})
