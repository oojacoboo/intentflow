import { describe, expect, test } from 'vitest'
import { assign, createMachine, setup } from 'xstate'
import * as z from 'zod'
import {
  defineFlow,
  FlowError,
  flowSnapshotSchema,
  type CollapseOn,
  type EventUnion,
} from '../index.ts'
import {
  createFlowEngine,
  createRunner,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRecord,
  type FlowRegistration,
} from '../runtime.ts'
import {
  createShopEngine,
  idsOf,
  openAnswer,
  refusalOf,
  settled,
  type ShopEngineOptions,
} from './testing/engine.ts'
import {
  counterRegistration,
  createShopRegistry,
  customer,
  placeOrderFlow,
} from './testing/registry.ts'

type ShopEngine = ReturnType<typeof createShopEngine>

const fail = (error: unknown) => () => {
  throw error
}

const declined = { event: { type: 'FAILURE', message: 'declined' } }

/** An order whose CONFIRM is at work until the test answers it */
async function confirming(options: ShopEngineOptions = {}, displayMode?: 'inline') {
  const made = createShopEngine(options)
  const { instanceId } = await made.open('order.place', {}, { displayMode })
  const payment = openAnswer()
  made.shop.confirm = () => payment.promise
  const confirmed = made.followSend(instanceId, 'CONFIRM')
  return { ...made, instanceId, payment, confirmed }
}

/** A counter whose SAVE works until the test ends it */
async function counting(options: ShopEngineOptions = {}) {
  const { registration, work } = counterRegistration()
  const made = createShopEngine({ ...options, extraFlows: [registration] })
  const { instanceId } = await made.open('counter.run')
  return { ...made, instanceId, work, ticks: () => made.engine.get(instanceId)?.context.ticks }
}

const suggesting = async (options: ShopEngineOptions) => {
  const { open, shop } = createShopEngine(options)
  shop.readMenu = fail(new HydrationError('We are out of coffee', { suggest: 'order.place' }))
  return refusalOf(open('menu.browse'))
}

describe('opening a Flow', () => {
  test('hydrates, starts the machine and gives a complete snapshot', async () => {
    const { open, engine, calls } = createShopEngine()
    const snapshot = await open('order.place', { drink: 'espresso', quantity: 2, size: null })
    expect(snapshot).toEqual({
      v: 1,
      instanceId: 'flow_1',
      intentId: 'order.place',
      title: 'Place Order',
      flowVersion: '1.2.0',
      revision: 1,
      status: 'active',
      state: 'review',
      context: { paymentId: 'visa', size: 'medium', orderId: null, errorMessage: null },
      tags: [],
      events: ['SELECT_PAYMENT', 'SET_SIZE', 'ADD_ITEM', 'CONFIRM', 'CANCEL'],
      props: {
        drinks: [{ id: 'espresso', name: 'Espresso', price: 3 }],
        quantity: 2,
        paymentMethods: [{ id: 'visa' }, { id: 'cash' }],
      },
      displayMode: 'fullscreen',
      dismissable: true,
      updatedAt: '2026-01-01T09:00:00.000Z',
    })
    expect(z.parse(flowSnapshotSchema, JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
    expect(engine.getSnapshots()).toEqual([snapshot])
    expect(calls).toEqual(['order.place hydrate'])
  })

  test('without a hydrator, the props are the entities', async () => {
    expect((await createShopEngine().open('order.rush', { ignored: true })).props).toEqual({})
  })

  test.each([
    ['FLOW_NOT_FOUND', { intentId: 'menu.unknown' }, {}],
    ['AUTH_REQUIRED', { intentId: 'order.place' }, { session: {} }],
    ['PERMISSION_DENIED', { intentId: 'order.place' }, { session: { userId: 'bob' } }],
    ['INVALID_ENTITIES', { intentId: 'order.track' }, {}],
    ['INVALID_ENTITIES', { intentId: 'order.place', entities: { quantity: -1 } }, {}],
  ])('is refused with %s', async (code, request, options) => {
    const { engine, errors, calls } = createShopEngine(options)
    const refusal = await refusalOf(engine.open(request))
    expect(refusal).toMatchObject({ code })
    expect(await refusalOf(() => engine.check(request))).toMatchObject({
      code,
      message: refusal.message,
    })
    expect([errors, calls, engine.getSnapshots()]).toEqual([[], [], []])
  })

  test('names the entity that is wrong', async () => {
    const { open } = createShopEngine()
    expect(await refusalOf(open('order.track'))).toMatchObject({
      details: { issues: [{ path: 'orderId' }] },
    })
  })

  test('a hydrator that throws is HYDRATION_FAILED, with the cause for onError only', async () => {
    const { open, shop, errors } = createShopEngine()
    const cause = new Error('connection to 10.0.0.1 refused')
    shop.readMenu = fail(cause)
    const error = await refusalOf(open('menu.browse'))
    expect(error).toMatchObject({
      code: 'HYDRATION_FAILED',
      message: 'Browse Menu could not be opened. Please try again.',
    })
    expect(JSON.stringify(error.toPayload())).not.toContain('10.0.0.1')
    expect(errors).toEqual([{ error, info: { operation: 'invoke', intentId: 'menu.browse' } }])
    expect(errors[0]?.error.cause).toBe(cause)
  })

  test('a FlowError from a hydrator keeps its code and message, and is nobody else to tell', async () => {
    const { open, shop, errors } = createShopEngine()
    shop.readMenu = fail(new FlowError('SERVICE_UNAVAILABLE', 'We are closed', { retryAfter: 60 }))
    expect(await refusalOf(open('menu.browse'))).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'We are closed',
      retryAfter: 60,
    })
    expect(errors).toEqual([])
  })

  test('a HydrationError offers the Flow that it suggests, to who may use it', async () => {
    const error = await suggesting({})
    expect(error).toBeInstanceOf(HydrationError)
    expect(error.toPayload()).toMatchObject({
      code: 'HYDRATION_FAILED',
      message: 'We are out of coffee',
      recovery: [{ type: 'invoke', label: 'Place Order', intentId: 'order.place' }],
    })
    expect((await suggesting({ session: {} })).toPayload()).not.toHaveProperty('recovery')
  })

  test('props that fail the schema are INVALID_PROPS and reported', async () => {
    const { open, shop, errors } = createShopEngine()
    shop.readMenu = () => ({ drinks: [{ id: 'latte' }] })
    expect(await refusalOf(open('menu.browse'))).toMatchObject({ code: 'INVALID_PROPS' })
    expect(errors).toHaveLength(1)
  })

  test('two of the same intent have two ids, that nobody can guess', async () => {
    const { registry } = createShopRegistry()
    const engine = createFlowEngine({ registry })
    const ids = [
      await engine.open({ intentId: 'menu.browse' }),
      await engine.open({ intentId: 'menu.browse' }),
    ].map(({ instanceId }) => instanceId)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/)
  })
})

