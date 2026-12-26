import { defineFlow, FlowError, type EventUnion } from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import {
  createMemoryStore,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowOutput,
  type MatchInput,
  type MatchResult,
} from './index.ts'
import {
  collect,
  createShopServer,
  customer,
  errorsIn,
  lastSnapshot,
  snapshotsIn,
  thread,
} from './testing/fixtures.ts'

const session = customer
const threadId = thread

/** A shop whose matcher gives fixed answers */
function answering(...answers: (MatchResult | Error)[]) {
  const inputs: MatchInput[] = []
  const server = createShopServer({
    matcher: {
      async match(input) {
        inputs.push(input)
        const answer = answers.shift()
        if (!answer || answer instanceof Error) throw answer ?? new Error('no answer left')
        return answer
      },
    },
  })
  const prompt = (text: string, more = {}) =>
    collect(server.flows.prompt({ text, session, threadId, ...more }))
  return { ...server, inputs, prompt }
}

const candidates = (...list: [intentId: string, confidence: number, entities?: object][]) =>
  ({
    type: 'candidates',
    candidates: list.map(([intentId, confidence, entities = {}]) => ({
      intentId,
      confidence,
      entities: { ...entities },
    })),
  }) satisfies MatchResult

const types = (outputs: FlowOutput[]) => outputs.map(({ type }) => type)
const texts = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'text' ? [output.text] : []))
const questions = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'clarify' ? [output.clarify] : []))

describe('one clear candidate', () => {
  test('starts the Flow', async () => {
    const { prompt, inputs } = answering(
      candidates(['order.place', 0.9, { drink: 'latte', size: null }]),
    )
    const messages = [{ role: 'user', content: 'hi' } as const]
    const outputs = await prompt('  a latte ', { messages })
    expect(types(outputs)).toEqual([
      'step',
      'step',
      'selection',
      'step',
      'step',
      'flow',
      'selection',
    ])
    const selection = {
      type: 'selection',
      toolName: 'order_place',
      intentId: 'order.place',
      entities: { drink: 'latte' },
      confidence: 0.9,
    }
    expect(outputs[2]).toEqual(selection)
    expect(outputs[6]).toEqual({
      ...selection,
      instanceId: lastSnapshot(outputs, 'order.place').instanceId,
    })
    expect(inputs[0]).toMatchObject({ text: 'a latte', messages })
    expect(inputs[0]).not.toHaveProperty('activeFlow')
    expect(inputs[0]?.tools.map(({ name }) => name)).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
    ])
  })

  test('the default matcher does it end to end', async () => {
    const { flows } = createShopServer()
    const ask = (text: string) => collect(flows.prompt({ text, session, threadId }))
    const opened = lastSnapshot(await ask('Order two espressos'), 'order.place')
    expect(opened.props).toMatchObject({ quantity: 2, drinks: [{ id: 'espresso' }] })
    expect(lastSnapshot(await ask('yes, place it'), 'order.place').state).toBe('confirmed')
  })

  test('offers only what the session may use', async () => {
    const { prompt, inputs, errors } = answering(
      candidates(['order.place', 1], ['menu.browse', 0.7]),
    )
    const outputs = await prompt('a latte', { session: {} })
    expect(inputs[0]?.tools.map(({ intentId }) => intentId)).not.toContain('order.place')
    // Even a matcher that names it anyway does not get it
    expect(snapshotsIn(outputs).map(({ intentId }) => intentId)).toEqual(['menu.browse'])
    expect(errors[0]?.info.operation).toBe('prompt')
  })

  test('a Flow that cannot open leaves a selection without an instance', async () => {
    const { prompt, shop } = answering(candidates(['menu.browse', 0.9]))
    shop.readMenu = () => {
      throw new Error('no menu')
    }
    const outputs = await prompt('menu')
    expect(types(outputs)).toEqual(['step', 'step', 'selection', 'step', 'step', 'error'])
    expect(errorsIn(outputs)[0]?.code).toBe('HYDRATION_FAILED')
  })
})

describe('questions back to the user', () => {
  test('candidates within 0.1 of the best, three at most', async () => {
    const { prompt } = answering(
      candidates(
        ['order.track', 0.8],
        ['order.place', 0.9, { drink: 'latte' }],
        ['menu.browse', 0.85],
      ),
      candidates(['order.place', 0.9], ['menu.browse', 0.79]),
    )
    const outputs = await prompt('coffee')
    expect(questions(outputs)).toEqual([
      {
        message: 'Which of these do you mean?',
        options: [
          {
            label: 'Place Order',
            description: 'Order drinks for pickup',
            intentId: 'order.place',
            entities: { drink: 'latte' },
          },
          {
            label: 'Browse Menu',
            description: 'See the drinks on the menu',
            intentId: 'menu.browse',
          },
          { label: 'Track Order', description: 'Show where an order is', intentId: 'order.track' },
        ],
      },
    ])
    expect(snapshotsIn(outputs)).toEqual([])
    expect(snapshotsIn(await prompt('coffee'))).toHaveLength(1)
  })

  test('never more than three options', async () => {
    const { prompt, open } = answering(
      candidates(
        ['order.track', 0.9],
        ['order.place', 0.9],
        ['menu.browse', 0.9],
        ['order.rush', 0.9],
      ),
    )
    await open('order.place')
    expect(questions(await prompt('coffee'))[0]?.options).toHaveLength(3)
  })

  test('a Flow named twice is no question', async () => {
    const { prompt } = answering(
      candidates(['menu.browse', 0.85], ['menu.browse', 0.9], ['order.place', 0.5]),
    )
    const outputs = await prompt('menu')
    expect(questions(outputs)).toEqual([])
    expect(snapshotsIn(outputs)).toMatchObject([{ intentId: 'menu.browse' }])
  })

  test('a missing entity', async () => {
    const { prompt, errors } = answering(candidates(['order.track', 0.9]))
    const outputs = await prompt('track')
    expect(questions(outputs)).toEqual([
      { message: 'Please tell me the order id.', field: 'orderId' },
    ])
    expect(types(outputs)).toEqual(['step', 'step', 'clarify'])
    expect(errors).toEqual([])
  })

  test('a wrong entity, with its values to choose from', async () => {
    const { prompt } = answering(candidates(['order.place', 0.9, { drink: 'latte', size: 'huge' }]))
    expect(questions(await prompt('a huge latte'))).toEqual([
      {
        message: 'Which size: small, medium, large?',
        field: 'size',
        options: ['small', 'medium', 'large'].map((size) => ({
          label: size,
          intentId: 'order.place',
          entities: { drink: 'latte', size },
        })),
      },
    ])
  })

  test("the matcher's own question", async () => {
    const clarify = { message: 'Hot or iced?' }
    const { prompt } = answering({ type: 'clarify', clarify })
    expect(questions(await prompt('latte'))).toEqual([clarify])
  })
})