describe('an event without a handler', () => {
  test('is applied before send returns, and asks the runner for nothing', async () => {
    const { open, engine, calls } = createShopEngine()
    const { instanceId } = await open('order.place')
    calls.length = 0
    const sending = engine.send({ instanceId, event: { type: 'SET_SIZE', size: 'large' } })
    expect(engine.get(instanceId)).toMatchObject({ context: { size: 'large' }, revision: 2 })
    expect(await sending).toEqual(engine.get(instanceId))
    await engine.send({ instanceId, event: { type: 'CANCEL' } })
    expect(engine.get(instanceId)).toMatchObject({ status: 'done' })
    expect(calls).toEqual([])
  })

  test('is applied at once while another handler of the family is at work', async () => {
    const { engine, instanceId, send, ticks, work } = await counting()
    const saving = send(instanceId, 'SAVE')
    const ticking = send(instanceId, 'TICK')
    expect(ticks()).toBe(1)
    expect(work.calls).toHaveLength(1)
    expect(await ticking).toMatchObject({ context: { ticks: 1 } })
    work.finish()
    await saving
    expect(ticks()).toBe(1)
    expect(engine.getPending()).toEqual({})
  })

  test('that ends the Flow or opens a child waits for the handler', async () => {
    const { registration, work } = counterRegistration()
    const { flow } = registration
    const made = createShopEngine({ extraFlows: [registration, holderOf(flow.intentId)] })
    await made.open('holder.run')
    const [holder, counter] = idsOf(made.engine)
    const saving = made.send(counter!, 'SAVE')
    const closing = made.send(holder!, 'CLOSE')
    // One that only changes the parent does not
    void made.send(holder!, 'NOTE')
    expect(made.engine.get(holder!)).toMatchObject({ state: 'holding', context: { notes: 1 } })
    expect(made.engine.getPending()).toEqual({ [counter!]: ['SAVE'], [holder!]: ['CLOSE'] })
    work.finish()
    await saving
    await closing
    expect(made.feed()).toEqual([['holder.run', 'over']])
  })

  test('payloads reach the machine, stripped of fields nobody declared', async () => {
    const { open, send } = createShopEngine()
    const { instanceId } = await open('order.place')
    const { context } = await send(instanceId, {
      type: 'SELECT_PAYMENT',
      id: 'cash',
      orderId: 'forged',
    })
    expect(context).toMatchObject({ paymentId: 'cash', orderId: null })
  })
})

const holderEvents = { NOTE: null, CLOSE: null }

/** A Flow that holds another one as its inline child until CLOSE */
function holderOf(intentId: string): FlowRegistration {
  const flow = defineFlow({
    intentId: 'holder.run',
    meta: { title: 'Holder', description: 'Holds another Flow' },
    schema: z.object({}),
    events: holderEvents,
    machine: setup({
      types: {} as {
        context: { notes: number }
        events: EventUnion<typeof holderEvents> | { type: 'done.dismissed' }
      },
    }).createMachine({
      context: { notes: 0 },
      initial: 'holding',
      states: {
        holding: {
          meta: { child: { intentId } },
          on: {
            NOTE: { actions: assign({ notes: ({ context }) => context.notes + 1 }) },
            CLOSE: 'over',
            'done.dismissed': 'idle',
          },
        },
        idle: {
          on: {
            NOTE: {
              actions: assign({ notes: ({ context }) => context.notes + 1 }),
            },
          },
        },
        over: { type: 'final' },
      },
    }),
  })
  return { flow, intent: defineIntent({ flow, examples: ['Hold it'] }) }
}

describe('an event with a handler', () => {
  test('the state follows an event while its handler runs', async () => {
    const { engine, instanceId, payment, confirmed, shop } = await confirming()
    expect(engine.get(instanceId)).toMatchObject({
      state: 'processing',
      revision: 2,
      tags: ['busy'],
    })
    expect(engine.getPending()).toEqual({ [instanceId]: ['CONFIRM'] })
    payment.answer({ event: { type: 'SUCCESS', orderId: 'order-7' } })
    expect((await confirmed).changes).toHaveLength(2)
    expect(engine.get(instanceId)).toMatchObject({
      state: 'confirmed',
      status: 'done',
      revision: 3,
      events: [],
      output: { orderId: 'order-7' },
      followUp: {
        intentId: 'order.track',
        label: 'Track Order',
        entities: { orderId: 'order-7' },
      },
    })
    expect(shop.placed).toHaveLength(1)
    expect(engine.getPending()).toEqual({})
  })

  test('shows its new state before send returns', async () => {
    const { open, send, engine } = createShopEngine()
    const { instanceId } = await open('order.place')
    const sending = send(instanceId, 'CONFIRM')
    expect(engine.get(instanceId)?.state).toBe('processing')
    expect(await sending).toMatchObject({ state: 'confirmed' })
  })

  test('a press twice in a row runs the handler once', async () => {
    const { send, instanceId, payment, confirmed, shop } = await confirming()
    expect(await refusalOf(send(instanceId, 'CONFIRM'))).toMatchObject({
      code: 'INVALID_TRANSITION',
    })
    payment.answer(declined)
    await confirmed
    expect(shop.placed).toHaveLength(1)
  })

  test('two that the state takes run one after the other', async () => {
    const { send, engine, instanceId, work } = await counting()
    const saving = [send(instanceId, 'SAVE'), send(instanceId, 'SAVE')]
    await settled()
    expect(work.calls).toHaveLength(1)
    expect(engine.getPending()).toEqual({ [instanceId]: ['SAVE', 'SAVE'] })
    work.finish()
    await saving[0]
    await settled()
    expect(work.calls).toHaveLength(2)
    work.finish()
    await saving[1]
    expect(engine.getRecords()).toMatchObject([{ answered: { SAVE: 2 } }])
  })

  test('families do not wait for each other', async () => {
    const { open, send, payment, confirmed, feed } = await confirming()
    const other = await open('order.track', { orderId: 'a' })
    await send(other.instanceId, 'REFRESH')
    expect(feed()).toEqual([
      ['order.place', 'processing'],
      ['order.track', 'viewing'],
    ])
    payment.answer(declined)
    await confirmed
  })

  test('an alias runs the handler it names', async () => {
    const { open, send, shop } = createShopEngine()
    const { instanceId } = await open('order.place')
    shop.confirm = () => declined
    expect(await send(instanceId, 'CONFIRM')).toMatchObject({
      state: 'failed',
      context: { errorMessage: 'declined' },
    })
    shop.confirm = undefined
    expect(await send(instanceId, 'RETRY')).toMatchObject({
      state: 'confirmed',
      output: { orderId: 'order-2' },
    })
  })

  test('a handler can change props alone', async () => {
    const { open, send } = createShopEngine()
    const { instanceId } = await open('order.track', { orderId: 'order-1' })
    expect(await send(instanceId, 'REFRESH')).toMatchObject({
      props: { orderId: 'order-1', status: 'ready' },
      revision: 3,
    })
  })

  test('handlers and readers cannot change what the engine holds', async () => {
    const { open, engine, registry } = createShopEngine({})
    const runner = createRunner({ registry, session: customer })
    const meddling = createFlowEngine({
      registry,
      session: customer,
      runner: {
        ...runner,
        async handle({ props, context }) {
          props.quantity = 99
          context.size = 'huge'
        },
      },
    })
    const { instanceId, props, context } = await meddling.open({ intentId: 'order.place' })
    const known = structuredClone({ props, context })
    await meddling.send({ instanceId, event: { type: 'CONFIRM' } })
    expect(meddling.getSnapshots()).toMatchObject([known])

    await open('order.place')
    engine.getRecords()[0]!.props.quantity = 99
    expect(engine.getRecords()[0]?.props.quantity).toBe(1)
  })
})