describe('text replies', () => {
  const capabilities =
    'I am not sure what you mean. I can help with: Place Order, Browse Menu, Track Order.'

  test.each([
    ['low confidence', candidates(['order.place', 0.49])],
    ['no candidate', candidates()],
    ['a confidence that is no number', candidates(['order.place', NaN])],
    ['an empty reply', { type: 'reply', text: ' ' } as const],
  ])('%s lists what is possible', async (_, answer) => {
    const { prompt } = answering(answer)
    const outputs = await prompt('blah')
    expect(texts(outputs)).toEqual([capabilities])
    expect(types(outputs)).toEqual(['step', 'step', 'text'])
  })

  test('the thresholds can be set', async () => {
    const { flows } = createShopServer({
      minimumConfidence: 0.3,
      ambiguityMargin: 0,
      matcher: { match: async () => candidates(['menu.browse', 0.31], ['order.place', 0.3]) },
    })
    expect(snapshotsIn(await collect(flows.prompt({ text: 'x', session, threadId })))).toHaveLength(
      1,
    )
  })

  test("the matcher's own reply", async () => {
    const { prompt } = answering({ type: 'reply', text: 'Hello!' })
    expect(texts(await prompt('hi'))).toEqual(['Hello!'])
  })

  test('a matcher that throws is reported, not passed on', async () => {
    const cause = new Error('model key sk-123 is invalid')
    const { prompt, errors } = answering(cause)
    const outputs = await prompt('hi')
    expect(types(outputs)).toEqual(['step', 'step', 'text'])
    expect(JSON.stringify(outputs)).not.toContain('sk-123')
    expect(errors).toMatchObject([{ error: { cause }, info: { operation: 'prompt', threadId } }])
  })

  test('an empty message is INVALID_MESSAGE', async () => {
    const { prompt, inputs } = answering()
    expect(errorsIn(await prompt('  '))[0]?.code).toBe('INVALID_MESSAGE')
    expect(inputs).toEqual([])
  })

  test('a message that is too long is INVALID_MESSAGE, before any work', async () => {
    const { prompt, inputs } = answering({ type: 'reply', text: 'ok' })
    const outputs = await prompt('a'.repeat(4001))
    expect(outputs).toMatchObject([
      {
        type: 'error',
        error: {
          code: 'INVALID_MESSAGE',
          message: 'Please write a shorter message, of at most 4000 characters.',
        },
      },
    ])
    expect(inputs).toEqual([])
    expect(texts(await prompt('a'.repeat(4000)))).toEqual(['ok'])

    const { flows } = createShopServer({ maximumPromptLength: 10 })
    const short = await collect(flows.prompt({ text: 'show me the menu', session, threadId }))
    expect(errorsIn(short)[0]?.code).toBe('INVALID_MESSAGE')
  })

  test('a store that fails is an error output', async () => {
    const store = {
      ...createMemoryStore(),
      listByThread: () => Promise.reject(new Error('store is down')),
    }
    const { flows, errors } = createShopServer({ store })
    const outputs = await collect(flows.prompt({ text: 'menu', session, threadId }))
    expect(errorsIn(outputs)[0]?.code).toBe('INTERNAL_ERROR')
    expect(errors).toHaveLength(1)
  })
})

const nothingToShow = (options?: ConstructorParameters<typeof HydrationError>[1]) => () => {
  throw new HydrationError('There is no menu today', options)
}

describe('a HydrationError', () => {
  test('with a suggestion becomes text and an offer', async () => {
    const { prompt, shop, errors } = answering(candidates(['menu.browse', 0.9]))
    shop.readMenu = nothingToShow({ suggest: 'order.track' })
    const outputs = await prompt('menu')
    expect(errorsIn(outputs)).toEqual([])
    expect(texts(outputs)).toEqual(['There is no menu today'])
    expect(questions(outputs)).toEqual([
      {
        message: 'Would you like to open Track Order instead?',
        options: [{ label: 'Track Order', intentId: 'order.track' }],
      },
    ])
    expect(errors).toEqual([])
  })

  test('outside a prompt, the suggestion is a way to recover', async () => {
    const { flows, shop } = answering()
    shop.readMenu = nothingToShow({ suggest: 'order.track' })
    const outputs = await collect(flows.invoke({ intentId: 'menu.browse', session, threadId }))
    expect(errorsIn(outputs)[0]).toMatchObject({
      code: 'HYDRATION_FAILED',
      message: 'There is no menu today',
      recovery: [{ type: 'invoke', label: 'Track Order', intentId: 'order.track' }],
    })
  })

  test('does not suggest what the session may not use, or nobody knows', async () => {
    const { flows, shop } = answering()
    for (const suggest of ['order.place', 'no.such', undefined]) {
      shop.readMenu = nothingToShow({ suggest })
      // oxlint-disable-next-line no-await-in-loop
      const outputs = await collect(
        flows.invoke({ intentId: 'menu.browse', session: {}, threadId }),
      )
      expect(errorsIn(outputs)[0]).not.toHaveProperty('recovery')
    }
  })

  test('is a FlowError', () => {
    expect(new HydrationError('No')).toBeInstanceOf(FlowError)
  })
})

describe('the active Flow', () => {
  test('is described to the matcher', async () => {
    const { prompt, inputs, open } = answering({ type: 'reply', text: 'ok' })
    const { instanceId } = await open('order.place')
    await prompt('hello')
    expect(inputs[0]?.activeFlow).toMatchObject({
      instanceId,
      intentId: 'order.place',
      title: 'Place Order',
      state: 'review',
      props: { drinks: [{ id: 'latte' }], paymentMethods: [{ id: 'visa' }, { id: 'cash' }] },
      context: { paymentId: 'visa', size: 'medium' },
      dismissable: true,
    })
    expect(inputs[0]?.activeFlow?.events).toContainEqual({ type: 'CONFIRM' })
    expect(inputs[0]?.activeFlow?.events[0]).toMatchObject({
      type: 'SELECT_PAYMENT',
      inputSchema: { required: ['id'] },
    })
    expect(inputs[0]?.tools.map(({ intentId }) => intentId)).toContain('order.rush')
  })

  test('is the child while a parent waits for it, and the last one changed otherwise', async () => {
    const reply = { type: 'reply', text: 'ok' } as const
    const { prompt, inputs, open, send, clock } = answering(reply, reply)
    const parent = await open('order.place')
    clock.time += 1
    await open('order.track', { orderId: 'a' })
    clock.time += 1
    await send(parent.instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })
    await prompt('hello')
    await send(parent.instanceId, 'ADD_ITEM')
    await prompt('hello')
    expect(inputs.map(({ activeFlow }) => activeFlow?.intentId)).toEqual([
      'order.place',
      'menu.browse',
    ])
  })

  test('a finished Flow is not active', async () => {
    const { prompt, inputs, open, send } = answering({ type: 'reply', text: 'ok' })
    await send((await open('order.place')).instanceId, 'CONFIRM')
    await prompt('hello')
    expect(inputs[0]?.activeFlow).toBeUndefined()
  })

  test('takes an event, with the same checks as a click', async () => {
    const { prompt, open, shop } = answering(
      { type: 'event', event: { type: 'SELECT_PAYMENT' } },
      { type: 'event', event: { type: 'SELECT_PAYMENT', id: 'cash' } },
      { type: 'event', event: { type: 'SUCCESS', orderId: 'forged' } },
      { type: 'event', event: { type: 'RETRY' } },
      { type: 'event', event: { type: 'CONFIRM' } },
    )
    await open('order.place')
    expect(questions(await prompt('change payment'))).toEqual([
      { message: 'Please tell me the id.', field: 'id' },
    ])
    expect(lastSnapshot(await prompt('cash'), 'order.place').context).toMatchObject({
      paymentId: 'cash',
    })
    const forged = await prompt('done')
    expect(snapshotsIn(forged)).toEqual([])
    expect(texts(forged)).toEqual(['That is not possible in Place Order.'])
    expect(errorsIn(await prompt('again'))[0]?.code).toBe('INVALID_TRANSITION')
    expect(lastSnapshot(await prompt('yes'), 'order.place').state).toBe('confirmed')
    expect(shop.placed).toHaveLength(1)
  })

  test('takes null in an event for "not mentioned", where the field cannot be null', async () => {
    const received: unknown[] = []
    const events = {
      ADD_NOTE: z.object({
        text: z.string(),
        author: z.string().optional(),
        table: z.string().nullable().optional(),
      }),
    }
    const flow = defineFlow({
      intentId: 'note.write',
      meta: { title: 'Write Note', description: 'Write a note' },
      schema: z.object({}),
      events,
      machine: setup({ types: {} as { events: EventUnion<typeof events> } }).createMachine({
        initial: 'open',
        states: { open: { on: { ADD_NOTE: { actions: assign({}) } } } },
      }),
    })
    const answers = [
      { type: 'ADD_NOTE', text: 'Hi', author: null, table: null },
      { type: 'ADD_NOTE', text: null, author: null },
    ]
    const server = createShopServer({
      extraFlows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Write a note'] }),
          handlers: defineEventHandlers({
            flow,
            handlers: { ADD_NOTE: ({ event }) => void received.push(event) },
          }),
        },
      ],
      matcher: { match: async () => ({ type: 'event', event: answers.shift()! }) },
    })
    await server.open('note.write')
    const ask = () => collect(server.flows.prompt({ text: 'a note', session, threadId }))
    expect(errorsIn(await ask())).toEqual([])
    expect(received).toEqual([{ type: 'ADD_NOTE', text: 'Hi', table: null }])
    expect(questions(await ask())).toEqual([{ message: 'Please tell me the text.', field: 'text' }])
  })

  test('is dismissed, alone or for another request', async () => {
    const { prompt, open } = answering(
      { type: 'dismiss' },
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'menu.browse', entities: {} } },
      { type: 'dismiss' },
      { type: 'event', event: { type: 'CONFIRM' } },
    )
    await open('order.place')
    const closed = await prompt('close it')
    expect(lastSnapshot(closed, 'order.place').status).toBe('dismissed')
    expect(texts(closed)).toEqual(['I closed Place Order.'])

    await open('order.place')
    const moved = await prompt('never mind, the menu')
    expect(snapshotsIn(moved).map(({ intentId, status }) => [intentId, status])).toEqual([
      ['order.place', 'dismissed'],
      ['menu.browse', 'active'],
    ])
    await prompt('close it')
    expect(texts(await prompt('yes'))).toEqual(['There is nothing open to do that in.'])
  })

  test('a Flow that needs the closed one does not start after it', async () => {
    const { prompt, open, errors } = answering(
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.rush', entities: {} } },
    )
    await open('order.place')
    const outputs = await prompt('never mind, rush it, hurry')
    expect(snapshotsIn(outputs)).toMatchObject([{ intentId: 'order.place', status: 'dismissed' }])
    expect(texts(outputs)).toEqual(['I closed Place Order. Rush Order is not possible without it.'])
    expect(errors).toEqual([])
  })

  test('one that cannot be dismissed stays, and nothing else starts', async () => {
    const { prompt, open, flows } = answering(
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'menu.browse', entities: {} } },
    )
    await open('order.rush')
    expect(errorsIn(await prompt('never mind'))[0]?.code).toBe('INVALID_EVENT')
    expect(await collect(flows.sync({ session, threadId }))).toHaveLength(1)
  })
})