describe('an event that is refused', () => {
  test.each([
    'SUCCESS',
    'FAILURE',
    'done.selected',
    'done.dismissed',
    'xstate.init',
    'xstate.done.state.x',
    'toString',
    '__proto__',
    '*',
  ])('because %s is no event for a client', async (type) => {
    const { open, send, engine, shop } = createShopEngine()
    const { instanceId } = await open('order.place')
    await send(instanceId, 'ADD_ITEM')
    const before = engine.getRecords()
    const forged = { type, orderId: 'forged', output: { drinkId: 'x' } }
    expect(await refusalOf(send(instanceId, forged))).toMatchObject({ code: 'INVALID_EVENT' })
    expect(engine.getRecords()).toEqual(before)
    expect(shop.placed).toEqual([])
  })

  test('because it is forged while the payment runs', async () => {
    const { send, engine, instanceId, payment, confirmed } = await confirming()
    const forging = send(instanceId, { type: 'SUCCESS', orderId: 'forged' })
    payment.answer(declined)
    await confirmed
    expect(await refusalOf(forging)).toMatchObject({ code: 'INVALID_EVENT' })
    expect(engine.get(instanceId)?.state).toBe('failed')
  })

  test('names what is wrong with a payload', async () => {
    const { open, send } = createShopEngine()
    const { instanceId } = await open('order.place')
    expect(await refusalOf(send(instanceId, { type: 'SELECT_PAYMENT', id: 4 }))).toMatchObject({
      code: 'INVALID_PAYLOAD',
      details: { issues: [{ path: 'id' }] },
    })
  })

  test('because the state does not take it, says what it takes', async () => {
    const { open, send, engine } = createShopEngine()
    const { instanceId } = await open('order.place')
    expect(await refusalOf(send(instanceId, 'RETRY'))).toMatchObject({
      code: 'INVALID_TRANSITION',
      details: { state: 'review', allowed: expect.arrayContaining(['CONFIRM']) },
    })
    expect(engine.get(instanceId)).toMatchObject({ revision: 1 })
  })

  test('because there is no such Flow, or not any more', async () => {
    const { open, send, engine } = createShopEngine()
    expect(await refusalOf(send('unknown', 'CONFIRM'))).toMatchObject({
      code: 'INSTANCE_NOT_FOUND',
      instanceId: 'unknown',
    })
    const { instanceId } = await open('order.place')
    await engine.dismiss(instanceId, 'cancelled')
    expect(await refusalOf(send(instanceId, 'CONFIRM'))).toMatchObject({
      code: 'INSTANCE_NOT_FOUND',
    })
  })

  test('because this user may not use the Flow', async () => {
    const { open, engine } = createShopEngine()
    const { instanceId } = await open('order.place')
    const later = createShopEngine({ records: engine.getRecords(), session: { userId: 'ada' } })
    expect(await refusalOf(later.send(instanceId, 'CONFIRM'))).toMatchObject({
      code: 'PERMISSION_DENIED',
      message: 'You do not have access to Place Order.',
    })
    // Nobody is stuck with it
    await later.engine.dismiss(instanceId, 'cancelled')
    expect(later.engine.getSnapshots()).toEqual([])
  })

  test('because the Flow is not as the caller saw it, at once or at its turn', async () => {
    const { engine, send, instanceId, work, ticks } = await counting()
    await send(instanceId, 'TICK')
    const tick = { instanceId, event: { type: 'TICK' } }
    expect(await refusalOf(engine.send({ ...tick, expectedRevision: 1 }))).toMatchObject({
      code: 'STATE_CONFLICT',
    })
    await engine.send({ ...tick, expectedRevision: 2 })
    expect(ticks()).toBe(2)

    const saving = send(instanceId, 'SAVE')
    const { revision } = engine.get(instanceId)!
    const waiting = refusalOf(
      engine.send({ instanceId, event: { type: 'SAVE' }, expectedRevision: revision }),
    )
    work.finish()
    await saving
    expect(await waiting).toMatchObject({
      code: 'STATE_CONFLICT',
      message: 'This changed in the meantime. Please check it and try again.',
    })
    expect(work.calls).toHaveLength(1)
  })
})

describe('a handler that fails puts the Flow back', () => {
  const cause = new Error('card 4111 refused by 10.0.0.1')

  test.each<[string, () => unknown, object, string[]]>([
    [
      'throws a FlowError',
      fail(new FlowError('RATE_LIMITED', 'Slow down', { retryAfter: 5 })),
      { code: 'RATE_LIMITED', message: 'Slow down', retryAfter: 5 },
      [],
    ],
    [
      'throws an Error',
      fail(cause),
      { code: 'MUTATION_FAILED', message: 'Something went wrong. Please try again.' },
      ['card 4111'],
    ],
    [
      'raises an event the state does not take',
      () => ({ event: 'done.selected' }),
      { code: 'INTERNAL_ERROR' },
      ['raised done.selected, which the state "processing" does not accept'],
    ],
    [
      'raises an event of XState',
      () => ({ event: 'xstate.init' }),
      { code: 'INTERNAL_ERROR' },
      ['does not accept'],
    ],
    [
      'raises a client event',
      () => ({ event: 'CANCEL' }),
      { code: 'INTERNAL_ERROR' },
      ['an event for clients'],
    ],
    [
      'raises an event with a wrong payload',
      () => ({ event: { type: 'SUCCESS' } }),
      { code: 'INTERNAL_ERROR' },
      ['wrong payload (orderId'],
    ],
    [
      'raises something without a type',
      () => ({ event: {} }),
      { code: 'INTERNAL_ERROR' },
      ['without a type'],
    ],
    [
      'patches props with a wrong value',
      () => ({ props: { quantity: 'two' }, event: { type: 'SUCCESS', orderId: 'x' } }),
      {
        code: 'INVALID_PROPS',
        details: { issues: [expect.objectContaining({ path: 'quantity' })] },
      },
      ['props from the handler of CONFIRM'],
    ],
    [
      'patches an unknown prop',
      () => ({ props: { quanttiy: 2 } }),
      {
        code: 'INVALID_PROPS',
        details: { issues: [expect.objectContaining({ path: 'quanttiy' })] },
      },
      ['props from the handler of CONFIRM'],
    ],
    [
      'patches props but then raises a wrong event',
      () => ({ props: { quantity: 9 }, event: 'NOPE' }),
      { code: 'INTERNAL_ERROR' },
      ['raised NOPE'],
    ],
    [
      'returns the event itself',
      () => ({ type: 'SUCCESS' }),
      { code: 'INTERNAL_ERROR' },
      ['returned "type"'],
    ],
    ['returns a string', () => 'SUCCESS', { code: 'INTERNAL_ERROR' }, ['returned a string']],
  ])('when it %s', async (_, confirm, expected, reported) => {
    const { open, followSend, send, engine, shop, errors } = createShopEngine()
    const opened = await open('order.place')
    const { instanceId } = opened
    shop.confirm = confirm
    const { changes, error, failures } = await followSend(instanceId, 'CONFIRM')

    expect(changes.map(({ state, revision }) => [state, revision])).toEqual([
      ['processing', 2],
      ['review', 3],
    ])
    expect(error).toMatchObject(expected)
    expect(failures).toEqual([])
    expect(JSON.stringify(error?.toPayload())).not.toContain('10.0.0.1')
    expect(engine.get(instanceId)).toEqual({ ...opened, revision: 3 })
    expect(errors.map((entry) => (entry.error.cause as Error).message)).toEqual(
      reported.map((text) => expect.stringContaining(text)),
    )
    const info = { operation: 'send', intentId: 'order.place', instanceId }
    expect(errors.map((entry) => entry.info)).toEqual(reported.map(() => info))

    shop.confirm = undefined
    expect((await send(instanceId, 'CONFIRM')).state).toBe('confirmed')
  })

  test('and what the user changed meanwhile stays', async () => {
    const { followSend, send, engine, instanceId, ticks, work } = await counting()
    await send(instanceId, 'TICK')
    const saving = followSend(instanceId, 'SAVE')
    await send(instanceId, 'TICK')
    await send(instanceId, 'TICK')
    expect(engine.getRecords()).toMatchObject([
      { unfinished: 'SAVE', machine: { context: { ticks: 3 } } },
    ])
    work.fail(new Error('down'))
    expect((await saving).error).toMatchObject({ code: 'MUTATION_FAILED' })
    expect(ticks()).toBe(3)
    expect(engine.getRecords()[0]).not.toHaveProperty('unfinished')
  })

  test('but not what the state from before would not take, or would do more with', async () => {
    const events = { SAVE: null, NOTE: null, STEP: null }
    const answer = openAnswer()
    const flow = defineFlow({
      intentId: 'note.write',
      meta: { title: 'Write Note', description: 'Writes a note' },
      schema: z.object({}),
      events,
      machine: createMachine({
        initial: 'writing',
        states: {
          writing: { on: { SAVE: 'saving', STEP: 'over' } },
          saving: { on: { NOTE: { actions: assign({}) }, STEP: { actions: assign({}) } } },
          over: { type: 'final' },
        },
      }),
    })
    const made = createShopEngine({
      extraFlows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Write'] }),
          handlers: defineEventHandlers({
            flow,
            handlers: { SAVE: () => answer.promise as never },
          }),
        },
      ],
    })
    const { instanceId } = await made.open('note.write')
    const saving = made.followSend(instanceId, 'SAVE')
    await made.send(instanceId, 'NOTE')
    await made.send(instanceId, 'STEP')
    answer.fail(new Error('down'))
    await saving
    expect(made.engine.get(instanceId)).toMatchObject({ state: 'writing', status: 'active' })
  })

  test('an event that waited behind a failed one is dropped, a dismissal is not', async () => {
    const { followSend, engine, instanceId, work, errors } = await counting()
    const saving = followSend(instanceId, 'SAVE')
    const waiting = followSend(instanceId, 'SAVE')
    const closing = engine.dismiss(instanceId, 'cancelled')
    work.fail(new Error('down'))
    expect((await saving).error).toMatchObject({ code: 'MUTATION_FAILED' })
    expect((await waiting).error).toMatchObject({ code: 'STATE_CONFLICT' })
    await closing
    expect(work.calls).toHaveLength(1)
    expect(engine.getSnapshots()).toEqual([])
    expect(engine.getPending()).toEqual({})
    expect(errors).toHaveLength(1)
  })

  test('a logger that throws changes nothing', async () => {
    const { open, send, shop } = createShopEngine({ onError: fail(new Error('logger')) })
    const { instanceId } = await open('order.place')
    shop.confirm = fail(cause)
    expect(await refusalOf(send(instanceId, 'CONFIRM'))).toMatchObject({
      code: 'MUTATION_FAILED',
      cause,
    })
  })
})

describe('the time limit', () => {
  test('ends a handler that never settles, and lets others in', async () => {
    const { open, followSend, engine, shop, errors } = createShopEngine({ handlerTimeoutMs: 20 })
    const { instanceId } = await open('order.place')
    shop.confirm = () => new Promise(() => {})
    const sent = followSend(instanceId, 'CONFIRM')
    const closing = engine.dismiss(instanceId, 'cancelled')
    const { error, changes } = await sent
    expect(error).toMatchObject({ code: 'TIMEOUT' })
    expect(changes.at(-1)).toMatchObject({ state: 'review' })
    expect(shop.signals[0]?.aborted).toBe(true)
    await closing
    expect(engine.getSnapshots()).toEqual([])
    expect(errors).toMatchObject([{ error: { code: 'TIMEOUT' } }])
  })

  test('ends a handler that waits for an overlay to take its own place', async () => {
    const { open, followSend, followOpen, shop } = createShopEngine({ handlerTimeoutMs: 20 })
    const { instanceId } = await open('order.place')
    let opening: ReturnType<typeof followOpen> | undefined
    shop.confirm = () => (opening = followOpen('order.place'))
    expect((await followSend(instanceId, 'CONFIRM')).error).toMatchObject({ code: 'TIMEOUT' })
    expect((await opening)?.changes).toMatchObject([
      { state: 'review', status: 'active' },
      { instanceId, state: 'review', status: 'dismissed' },
    ])
  })

  test('an answer for a Flow that is gone is dropped, and reported', async () => {
    const { open, send, engine, shop, errors } = createShopEngine({ handlerTimeoutMs: 20 })
    const { instanceId } = await open('order.place')
    const payment = openAnswer()
    shop.confirm = () => payment.promise
    await refusalOf(send(instanceId, 'CONFIRM'))
    await engine.dismiss(instanceId, 'cancelled')
    payment.answer({ event: { type: 'SUCCESS', orderId: 'late' } })
    await settled()
    expect(engine.getSnapshots()).toEqual([])
    expect(errors[1]).toMatchObject({
      error: {
        code: 'TIMEOUT',
        cause: { message: expect.stringContaining('CONFIRM finished after') },
      },
      info: { operation: 'send', instanceId },
    })
  })

  test('ends a hydrator too', async () => {
    const { open, shop } = createShopEngine({ handlerTimeoutMs: 20 })
    shop.readMenu = () => new Promise(() => {})
    expect(await refusalOf(open('menu.browse'))).toMatchObject({ code: 'TIMEOUT' })
  })
})

const keysOf = ({ shop }: Pick<ShopEngine, 'shop'>) =>
  shop.placed.map(({ idempotencyKey }) => idempotencyKey)

/** Chooses a drink in the menu that is open */
async function choose({ engine, send }: ShopEngine): Promise<void> {
  const child = engine.getSnapshots().find(({ intentId }) => intentId === 'menu.browse')!
  await send(child.instanceId, { type: 'SELECT', drinkId: 'latte' })
}