test.each<[string, MatchResult]>([
  ['an event with consequences', { type: 'event', event: { type: 'CONFIRM' } }],
  ['a dismissal', { type: 'dismiss' }],
])('%s is not applied to what the user changed while the matcher worked', async (_, chosen) => {
  let instanceId = ''
  const { flows, open, send, shop } = createShopServer({
    matcher: {
      async match() {
        await send(instanceId, { type: 'SET_SIZE', size: 'large' })
        return chosen
      },
    },
  })
  ;({ instanceId } = await open('order.place'))
  const outputs = await collect(flows.prompt({ text: 'go on', session, threadId }))
  expect(errorsIn(outputs)).toMatchObject([{ code: 'STATE_CONFLICT', instanceId }])
  expect(lastSnapshot(outputs, 'order.place')).toMatchObject({
    state: 'review',
    context: { size: 'large' },
  })
  expect(shop.placed).toEqual([])
})

test('nothing starts when the reader left while the matcher worked', async () => {
  const controller = new AbortController()
  const { flows } = createShopServer({
    matcher: {
      async match({ signal }) {
        expect(signal).toBe(controller.signal)
        controller.abort()
        return candidates(['menu.browse', 1])
      },
    },
  })
  const { signal } = controller
  const outputs = await collect(flows.prompt({ text: 'menu', session, threadId, signal }))
  expect(types(outputs)).toEqual(['step', 'step'])
  expect(await collect(flows.sync({ session, threadId }))).toEqual([])
})

test('faults go to console.error when nobody listens', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { flows } = createShopServer({
    onError: undefined,
    matcher: { match: () => Promise.reject(new Error('down')) },
  })
  await collect(flows.prompt({ text: 'menu', session, threadId }))
  expect(log).toHaveBeenCalledOnce()
})

describe('Flows that stay open beside each other', () => {
  const events = { RATE: z.object({ stars: z.int().min(1).max(5) }) }
  const flow = defineFlow({
    intentId: 'note.show',
    meta: { title: 'Show Note', description: 'Shows a note' },
    entities: z.object({ id: z.string() }),
    schema: z.object({ id: z.string() }),
    events,
    machine: setup({
      types: {} as { context: { stars: number }; events: EventUnion<typeof events> },
    }).createMachine({
      context: { stars: 0 },
      initial: 'shown',
      states: {
        shown: { on: { RATE: { actions: assign({ stars: ({ event }) => event.stars }) } } },
      },
    }),
  })
  const openNotes = (...answers: MatchResult[]) => {
    const inputs: MatchInput[] = []
    const server = createShopServer({
      extraFlows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Show the note'] }),
          hydrator: defineHydrator({
            flow,
            hydrate: ({ entities: { id } }) => ({ id }),
            instanceKey: ({ id }) => id,
          }),
        },
      ],
      matcher: {
        async match(input) {
          inputs.push(input)
          return answers.shift()!
        },
      },
    })
    const show = (id: string) =>
      collect(server.flows.invoke({ intentId: 'note.show', entities: { id }, session, threadId }))
    const ask = () => collect(server.flows.prompt({ text: 'five stars', session, threadId }))
    return { inputs, show, ask }
  }

  test('one with the same instanceKey gives way to a new one, another stays', async () => {
    const { show } = openNotes()
    const first = lastSnapshot(await show('a'), 'note.show')
    expect(snapshotsIn(await show('b'))).toMatchObject([{ status: 'active' }])
    expect(snapshotsIn(await show('a'))).toMatchObject([
      { instanceId: first.instanceId, status: 'dismissed', dismissReason: 'replaced' },
      { status: 'active', props: { id: 'a' }, revision: 1 },
    ])
  })

  test('two at the same moment leave one', async () => {
    const { show, ask, inputs } = openNotes({ type: 'reply', text: 'Fine.' })
    await Promise.all([show('a'), show('a'), show('a')])
    await ask()
    expect(inputs[0]?.activeFlow).toMatchObject({ intentId: 'note.show', isReplaceable: true })
    expect(inputs[0]).not.toHaveProperty('otherFlows')
  })

  test('the matcher sees them all, and can act on an older one', async () => {
    const event = { type: 'RATE', stars: 5 }
    const { show, ask, inputs } = openNotes({ type: 'event', event, instanceId: 'id-1' })
    const older = lastSnapshot(await show('a'), 'note.show')
    const last = lastSnapshot(await show('b'), 'note.show')
    expect(older.instanceId).toBe('id-1')
    expect(snapshotsIn(await ask())).toMatchObject([
      { instanceId: older.instanceId, context: { stars: 5 } },
    ])
    expect(inputs[0]).toMatchObject({
      activeFlow: { instanceId: last.instanceId },
      otherFlows: [{ instanceId: older.instanceId }],
    })
  })

  test('an instance the matcher made up is refused', async () => {
    const event = { type: 'RATE', stars: 5 }
    const { show, ask } = openNotes({ type: 'event', event, instanceId: 'nobody' })
    await show('a')
    expect(snapshotsIn(await ask())).toEqual([])
  })

  test.each([
    [6, 'The stars can be at most 5.'],
    [0, 'The stars must be at least 1.'],
  ])('a number out of range (%i) is answered with the limit', async (stars, message) => {
    const { show, ask } = openNotes({ type: 'event', event: { type: 'RATE', stars } })
    await show('a')
    expect(questions(await ask())).toEqual([{ message, field: 'stars' }])
  })
})