describe('the idempotency key', () => {
  test('stays the same after a lost connection and a timeout, and is a new one after an answer', async () => {
    const made = createShopEngine({ handlerTimeoutMs: 20 })
    const { open, send, shop } = made
    const { instanceId } = await open('order.track', { orderId: 'a' })
    await send(instanceId, 'REFRESH')
    const order = await open('order.place')
    shop.confirm = fail(new TypeError('fetch failed'))
    await refusalOf(send(order.instanceId, 'CONFIRM'))
    shop.confirm = () => new Promise(() => {})
    await refusalOf(send(order.instanceId, 'CONFIRM'))
    // A change in between makes no other request of it
    await send(order.instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })
    shop.confirm = () => declined
    await send(order.instanceId, 'CONFIRM')
    await send(order.instanceId, 'RETRY')
    await send(order.instanceId, 'RETRY')
    expect(keysOf(made)).toEqual([
      `${order.instanceId}:CONFIRM:0`,
      `${order.instanceId}:CONFIRM:0`,
      `${order.instanceId}:CONFIRM:0`,
      // An alias counts under its own type
      `${order.instanceId}:RETRY:0`,
      `${order.instanceId}:RETRY:1`,
    ])
  })

  test('a declined payment is an answer', async () => {
    const seen: string[] = []
    const events = { PAY: null }
    let isDeclined = true
    const flow = defineFlow({
      intentId: 'bill.pay',
      meta: { title: 'Pay Bill', description: 'Pays a bill' },
      schema: z.object({}),
      events,
      internalEvents: { PAID: null, DECLINED: null },
      machine: createMachine({
        initial: 'open',
        states: {
          open: { on: { PAY: 'paying' } },
          paying: { on: { PAID: 'paid', DECLINED: 'open' } },
          paid: { type: 'final' },
        },
      }),
    })
    const { open, send } = createShopEngine({
      extraFlows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Pay'] }),
          handlers: defineEventHandlers({
            flow,
            handlers: {
              PAY({ idempotencyKey }) {
                seen.push(idempotencyKey)
                return { event: isDeclined ? 'DECLINED' : 'PAID' }
              },
            },
          }),
        },
      ],
    })
    const { instanceId } = await open('bill.pay')
    expect(await send(instanceId, 'PAY')).toMatchObject({ state: 'open' })
    isDeclined = false
    expect(await send(instanceId, 'PAY')).toMatchObject({ state: 'paid' })
    expect(seen).toEqual([`${instanceId}:PAY:0`, `${instanceId}:PAY:1`])
  })

  test('no two Flows have the same key', async () => {
    const made = createShopEngine()
    const first = await made.open('order.place')
    await made.send(first.instanceId, 'CONFIRM')
    const second = await made.open('order.place')
    await made.send(second.instanceId, 'CONFIRM')
    expect(keysOf(made)).toEqual([
      `${first.instanceId}:CONFIRM:0`,
      `${second.instanceId}:CONFIRM:0`,
    ])
  })

  describe('of the end of a child', () => {
    test('is another one for each choice that the API answered', async () => {
      const made = createShopEngine()
      const { instanceId } = await made.open('order.place')
      await made.send(instanceId, 'ADD_ITEM')
      await choose(made)
      await made.send(instanceId, 'ADD_ITEM')
      await choose(made)
      expect(made.shop.added).toEqual([
        `${instanceId}:done.selected:0`,
        `${instanceId}:done.selected:1`,
      ])
    })

    test('is the same when the user chooses again after an answer that got lost', async () => {
      const made = createShopEngine()
      const { instanceId } = await made.open('order.place')
      await made.send(instanceId, 'ADD_ITEM')
      made.shop.addDrink = fail(new Error('no connection'))
      await choose(made)
      // The menu is open again, as another Flow
      const records = JSON.parse(JSON.stringify(made.engine.getRecords())) as FlowRecord[]
      expect(records).toHaveLength(2)

      const later = createShopEngine({ records })
      await choose(later)
      expect(later.shop.added).toEqual(made.shop.added)
      expect(later.shop.added).toEqual([`${instanceId}:done.selected:0`])
    })

    test('names the child that was dismissed, because the same one does not come back', async () => {
      const keys: string[] = []
      const flow = defineFlow({
        intentId: 'box.make',
        meta: { title: 'Box', description: 'Box' },
        schema: z.object({}),
        events: { ASK: null },
        machine: createMachine({
          initial: 'idle',
          states: {
            idle: { on: { ASK: 'asking' } },
            asking: {
              meta: { child: { intentId: 'menu.browse' } },
              on: { 'done.selected': 'idle', 'done.dismissed': 'idle' },
            },
          },
        }) as never,
      })
      const handlers = defineEventHandlers({
        flow,
        handlers: {
          'done.dismissed': ({ idempotencyKey }: { idempotencyKey: string }) => {
            keys.push(idempotencyKey)
            throw new Error('no connection')
          },
        } as never,
      })
      const { open, send, engine } = createShopEngine({
        extraFlows: [{ flow, intent: defineIntent({ flow, examples: ['Box'] }), handlers }],
      })
      const { instanceId } = await open('box.make')
      const children: string[] = []
      for (let round = 0; round < 2; round += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await send(instanceId, 'ASK')
        children.push(
          engine.getSnapshots().find(({ intentId }) => intentId === 'menu.browse')!.instanceId,
        )
        // oxlint-disable-next-line no-await-in-loop
        await engine.dismiss(children[round]!, 'cancelled')
      }
      expect(keys).toEqual(children.map((child) => `${instanceId}:done.dismissed:0-${child}`))
    })
  })

  test('is the same after a reload in the middle of a handler', async () => {
    const { engine, instanceId, shop } = await confirming()
    const records = JSON.parse(JSON.stringify(engine.getRecords())) as FlowRecord[]
    expect(records).toMatchObject([
      { unfinished: 'CONFIRM', machine: { value: 'review' }, status: 'active', answered: {} },
    ])
    const later = createShopEngine({ records })
    expect(later.feed()).toEqual([['order.place', 'review']])
    expect(later.engine.getRecords()[0]).not.toHaveProperty('unfinished')
    await later.send(instanceId, 'CONFIRM')
    expect(keysOf(later)).toEqual(keysOf({ shop }))
  })
})

test('a record of a Flow that was dismissed is not opened again', async () => {
  const first = createShopEngine()
  await first.open('order.place')
  const [record] = first.engine.getRecords()
  const later = createShopEngine({ records: [{ ...record!, status: 'dismissed' }] })
  expect(later.feed()).toEqual([])
  expect(later.errors).toEqual([])
})

describe('a request whose signal is aborted while it waits', () => {
  const over = { code: 'SERVICE_UNAVAILABLE', message: 'The turn is over, so nothing was done.' }

  test.each<[string, (made: Awaited<ReturnType<typeof counting>>, signal: AbortSignal) => unknown]>(
    [
      [
        'sends nothing',
        ({ engine, instanceId }, signal) =>
          engine.send({ instanceId, event: { type: 'SAVE' } }, undefined, { signal }),
      ],
      [
        'closes nothing',
        ({ engine, instanceId }, signal) =>
          engine.dismiss(instanceId, 'cancelled', undefined, { signal }),
      ],
    ],
  )('%s', async (_, request) => {
    const made = await counting()
    const saving = made.send(made.instanceId, 'SAVE')
    const controller = new AbortController()
    const refused = refusalOf(Promise.resolve(request(made, controller.signal)))
    controller.abort()
    made.work.finish()
    await saving
    expect(await refused).toMatchObject(over)
    expect(made.work.calls).toHaveLength(1)
    expect(made.feed()).toEqual([['counter.run', 'counting']])
  })

  test('opens nothing', async () => {
    const { engine, confirmed, payment, instanceId } = await confirming()
    const controller = new AbortController()
    // It takes the place of the order, once that has been placed
    const opening = engine.open(
      { intentId: 'menu.browse', displayMode: 'fullscreen' },
      undefined,
      controller,
    )
    const refused = refusalOf(opening)
    await settled()
    controller.abort()
    payment.answer(declined)
    await confirmed
    expect(await refused).toMatchObject(over)
    expect(engine.getSnapshots()).toMatchObject([{ instanceId, state: 'failed' }])
  })
})

describe('dismissing', () => {
  test('ends the Flow and makes no request', async () => {
    const { open, engine, followDismiss, calls } = createShopEngine()
    const { instanceId } = await open('order.place')
    calls.length = 0
    expect((await followDismiss(instanceId)).changes).toMatchObject([
      { status: 'dismissed', dismissReason: 'cancelled', events: [], revision: 2, state: 'review' },
    ])
    expect(engine.getSnapshots()).toEqual([])
    expect(calls).toEqual([])
    expect((await followDismiss(instanceId)).error).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
  })

  test('says why', async () => {
    const { open, engine } = createShopEngine()
    const { instanceId } = await open('menu.browse')
    const reasons: unknown[] = []
    await engine.dismiss(instanceId, 'expired', {
      onChange: ({ dismissReason }) => reasons.push(dismissReason),
    })
    expect(reasons).toEqual(['expired'])
  })

  test('a finished Flow stays until it is dismissed, as completed', async () => {
    const { open, send, feed, followDismiss } = createShopEngine()
    const { instanceId } = await open('order.place')
    await send(instanceId, 'CONFIRM')
    expect(feed()).toEqual([['order.place', 'confirmed']])
    expect((await followDismiss(instanceId)).changes).toMatchObject([
      { dismissReason: 'completed', output: { orderId: 'order-1' } },
    ])
  })

  test('a Flow that is not dismissable is refused until it is done', async () => {
    const { open, send, engine, followDismiss } = createShopEngine()
    const { instanceId } = await open('order.rush')
    expect((await followDismiss(instanceId)).error).toMatchObject({
      code: 'INVALID_EVENT',
      message: 'This cannot be closed before it is finished.',
    })
    await send(instanceId, 'DONE')
    await engine.dismiss(instanceId, 'cancelled')
    expect(engine.getSnapshots()).toEqual([])
  })

  test('waits for the handler that is at work', async () => {
    const { followDismiss, instanceId, payment, confirmed, shop } = await confirming()
    const closing = followDismiss(instanceId)
    payment.answer({ event: { type: 'SUCCESS', orderId: 'order-7' } })
    await confirmed
    expect((await closing).changes).toMatchObject([
      { state: 'confirmed', dismissReason: 'completed' },
    ])
    expect(shop.placed).toHaveLength(1)
  })
})

/** A Flow that shows one thing, so that there is never a second one of it */
const boardOf = (options: { dismissable?: boolean } = {}): FlowRegistration => {
  const flow = defineFlow({
    intentId: 'board.show',
    meta: { title: 'Board', description: 'Shows a board', ...options },
    entities: z.object({ id: z.string(), note: z.string().optional() }),
    schema: z.object({ id: z.string(), note: z.string().optional() }),
    machine: createMachine({ initial: 'open', states: { open: {} } }),
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: ['Show the board'] }),
    hydrator: defineHydrator({
      flow,
      hydrate: ({ entities }) => {
        if (entities.note === 'fail') throw new Error('no board')
        return entities
      },
      instanceKey: ({ id }) => id,
    }),
  }
}

describe('making room', () => {
  test('an overlay replaces the one before it, inline Flows stack', async () => {
    const { open, engine, followOpen } = createShopEngine()
    await open('menu.browse')
    await open('menu.browse')
    await open('order.place')
    const { changes } = await followOpen('order.place')
    expect(
      changes.map(({ instanceId, status, dismissReason }) => [instanceId, status, dismissReason]),
    ).toEqual([
      ['flow_4', 'active', undefined],
      ['flow_3', 'dismissed', 'replaced'],
    ])
    await open('menu.browse', {}, { displayMode: 'modal' })
    await open('menu.browse', {}, { displayMode: 'sheet' })
    expect(engine.getSnapshots().map(({ displayMode }) => displayMode)).toEqual([
      'inline',
      'inline',
      'fullscreen',
      'modal',
      'sheet',
    ])
  })

  test('overlays started at once leave one', async () => {
    const { engine, open } = createShopEngine()
    await Promise.all([open('order.place'), open('order.place'), open('order.place')])
    expect(engine.getSnapshots()).toHaveLength(1)
  })

  test('one with the same instanceKey gives way to a new one', async () => {
    const { open, engine } = createShopEngine({ extraFlows: [boardOf({ dismissable: false })] })
    await open('board.show', { id: 'a' })
    await open('board.show', { id: 'b' })
    await open('board.show', { id: 'a', note: 'new' })
    expect(engine.getSnapshots().map(({ instanceId, props }) => [instanceId, props])).toEqual([
      ['flow_2', { id: 'b' }],
      ['flow_3', { id: 'a', note: 'new' }],
    ])
    // An overlay is no part of the feed, so both can be there
    await open('board.show', { id: 'b' }, { displayMode: 'sheet' })
    expect(idsOf(engine)).toEqual(['flow_2', 'flow_3', 'flow_4'])
  })

  test('a Flow that cannot open closes nothing', async () => {
    const { open, engine, shop } = createShopEngine({ extraFlows: [boardOf()] })
    await open('order.place')
    await open('board.show', { id: 'a' })
    const before = engine.getRecords()
    shop.drinks = []
    await refusalOf(open('order.place'))
    await refusalOf(open('board.show', { id: 'a', note: 'fail' }))
    await refusalOf(open('board.show', { id: 'b', note: 'fail' }, { replaces: 'flow_2' }))
    expect(engine.getRecords()).toEqual(before)
  })

  test('an overlay that opens lets the handler in the one before it finish first', async () => {
    const { followOpen, payment, confirmed, feed } = await confirming()
    const opening = followOpen('menu.browse', { displayMode: 'fullscreen' })
    await settled()
    expect(feed()).toEqual([['order.place', 'processing']])
    payment.answer({ event: { type: 'SUCCESS', orderId: 'order-7' } })
    await confirmed
    expect((await opening).changes).toMatchObject([
      { intentId: 'menu.browse', status: 'active' },
      { intentId: 'order.place', state: 'confirmed', status: 'dismissed' },
    ])
  })

  test('listeners never see the old one gone and the new one missing', async () => {
    const { open, engine } = createShopEngine()
    await open('order.place')
    const seen: string[][] = []
    engine.subscribe(() => seen.push(idsOf(engine)))
    await open('order.place')
    expect(seen).toEqual([['flow_2']])
  })
})

const fromWords = (instanceId: string, type: string, more = {}) => ({
  instanceId,
  event: { type, ...more },
  isFromWords: true,
})

/** Three Flows in the feed, of which the first is an order */
async function feedOf(options: ShopEngineOptions = {}) {
  const made = createShopEngine(options)
  const order = await made.open('order.place', {}, { displayMode: 'inline' })
  await made.open('menu.browse')
  await made.open('order.track', { orderId: 'a' })
  const moved: string[] = []
  return {
    ...made,
    orderId: order.instanceId,
    moved,
    say: (type: string, more = {}, instanceId = order.instanceId) =>
      made.engine.send(fromWords(instanceId, type, more), { onMove: (id) => moved.push(id) }),
  }
}

describe('the order of the feed', () => {
  test('words move the Flow to the end, a press does not', async () => {
    const { engine, send, say, orderId, moved } = await feedOf()
    await send(orderId, { type: 'SET_SIZE', size: 'small' })
    expect(idsOf(engine)).toEqual(['flow_1', 'flow_2', 'flow_3'])
    const sending = say('SET_SIZE', { size: 'large' })
    expect(idsOf(engine)).toEqual(['flow_2', 'flow_3', 'flow_1'])
    expect(await sending).toMatchObject({ instanceId: 'flow_1', context: { size: 'large' } })
    expect(engine.getSnapshots().map(({ instanceId }) => instanceId)).toEqual(idsOf(engine))
    // Told also when it stands there already, since there may be messages below it
    await say('SET_SIZE', { size: 'large' })
    expect(moved).toEqual(['flow_1', 'flow_1'])
  })

  test('a refused event moves nothing', async () => {
    const { engine, orderId, say } = await feedOf()
    await refusalOf(say('RETRY'))
    const unsure = { ...fromWords(orderId, 'CANCEL'), reading: { confidence: 0 } }
    await refusalOf(engine.send(unsure))
    expect(idsOf(engine)).toEqual(['flow_1', 'flow_2', 'flow_3'])
  })

  test('a Flow moves when its handler starts, and stays there when it fails', async () => {
    const { engine, say, shop, feed } = await feedOf()
    const payment = openAnswer()
    shop.confirm = () => payment.promise
    const sending = refusalOf(say('CONFIRM'))
    expect(feed().at(-1)).toEqual(['order.place', 'processing'])
    payment.fail(new Error('down'))
    await sending
    expect(feed().at(-1)).toEqual(['order.place', 'review'])
    expect(idsOf(engine)).toEqual(['flow_2', 'flow_3', 'flow_1'])
  })

  test('an event in a child moves the Flow at the top, and an inline child goes along', async () => {
    const { registration } = counterRegistration()
    const made = await feedOf({ extraFlows: [registration, holderOf('counter.run')] })
    await made.open('holder.run')
    const [, , , holder, counter] = idsOf(made.engine)
    await made.open('menu.browse')
    await made.say('TICK', {}, counter)
    expect(made.feed().map(([intentId]) => intentId)).toEqual([
      'order.place',
      'menu.browse',
      'order.track',
      'menu.browse',
      'holder.run',
      'counter.run',
    ])
    expect(made.moved).toEqual([holder])
  })

  test('so does an event in an overlay that belongs to it', async () => {
    const { engine, say, moved } = await feedOf()
    await say('ADD_ITEM')
    await say('SELECT', { drinkId: 'latte' }, 'flow_4')
    expect(moved).toEqual(['flow_1', 'flow_1'])
    expect(idsOf(engine)).toEqual(['flow_2', 'flow_3', 'flow_1'])
  })

  test('an overlay does not move', async () => {
    const { open, engine, say, moved } = await feedOf()
    const sheet = await open('order.place')
    await open('menu.browse')
    const before = idsOf(engine)
    await say('SET_SIZE', { size: 'large' }, sheet.instanceId)
    expect(idsOf(engine)).toEqual(before)
    expect(moved).toEqual([])
  })
})

describe('replaces', () => {
  const sure = { confidence: 1, unmatched: [] }
  const inline = { displayMode: 'inline' } as const

  test('opens the new one first and closes the old one after it', async () => {
    const { open, engine, followOpen } = createShopEngine()
    const old = await open('order.place', {}, inline)
    await open('menu.browse')
    const { changes } = await followOpen('order.place', {
      ...inline,
      entities: { quantity: 2 },
      replaces: old.instanceId,
      reading: sure,
    })
    expect(changes).toMatchObject([
      { instanceId: 'flow_3', status: 'active', props: { quantity: 2 } },
      { instanceId: old.instanceId, status: 'dismissed', dismissReason: 'replaced' },
    ])
    expect(idsOf(engine)).toEqual(['flow_2', 'flow_3'])
  })

  test('without it, one of the same intent stays beside the new one', async () => {
    const { open, engine } = createShopEngine()
    await open('order.place', {}, { ...inline, reading: sure })
    await open('order.place', {}, { ...inline, reading: sure })
    expect(idsOf(engine)).toEqual(['flow_1', 'flow_2'])
  })

  test('takes the place of a Flow that is not dismissable', async () => {
    const { open, engine } = createShopEngine()
    const { instanceId } = await open('order.rush')
    await open('menu.browse', {}, { replaces: instanceId, reading: sure })
    expect(idsOf(engine)).toEqual(['flow_2'])
  })

  test('a new one that cannot open leaves the old one', async () => {
    const { open, engine, shop } = createShopEngine()
    const { instanceId } = await open('order.track', { orderId: 'a' })
    shop.readMenu = fail(new Error('no menu'))
    await refusalOf(open('menu.browse', {}, { replaces: instanceId, reading: sure }))
    expect(idsOf(engine)).toEqual([instanceId])
  })

  test('a finished one stays', async () => {
    const { open, send, feed } = createShopEngine()
    const { instanceId } = await open('order.place', {}, inline)
    await send(instanceId, 'CONFIRM')
    await open('order.place', {}, { ...inline, replaces: instanceId, reading: sure })
    expect(feed()).toEqual([
      ['order.place', 'confirmed'],
      ['order.place', 'review'],
    ])
  })

  test('one that finishes while the new one is prepared stays too', async () => {
    const { open, send, feed, shop } = createShopEngine()
    const { instanceId } = await open('order.place', {}, inline)
    const menu = openAnswer()
    shop.readMenu = () => menu.promise
    const opening = open('menu.browse', {}, { replaces: instanceId, reading: sure })
    await send(instanceId, 'CONFIRM')
    menu.answer({ drinks: shop.drinks })
    await opening
    expect(feed()).toEqual([
      ['order.place', 'confirmed'],
      ['menu.browse', 'browsing'],
    ])
  })

  /** Asks for a menu instead of a Flow, for a model, and checks that `check` says the same */
  async function refusedFor({ engine, calls }: ShopEngine, replaces: string) {
    const before = [idsOf(engine), [...calls]]
    const request = { intentId: 'menu.browse', replaces, reading: sure }
    const refusal = await refusalOf(engine.open(request))
    expect(await refusalOf(() => engine.check(request))).toMatchObject({
      code: refusal.code,
      message: refusal.message,
    })
    expect([idsOf(engine), calls]).toEqual(before)
    return refusal
  }

  test('an unknown one is INSTANCE_NOT_FOUND', async () => {
    expect(await refusedFor(createShopEngine(), 'unknown')).toMatchObject({
      code: 'INSTANCE_NOT_FOUND',
      message: 'This is no longer available.',
    })
  })

  test('one with a handler at work is not replaced', async () => {
    const made = await confirming({}, 'inline')
    expect(await refusedFor(made, made.instanceId)).toMatchObject({
      code: 'INVALID_TRANSITION',
      message:
        'Nothing was opened, because "Place Order" is being worked on right now. Tell the user, and wait for how it ends.',
    })
    made.payment.answer(declined)
    await made.confirmed
  })

  test('a child is not replaced by itself', async () => {
    const made = createShopEngine()
    const { instanceId } = await made.open('order.place')
    await made.send(instanceId, 'ADD_ITEM')
    expect(await refusedFor(made, 'flow_2')).toMatchObject({
      code: 'INVALID_TRANSITION',
      message:
        'Nothing was opened, because "Browse Menu" belongs to another Flow and cannot be replaced by itself. Change it with send_event.',
    })
  })

  describe('of an answer that a person presses', () => {
    test('opens all the same when that Flow is gone or finished', async () => {
      const { open, send, engine } = createShopEngine()
      await open('menu.browse', {}, { replaces: 'gone' })
      const { instanceId } = await open('order.place', {}, inline)
      await send(instanceId, 'CONFIRM')
      await open('menu.browse', {}, { replaces: instanceId })
      expect(idsOf(engine)).toEqual(['flow_1', 'flow_2', 'flow_3'])
    })

    test('waits for the handler in it, and then takes its place or leaves the receipt', async () => {
      for (const answer of [declined, { event: { type: 'SUCCESS', orderId: 'order-7' } }]) {
        // oxlint-disable no-await-in-loop -- each case has its own engine
        const { open, instanceId, payment, confirmed, feed } = await confirming({}, 'inline')
        const opening = open('menu.browse', {}, { replaces: instanceId })
        await settled()
        expect(feed()).toEqual([['order.place', 'processing']])
        payment.answer(answer)
        await confirmed
        await opening
        // oxlint-enable no-await-in-loop
        const receipt = answer === declined ? [] : [['order.place', 'confirmed']]
        expect(feed()).toEqual([...receipt, ['menu.browse', 'browsing']])
      }
    })

    test('closes a child, and its parent hears of it', async () => {
      const { open, send, feed } = createShopEngine()
      const { instanceId } = await open('order.place')
      await send(instanceId, 'ADD_ITEM')
      await open('order.track', { orderId: 'a' }, { replaces: 'flow_2' })
      expect(feed()).toEqual([
        ['order.place', 'review'],
        ['order.track', 'viewing'],
      ])
    })
  })
})

describe('listeners', () => {
  test('hear once of each change, until they leave', async () => {
    const { open, send, engine } = createShopEngine()
    const { instanceId } = await open('order.place')
    const states: unknown[] = []
    const listener = () => states.push(engine.get(instanceId)?.state)
    const leave = engine.subscribe(listener)
    await send(instanceId, 'CONFIRM')
    expect(states).toEqual(['processing', 'confirmed'])
    leave()
    await engine.dismiss(instanceId, 'cancelled')
    expect(states).toHaveLength(2)
  })

  test('may act themselves, and may throw', async () => {
    const { open, engine, send } = createShopEngine()
    const { instanceId } = await open('order.place')
    engine.subscribe(fail(new Error('listener')))
    engine.subscribe(() => {
      if (engine.get(instanceId)?.context.size === 'large') {
        void send(instanceId, { type: 'SET_SIZE', size: 'small' })
      }
    })
    await send(instanceId, { type: 'SET_SIZE', size: 'large' })
    expect(engine.get(instanceId)).toMatchObject({ context: { size: 'small' }, revision: 3 })
  })

  test('get the same snapshot until the Flow changes', async () => {
    const { open, send, engine } = createShopEngine()
    const { instanceId } = await open('order.place')
    await open('menu.browse')
    const before = engine.getSnapshots()
    await send(instanceId, { type: 'SET_SIZE', size: 'large' })
    const after = engine.getSnapshots()
    expect(after[0]).not.toBe(before[0])
    expect(after[1]).toBe(before[1])
  })
})

describe('records', () => {
  test('bring the Flows back in their order, as plain JSON', async () => {
    const { open, send, engine, clock } = createShopEngine({ extraFlows: [boardOf()] })
    const order = await open('order.place')
    clock.time += 1000
    await open('board.show', { id: 'a' })
    await send(order.instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })
    const records = engine.getRecords()
    expect(JSON.parse(JSON.stringify(records))).toEqual(records)
    expect(records).toMatchObject([
      {
        instanceId: 'flow_1',
        flowVersion: '1.2.0',
        revision: 2,
        answered: {},
        openedAt: '2026-01-01T09:00:00.000Z',
        updatedAt: '2026-01-01T09:00:01.000Z',
      },
      { instanceId: 'flow_2', instanceKey: 'a' },
    ])
    const later = createShopEngine({ extraFlows: [boardOf()], records })
    expect(later.engine.getRecords()).toEqual(records)
    expect(later.engine.getSnapshots()).toEqual(engine.getSnapshots())
    expect(later.calls).toEqual([])
  })

  test('one that its Flow no longer knows is dropped and reported, and the others stay', async () => {
    const { open, engine } = createShopEngine()
    await open('menu.browse')
    await open('order.track', { orderId: 'a' })
    await open('order.place')
    const [menu, track, order] = engine.getRecords() as [FlowRecord, FlowRecord, FlowRecord]
    const { engine: later, errors } = createShopEngine({
      records: [
        { ...menu, machine: { status: 'active', value: 'gone', context: {} } },
        track,
        { ...order, intentId: 'gone.run' },
      ],
    })
    expect(idsOf(later)).toEqual([track.instanceId])
    expect(errors).toMatchObject([
      {
        error: { code: 'STATE_CONFLICT' },
        info: { operation: 'load', intentId: 'menu.browse', instanceId: 'flow_1' },
      },
      {
        error: { code: 'FLOW_NOT_FOUND' },
        info: { operation: 'load', intentId: 'gone.run', instanceId: 'flow_3' },
      },
    ])
  })

  test('take the time at which whoever ran the hydrator opened the Flow', async () => {
    const { registry } = createShopRegistry()
    const runner = createRunner({ registry })
    const openedAt = '2025-12-31T23:59:59.000Z'
    const { open, engine } = createShopEngine({
      runner: {
        ...runner,
        hydrate: async (request, signal) => ({
          ...(await runner.hydrate(request, signal)),
          openedAt,
        }),
      },
    })
    await open('menu.browse')
    expect(engine.getRecords()).toMatchObject([{ openedAt, updatedAt: '2026-01-01T09:00:00.000Z' }])
  })
})

describe('definitions alone', () => {
  test('are enough with a runner', async () => {
    const { registry } = createShopRegistry()
    const engine = createFlowEngine({
      registry: [placeOrderFlow],
      session: customer,
      runner: createRunner({ registry, session: customer }),
    })
    const { instanceId } = await engine.open({ intentId: 'order.place' })
    expect(await engine.send({ instanceId, event: { type: 'CONFIRM' } })).toMatchObject({
      state: 'confirmed',
    })
    const stranger = createFlowEngine({
      registry: [placeOrderFlow],
      runner: createRunner({ registry }),
    })
    expect(await refusalOf(stranger.open({ intentId: 'order.place' }))).toMatchObject({
      code: 'AUTH_REQUIRED',
    })
  })

  test('without a runner are refused', () => {
    expect(() => createFlowEngine({ registry: [placeOrderFlow] })).toThrow('need a runner')
  })
})

const noteWith = (collapseOn?: CollapseOn): FlowRegistration => {
  const flow = defineFlow({
    intentId: 'note.show',
    meta: { title: 'Show Note', description: 'Shows a note', ...(collapseOn && { collapseOn }) },
    schema: z.object({}),
    machine: createMachine({ initial: 'open', states: { open: {} } }),
  })
  return { flow, intent: defineIntent({ flow, examples: ['Show the note'] }) }
}

test('the snapshot names collapseOn when it is not the default, by the definition of now', async () => {
  const made = createShopEngine({ extraFlows: [noteWith('same-flow')] })
  expect(await made.open('note.show')).not.toHaveProperty('collapseOn')
  const records = made.engine.getRecords()
  for (const collapseOn of ['any-flow', 'never'] as const) {
    const later = createShopEngine({ extraFlows: [noteWith(collapseOn)], records })
    expect(later.engine.getSnapshots()).toMatchObject([{ revision: 1, collapseOn }])
  }
})

describe('options', () => {
  test('whenUnmatched refuses a typo, which would skip the question', () => {
    expect(() => createShopEngine({ whenUnmatched: 'aks' as never })).toThrow(
      'whenUnmatched must be one of ask, proceed',
    )
  })

  test.each([
    ['minimumConfidence', [-0.1, 50, Number.NaN]],
    ['handlerTimeoutMs', [0, -1, Number.NaN]],
  ])('%s refuses what no engine could work with: %j', (name, values) => {
    for (const value of values) {
      expect(() => createShopEngine({ [name]: value })).toThrow(RangeError)
      expect(() => createShopEngine({ [name]: value })).toThrow(name)
    }
  })

  test('take the ends of their ranges', () => {
    expect(() =>
      createShopEngine({ minimumConfidence: 0, handlerTimeoutMs: Infinity }),
    ).not.toThrow()
    expect(() => createShopEngine({ minimumConfidence: 1 })).not.toThrow()
  })
})
