import { FlowError, flowErrorPayloadSchema, flowSnapshotSchema } from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import * as z from 'zod/mini'
import { createMemoryStore, type InstanceStore } from './index.ts'
import {
  collect,
  deferred,
  createShopServer,
  customer,
  errorsIn,
  lastSnapshot,
  snapshotsIn,
  thread,
} from './testing/fixtures.ts'

const session = customer
const threadId = thread

/** A store in which another process is faster than the first `losses` updates */
function contestedStore(losses: number, matching = (_revision: number) => true): InstanceStore {
  const store = createMemoryStore({ now: () => Date.parse('2026-01-01T09:00:00Z') })
  let remaining = losses
  return {
    ...store,
    async update(record, expectedRevision) {
      if (remaining > 0 && matching(expectedRevision)) {
        remaining -= 1
        const stored = await store.get(record.instanceId)
        if (stored)
          await store.update({ ...stored, revision: stored.revision + 1 }, stored.revision)
      }
      return store.update(record, expectedRevision)
    },
  }
}

describe('invoke', () => {
  test('hydrates, starts the machine and yields a complete snapshot', async () => {
    const { flows } = createShopServer()
    const outputs = await collect(
      flows.invoke({
        intentId: 'order.place',
        entities: { drink: 'espresso', quantity: 2, size: null },
        session,
        threadId,
        eventId: 'open-1',
      }),
    )
    expect(outputs.map(({ type }) => type)).toEqual(['step', 'step', 'flow'])
    const snapshot = lastSnapshot(outputs, 'order.place')
    expect(snapshot).toEqual({
      v: 1,
      instanceId: 'id-1',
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
      ackEventIds: ['open-1'],
      updatedAt: '2026-01-01T09:00:00.000Z',
    })
    expect(z.parse(flowSnapshotSchema, JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  })

  test('without a hydrator, the props are the entities', async () => {
    const { open } = createShopServer()
    expect((await open('order.rush', { ignored: true })).props).toEqual({})
  })

  test.each([
    ['FLOW_NOT_FOUND', { intentId: 'menu.unknown' }],
    ['AUTH_REQUIRED', { intentId: 'order.place', session: {} }],
    ['PERMISSION_DENIED', { intentId: 'order.place', session: { userId: 'bob' } }],
    ['INVALID_ENTITIES', { intentId: 'order.track' }],
    ['INVALID_ENTITIES', { intentId: 'order.place', entities: { quantity: -1 } }],
  ] as const)('refuses with %s', async (code, input) => {
    const { flows, errors } = createShopServer()
    const outputs = await collect(flows.invoke({ session, threadId, eventId: 'open-1', ...input }))
    expect(outputs).toEqual([
      { type: 'error', error: expect.objectContaining({ code, eventId: 'open-1' }) },
    ])
    expect(errors).toEqual([])
    expect(await collect(flows.sync({ session, threadId }))).toEqual([])
  })

  test('names the entity that is wrong', async () => {
    const { flows } = createShopServer()
    const outputs = await collect(flows.invoke({ intentId: 'order.track', session, threadId }))
    expect(errorsIn(outputs)[0]?.details).toMatchObject({ issues: [{ path: 'orderId' }] })
  })

  test('a hydrator that throws is HYDRATION_FAILED, with the cause for onError only', async () => {
    const { flows, shop, errors } = createShopServer()
    const cause = new Error('connection to 10.0.0.1 refused')
    shop.readMenu = () => {
      throw cause
    }
    const outputs = await collect(flows.invoke({ intentId: 'menu.browse', session, threadId }))
    expect(outputs.map((output) => (output.type === 'step' ? output.phase : output.type))).toEqual([
      'start',
      'end',
      'error',
    ])
    expect(errorsIn(outputs)[0]?.code).toBe('HYDRATION_FAILED')
    expect(JSON.stringify(outputs)).not.toContain('10.0.0.1')
    expect(errors[0]?.error.cause).toBe(cause)
    expect(errors[0]?.info).toMatchObject({
      operation: 'invoke',
      intentId: 'menu.browse',
      threadId,
    })
  })

  test('a FlowError from a hydrator keeps its code and message', async () => {
    const { flows, shop } = createShopServer()
    shop.readMenu = () => {
      throw new FlowError('SERVICE_UNAVAILABLE', 'We are closed', { retryAfter: 60 })
    }
    const outputs = await collect(flows.invoke({ intentId: 'menu.browse', session, threadId }))
    expect(errorsIn(outputs)[0]).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'We are closed',
      retryAfter: 60,
    })
  })

  test('props that fail the schema are INVALID_PROPS and reported', async () => {
    const { flows, shop, errors } = createShopServer()
    shop.readMenu = () => ({ drinks: [{ id: 'latte' }] })
    const outputs = await collect(flows.invoke({ intentId: 'menu.browse', session, threadId }))
    expect(errorsIn(outputs)[0]?.code).toBe('INVALID_PROPS')
    expect(errors).toHaveLength(1)
  })

  test('debug adds the cause', async () => {
    const { flows, shop } = createShopServer({ debug: true })
    shop.readMenu = () => {
      throw new Error('no menu')
    }
    const outputs = await collect(flows.invoke({ intentId: 'menu.browse', session, threadId }))
    expect(errorsIn(outputs)[0]?.details).toEqual({ cause: 'Error: no menu' })
  })

  test('a repeated eventId starts one instance, also when sent at once', async () => {
    const { flows } = createShopServer()
    const invoke = () =>
      collect(flows.invoke({ intentId: 'menu.browse', session, threadId, eventId: 'open-1' }))
    const [first, second] = await Promise.all([invoke(), invoke()])
    const third = await invoke()
    const [snapshot] = snapshotsIn(first)
    expect(snapshotsIn(second)).toEqual([snapshot])
    expect(snapshotsIn(third)).toEqual([snapshot])
    expect(await collect(flows.sync({ session, threadId }))).toHaveLength(1)
  })
})

describe('ownership', () => {
  test.each([
    ['another thread', { threadId: 'thread-2' }],
    ['another user', { session: { userId: 'eve', roles: ['customer'] } }],
    ['no user', { session: {} }],
  ])('%s cannot see or change an instance', async (_, caller) => {
    const { flows, open, errors } = createShopServer()
    const { instanceId } = await open('menu.browse')
    const asked = { instanceId, session, threadId, eventId: 'event-1', ...caller }
    const refusals = [
      ...(await collect(flows.send({ ...asked, event: { type: 'SELECT', drinkId: 'latte' } }))),
      ...(await collect(flows.dismiss(asked))),
    ]
    expect(errorsIn(refusals).map(({ code }) => code)).toEqual([
      'INSTANCE_NOT_FOUND',
      'INSTANCE_NOT_FOUND',
    ])
    const unknown = errorsIn(
      await collect(flows.dismiss({ ...asked, instanceId: 'never-existed' })),
    )[0]
    expect(errorsIn(refusals)[1]).toEqual({ ...unknown, instanceId })
    await expect(flows.get(asked)).rejects.toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
    expect(await collect(flows.sync(asked))).toEqual([])
    expect(await flows.get({ instanceId, session, threadId })).toMatchObject({ revision: 1 })
    expect(errors).toEqual([])
  })

  test('an instance of an anonymous session belongs to its thread', async () => {
    const { flows } = createShopServer()
    const [snapshot] = snapshotsIn(
      await collect(flows.invoke({ intentId: 'menu.browse', session: {}, threadId })),
    )
    const instanceId = snapshot!.instanceId
    await expect(flows.get({ instanceId, session: {}, threadId })).resolves.toEqual(snapshot)
    await expect(flows.get({ instanceId, session, threadId })).resolves.toEqual(snapshot)
    await expect(
      flows.get({ instanceId, session: {}, threadId: 'thread-2' }),
    ).rejects.toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
  })

  test('another user in the same thread does not replace or repeat an instance', async () => {
    const { flows, open } = createShopServer()
    const { instanceId } = await open('order.place')
    const eve = { userId: 'eve', roles: ['customer'] }
    const outputs = await collect(
      flows.invoke({ intentId: 'order.place', session: eve, threadId, eventId: 'open-2' }),
    )
    expect(snapshotsIn(outputs)).toHaveLength(1)
    expect(await flows.get({ instanceId, session })).toMatchObject({ status: 'active' })
  })
})

describe('send', () => {
  test('yields the state before the handler, then the state after it', async () => {
    const { open, flows, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise

    const event = { type: 'CONFIRM' }
    const sent = flows.send({ instanceId, event, eventId: 'event-1', session, threadId })
    const outputs = sent[Symbol.asyncIterator]()
    const first = await outputs.next()
    expect(first.value).toMatchObject({
      type: 'flow',
      snapshot: { state: 'processing', revision: 2, tags: ['busy'], ackEventIds: ['event-1'] },
    })
    expect((await outputs.next()).value).toEqual({ type: 'step', name: 'handle', phase: 'start' })
    answer.resolve({ event: { type: 'SUCCESS', orderId: 'order-7' } })
    expect((await outputs.next()).value).toEqual({ type: 'step', name: 'handle', phase: 'end' })
    expect((await outputs.next()).value).toMatchObject({
      type: 'flow',
      snapshot: {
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
        ackEventIds: ['event-1'],
      },
    })
    expect((await outputs.next()).done).toBe(true)
    expect(shop.placed).toMatchObject([{ paymentId: 'visa', eventId: 'event-1' }])
  })

  test('payloads reach the machine, stripped of fields nobody declared', async () => {
    const { open, send } = createShopServer()
    const { instanceId } = await open('order.place')
    const [snapshot] = snapshotsIn(
      await send(instanceId, { type: 'SELECT_PAYMENT', id: 'cash', orderId: 'forged' }),
    )
    expect(snapshot?.context).toMatchObject({ paymentId: 'cash', orderId: null })
  })

  test('an alias runs the handler it names', async () => {
    const { open, send, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    shop.confirm = () => ({ event: { type: 'FAILURE', message: 'declined' } })
    const failed = lastSnapshot(await send(instanceId, 'CONFIRM'), 'order.place')
    expect(failed).toMatchObject({ state: 'failed', context: { errorMessage: 'declined' } })
    shop.confirm = undefined
    const confirmed = lastSnapshot(await send(instanceId, 'RETRY'), 'order.place')
    expect(confirmed).toMatchObject({ state: 'confirmed', output: { orderId: 'order-2' } })
  })

  test('a handler can change props alone', async () => {
    const { open, send } = createShopServer()
    const { instanceId } = await open('order.track', { orderId: 'order-1' })
    const snapshot = lastSnapshot(await send(instanceId, 'REFRESH'), 'order.track')
    expect(snapshot).toMatchObject({ props: { orderId: 'order-1', status: 'ready' }, revision: 3 })
  })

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
  ])('refuses the internal event %s from a client', async (type) => {
    const { open, send, flows, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    await send(instanceId, 'ADD_ITEM')
    const before = await flows.get({ instanceId, session })
    const outputs = await send(instanceId, { type, orderId: 'forged', output: { drinkId: 'x' } })
    expect(outputs).toEqual([
      { type: 'error', error: expect.objectContaining({ code: 'INVALID_EVENT', instanceId }) },
    ])
    expect(await flows.get({ instanceId, session })).toEqual(before)
    expect(shop.placed).toEqual([])
  })

  test('a forged SUCCESS is refused while the payment runs', async () => {
    const { open, send, flows, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise
    const confirming = send(instanceId, 'CONFIRM')
    const forging = send(instanceId, { type: 'SUCCESS', orderId: 'forged' })
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    answer.resolve({ event: { type: 'FAILURE', message: 'declined' } })
    await confirming
    expect(errorsIn(await forging)[0]?.code).toBe('INVALID_EVENT')
    expect(await flows.get({ instanceId, session })).toMatchObject({ state: 'failed' })
  })

  test('names what is wrong with a payload', async () => {
    const { open, send } = createShopServer()
    const { instanceId } = await open('order.place')
    const [error] = errorsIn(await send(instanceId, { type: 'SELECT_PAYMENT', id: 4 }, 'event-9'))
    expect(error).toMatchObject({
      code: 'INVALID_PAYLOAD',
      eventId: 'event-9',
      details: { issues: [{ path: 'id' }] },
    })
    expect(z.parse(flowErrorPayloadSchema, error)).toEqual(error)
  })

  test('an event the state does not take returns the current snapshot and INVALID_TRANSITION', async () => {
    const { open, send } = createShopServer({ debug: true })
    const { instanceId } = await open('order.place')
    const outputs = await send(instanceId, 'RETRY')
    expect(outputs.map(({ type }) => type)).toEqual(['flow', 'error'])
    expect(snapshotsIn(outputs)[0]).toMatchObject({ state: 'review', revision: 1 })
    expect(errorsIn(outputs)[0]).toMatchObject({
      code: 'INVALID_TRANSITION',
      details: { state: 'review', allowed: expect.arrayContaining(['CONFIRM']) },
    })
  })

  test('checks permissions again on every event', async () => {
    const { open, flows } = createShopServer()
    const { instanceId } = await open('order.place')
    const demoted = { userId: 'ada', roles: [] }
    const event = { type: 'CONFIRM' }
    const outputs = await collect(
      flows.send({ instanceId, event, eventId: 'event-1', session: demoted, threadId }),
    )
    expect(errorsIn(outputs)[0]?.code).toBe('PERMISSION_DENIED')
    expect(snapshotsIn(outputs)).toEqual([])
    await expect(flows.get({ instanceId, session: demoted })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(await collect(flows.sync({ session: demoted, threadId }))).toEqual([])
    expect(await flows.get({ instanceId, session })).toMatchObject({ state: 'review' })
  })

  test('a repeated eventId returns the current snapshot and does nothing else', async () => {
    const { open, send, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const [first, repeated] = await Promise.all([
      send(instanceId, 'CONFIRM', 'click-1'),
      send(instanceId, 'CONFIRM', 'click-1'),
    ])
    expect(repeated).toEqual([first.at(-1)])
    expect(await send(instanceId, 'CONFIRM', 'click-1')).toEqual([first.at(-1)])
    expect(shop.placed).toHaveLength(1)
  })

  test('remembers a bounded number of events', async () => {
    const { open, send } = createShopServer()
    const { instanceId } = await open('order.place')
    for (let count = 0; count < 60; count += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await send(instanceId, { type: 'SELECT_PAYMENT', id: String(count) }, `click-${count}`)
    }
    const [snapshot] = snapshotsIn(await send(instanceId, 'CANCEL', 'last'))
    expect(snapshot?.ackEventIds).toHaveLength(50)
    expect(snapshot?.ackEventIds?.at(-1)).toBe('last')
  })

  test('events sent at once are applied one after the other', async () => {
    const { open, send, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise
    const finished: string[] = []
    const confirming = send(instanceId, 'CONFIRM').then(() => finished.push('CONFIRM'))
    const retrying = send(instanceId, 'RETRY').then((outputs) => {
      finished.push('RETRY')
      return outputs
    })
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    expect(finished).toEqual([])
    shop.confirm = undefined
    answer.resolve({ event: { type: 'FAILURE', message: 'declined' } })
    await confirming
    // RETRY is only possible because CONFIRM had failed by the time it was applied
    expect(lastSnapshot(await retrying, 'order.place')).toMatchObject({
      state: 'confirmed',
      revision: 5,
    })
    expect(finished).toEqual(['CONFIRM', 'RETRY'])
  })

  test('retries once when another process saved first', async () => {
    const { open, send, shop } = createShopServer({ store: contestedStore(1) })
    const { instanceId } = await open('order.place')
    const outputs = await send(instanceId, 'CONFIRM')
    expect(errorsIn(outputs)).toEqual([])
    expect(lastSnapshot(outputs, 'order.place')).toMatchObject({ state: 'confirmed', revision: 4 })
    expect(shop.placed).toHaveLength(1)
  })

  test('a lost race after the handler saves its result without running it again', async () => {
    const store = contestedStore(1, (revision) => revision === 2)
    const { open, send, shop } = createShopServer({ store })
    const { instanceId } = await open('order.place')
    const outputs = await send(instanceId, 'CONFIRM')
    expect(errorsIn(outputs)).toEqual([])
    expect(lastSnapshot(outputs, 'order.place')).toMatchObject({ state: 'confirmed', revision: 4 })
    expect(shop.placed).toHaveLength(1)
  })

  test('two lost races are a STATE_CONFLICT', async () => {
    const { open, send, shop, flows } = createShopServer({ store: contestedStore(2) })
    const { instanceId } = await open('order.place')
    const outputs = await send(instanceId, 'CONFIRM', 'click-1')
    expect(outputs).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({ code: 'STATE_CONFLICT', instanceId, eventId: 'click-1' }),
      },
    ])
    expect(shop.placed).toEqual([])
    expect(await flows.get({ instanceId, session })).toMatchObject({ state: 'review' })
  })

  test('an event for one revision is refused when a handler changed the instance before its turn', async () => {
    const { open, send, shop, flows } = createShopServer()
    const { instanceId, revision } = await open('order.place')
    const payment = deferred()
    shop.confirm = () => payment.promise
    const confirming = send(instanceId, 'CONFIRM')
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    const retry = { type: 'RETRY' }
    const input = { instanceId, event: retry, session, threadId, expectedRevision: revision }
    const retrying = collect(flows.send({ ...input, eventId: 'click-2' }))
    payment.resolve({ event: { type: 'FAILURE', message: 'declined' } })
    await confirming

    const outputs = await retrying
    expect(errorsIn(outputs)).toMatchObject([
      { code: 'STATE_CONFLICT', instanceId, eventId: 'click-2' },
    ])
    // The caller learns what it had not seen
    expect(snapshotsIn(outputs)).toMatchObject([{ state: 'failed', revision: 3 }])
    expect(shop.placed).toHaveLength(1)

    shop.confirm = undefined
    const seen = { ...input, eventId: 'click-3', expectedRevision: 3 }
    expect(lastSnapshot(await collect(flows.send(seen)), 'order.place').state).toBe('confirmed')
    // A repeat was applied at that revision, so it is no conflict
    expect(errorsIn(await collect(flows.send(seen)))).toEqual([])
    expect(shop.placed).toHaveLength(2)
  })

  test('an event for one revision is not retried on what another process saved', async () => {
    const { open, flows, shop } = createShopServer({ store: contestedStore(1) })
    const { instanceId, revision } = await open('order.place')
    const outputs = await collect(
      flows.send({
        instanceId,
        event: { type: 'CONFIRM' },
        eventId: 'click-1',
        session,
        threadId,
        expectedRevision: revision,
      }),
    )
    expect(errorsIn(outputs).map(({ code }) => code)).toEqual(['STATE_CONFLICT'])
    expect(shop.placed).toEqual([])
  })

  test('an instance closed while its handler runs stays closed', async () => {
    const store = createMemoryStore({ now: () => Date.parse('2026-01-01T09:00:00Z') })
    const { open, send, shop, errors } = createShopServer({ store })
    const { instanceId } = await open('order.place')
    shop.confirm = async () => {
      const stored = await store.get(instanceId)
      const { revision } = stored!
      await store.update({ ...stored!, status: 'dismissed', revision: revision + 1 }, revision)
      return { event: { type: 'SUCCESS', orderId: 'order-1' } }
    }
    const outputs = await send(instanceId, 'CONFIRM')
    expect(snapshotsIn(outputs).at(-1)).toMatchObject({ status: 'dismissed' })
    expect(errorsIn(outputs)).toEqual([])
    expect(errors).toEqual([])
  })

  test('a failing store is an INTERNAL_ERROR output, not an exception', async () => {
    const store = createMemoryStore()
    const failing = { ...store, get: () => Promise.reject(new Error('store is down')) }
    const { send, errors } = createShopServer({ store: failing })
    const outputs = await send('any', 'CONFIRM')
    expect(errorsIn(outputs).map(({ code }) => code)).toEqual(['INTERNAL_ERROR'])
    expect(errors[0]?.error.cause).toMatchObject({ message: 'store is down' })
  })

  test('a mutation is finished and saved when the reader stops', async () => {
    const { open, flows, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const controller = new AbortController()
    shop.confirm = async () => {
      controller.abort()
      return { event: { type: 'SUCCESS', orderId: 'order-1' } }
    }
    const event = { type: 'CONFIRM' }
    const input = { instanceId, event, eventId: 'click-1', session, threadId }
    for await (const output of flows.send({ ...input, signal: controller.signal })) {
      expect(output.type).toBe('flow')
      break
    }
    await vi.waitFor(async () =>
      expect(await flows.get({ instanceId, session })).toMatchObject({ state: 'confirmed' }),
    )
  })

  test('an aborted signal stops what has not started', async () => {
    const { open, flows } = createShopServer()
    const { instanceId } = await open('order.place')
    const signal = AbortSignal.abort()
    const event = { type: 'CONFIRM' }
    const input = { instanceId, event, eventId: 'click-1', session, threadId, signal }
    expect(await collect(flows.send(input))).toEqual([])
    expect(await collect(flows.invoke({ ...input, intentId: 'menu.browse' }))).toEqual([])
    expect(await collect(flows.sync(input))).toHaveLength(1)
    expect(await flows.get({ instanceId, session })).toMatchObject({ state: 'review' })
  })
})

const fail = (error: unknown) => () => {
  throw error
}

describe('a handler that fails puts the instance back', () => {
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
      { code: 'MUTATION_FAILED', message: 'Place Order did not work. Please try again.' },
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
    const { open, send, flows, shop, errors } = createShopServer()
    const opened = await open('order.place')
    const { instanceId } = opened
    shop.confirm = confirm
    const outputs = await send(instanceId, 'CONFIRM', 'click-1')

    expect(outputs.map((output) => output.type)).toEqual(['flow', 'step', 'step', 'flow', 'error'])
    expect(snapshotsIn(outputs).map(({ state, revision }) => [state, revision])).toEqual([
      ['processing', 2],
      ['review', 3],
    ])
    const [error] = errorsIn(outputs)
    expect(error).toMatchObject({ ...expected, instanceId, eventId: 'click-1' })
    expect(JSON.stringify(error)).not.toContain('10.0.0.1')
    expect(await flows.get({ instanceId, session })).toMatchObject({
      state: 'review',
      status: 'active',
      props: opened.props,
      context: opened.context,
      events: opened.events,
    })
    expect(errors.map((entry) => (entry.error.cause as Error).message)).toEqual(
      reported.map((text) => expect.stringContaining(text)),
    )
    const faulty = { operation: 'send', instanceId, eventId: 'click-1' }
    expect(errors.map((entry) => entry.info)).toEqual(
      reported.map(() => expect.objectContaining(faulty)),
    )

    shop.confirm = undefined
    expect(lastSnapshot(await send(instanceId, 'CONFIRM', 'click-2'), 'order.place').state).toBe(
      'confirmed',
    )
  })

  test('the thrown error is kept as the cause', async () => {
    const { open, send, shop, errors } = createShopServer()
    const { instanceId } = await open('order.place')
    shop.confirm = fail(cause)
    await send(instanceId, 'CONFIRM')
    expect(errors[0]?.error).toBeInstanceOf(FlowError)
    expect(errors[0]?.error.cause).toBe(cause)
  })

  test('a repeat of the failed event does not run the handler again', async () => {
    const { open, send, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    shop.confirm = fail(cause)
    await send(instanceId, 'CONFIRM', 'click-1')
    const repeated = await send(instanceId, 'CONFIRM', 'click-1')
    expect(snapshotsIn(repeated)[0]?.state).toBe('review')
    expect(errorsIn(repeated)).toMatchObject([{ code: 'MUTATION_FAILED', eventId: 'click-1' }])
    expect(shop.placed).toHaveLength(1)
  })

  test('a logger that throws changes nothing', async () => {
    const { open, send, shop } = createShopServer({ onError: fail(new Error('logger')) })
    const { instanceId } = await open('order.place')
    shop.confirm = fail(cause)
    expect(errorsIn(await send(instanceId, 'CONFIRM'))).toHaveLength(1)
  })

  test('handlers cannot change the stored props by accident', async () => {
    const { open, send, flows, shop } = createShopServer()
    const { instanceId, props } = await open('order.place')
    shop.confirm = () => undefined
    const outputs = await send(instanceId, 'CONFIRM')
    for (const snapshot of snapshotsIn(outputs)) snapshot.props.quantity = 99
    expect((await flows.get({ instanceId, session })).props).toEqual(props)
  })
})

const dismiss = (server: ReturnType<typeof createShopServer>, instanceId: string, more = {}) =>
  collect(server.flows.dismiss({ instanceId, eventId: 'close-1', session, threadId, ...more }))

describe('dismiss', () => {
  test('ends the instance, once', async () => {
    const server = createShopServer()
    const { instanceId } = await server.open('order.place')
    const outputs = await dismiss(server, instanceId)
    expect(snapshotsIn(outputs)).toMatchObject([
      {
        status: 'dismissed',
        dismissReason: 'cancelled',
        events: [],
        revision: 2,
        state: 'review',
        ackEventIds: ['close-1'],
      },
    ])
    expect(await dismiss(server, instanceId)).toEqual(outputs)
    expect(await dismiss(server, instanceId, { eventId: 'close-2' })).toEqual(outputs)
    expect(await collect(server.flows.sync({ session, threadId }))).toEqual([])
    const late = await server.send(instanceId, 'CONFIRM')
    expect(snapshotsIn(late)[0]).toMatchObject({ status: 'dismissed' })
    expect(errorsIn(late)[0]).toMatchObject({ code: 'INVALID_TRANSITION' })
  })

  test.each([
    ['user_cancelled', 'cancelled'],
    ['navigation', 'cancelled'],
    ['timeout', 'expired'],
  ] as const)('the reason %s is reported as %s', async (reason, dismissReason) => {
    const server = createShopServer()
    const { instanceId } = await server.open('menu.browse')
    const [snapshot] = snapshotsIn(await dismiss(server, instanceId, { reason }))
    expect(snapshot).toMatchObject({ dismissReason })
  })

  test('a finished instance stays until it is dismissed, as completed', async () => {
    const server = createShopServer()
    const { instanceId } = await server.open('order.place')
    await server.send(instanceId, 'CONFIRM')
    const synced = await collect(server.flows.sync({ session, threadId }))
    expect(snapshotsIn(synced)).toMatchObject([{ status: 'done', state: 'confirmed' }])
    const [snapshot] = snapshotsIn(await dismiss(server, instanceId))
    expect(snapshot).toMatchObject({ dismissReason: 'completed', output: { orderId: 'order-1' } })
  })

  test('a Flow that is not dismissable is refused until it is done', async () => {
    const server = createShopServer()
    const { instanceId } = await server.open('order.rush')
    expect(errorsIn(await dismiss(server, instanceId))[0]?.code).toBe('INVALID_EVENT')
    await server.send(instanceId, 'DONE')
    expect(snapshotsIn(await dismiss(server, instanceId))[0]?.status).toBe('dismissed')
  })
})

describe('sync, display modes and expiry', () => {
  test('sync returns live instances, oldest first', async () => {
    const { open, clock, flows } = createShopServer()
    await open('order.track', { orderId: 'a' })
    clock.time += 1000
    await open('menu.browse')
    clock.time += 1000
    await open('order.track', { orderId: 'b' })
    const outputs = await collect(flows.sync({ session, threadId }))
    expect(snapshotsIn(outputs).map(({ instanceId }) => instanceId)).toEqual([
      'id-1',
      'id-2',
      'id-3',
    ])
    expect(await collect(flows.sync({ session, threadId: 'thread-2' }))).toEqual([])
  })

  test('sync waits for a handler that is at work, and returns what it changed', async () => {
    const { flows, open, send, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const track = await open('order.track', { orderId: 'order-0' })
    const payment = deferred()
    shop.confirm = () => payment.promise
    const confirming = send(instanceId, 'CONFIRM')
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))

    const outputs = flows.sync({ session, threadId })[Symbol.asyncIterator]()
    expect((await outputs.next()).value).toMatchObject({ snapshot: { state: 'processing' } })
    expect((await outputs.next()).value).toEqual({ type: 'flow', snapshot: track })
    payment.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    const [, , , confirmed] = await confirming
    expect(confirmed).toMatchObject({ snapshot: { state: 'confirmed' } })
    expect(await outputs.next()).toEqual({ done: false, value: confirmed })
    expect((await outputs.next()).done).toBe(true)
  })

  test('sync of some instances returns them with their children, and waits for no others', async () => {
    const { flows, open, send, shop } = createShopServer()
    const track = await open('order.track', { orderId: 'order-0' })
    const refreshing = deferred()
    shop.refresh = () => refreshing.promise
    const refreshed = send(track.instanceId, 'REFRESH')
    const order = await open('order.place')
    const menu = lastSnapshot(await send(order.instanceId, 'ADD_ITEM'), 'menu.browse')
    const sync = async (instanceIds: string[]) =>
      snapshotsIn(await collect(flows.sync({ session, threadId, instanceIds }))).map(
        ({ instanceId }) => instanceId,
      )

    expect(await sync([order.instanceId])).toEqual([order.instanceId, menu.instanceId])
    expect(await sync([menu.instanceId])).toEqual([menu.instanceId])
    expect(await sync([])).toEqual([])
    expect(await sync(['never-was'])).toEqual([])
    const other = { session, threadId: 'thread-2', instanceIds: [order.instanceId] }
    expect(await collect(flows.sync(other))).toEqual([])

    refreshing.resolve({ props: { status: 'ready' } })
    await refreshed
  })

  test('sync tells what opened and what closed while it waited', async () => {
    const { flows, open, send, shop } = createShopServer()
    const order = await open('order.place')
    const menu = lastSnapshot(await send(order.instanceId, 'ADD_ITEM'), 'menu.browse')
    const adding = deferred()
    shop.addDrink = async () => {
      await adding.promise
      throw new Error('sold out')
    }
    const selecting = send(menu.instanceId, { type: 'SELECT', drinkId: 'espresso' })
    await vi.waitFor(() => expect(shop.added).toHaveLength(1))
    const opening = flows.sync({ session, threadId })[Symbol.asyncIterator]()
    expect((await opening.next()).value).toMatchObject({ snapshot: { state: 'review' } })
    adding.resolve(undefined)
    // The parent is back in the state that waits for a menu, so a new one is open
    const reopened = lastSnapshot(await selecting, 'menu.browse')
    expect(reopened.instanceId).not.toBe(menu.instanceId)
    expect((await opening.next()).value).toMatchObject({ snapshot: { state: 'adding' } })
    expect((await opening.next()).value).toEqual({ type: 'flow', snapshot: reopened })
    expect((await opening.next()).done).toBe(true)

    const track = await open('order.track', { orderId: 'order-0' })
    const refreshing = deferred()
    shop.refresh = () => refreshing.promise
    const { instanceId } = track
    const refreshed = send(instanceId, 'REFRESH')
    const closed = collect(flows.dismiss({ instanceId, session, threadId, eventId: 'close-1' }))
    // Until the dismissal waits for the handler
    await new Promise((resolve) => setTimeout(resolve))
    const synced = collect(flows.sync({ session, threadId }))
    await new Promise((resolve) => setTimeout(resolve))
    refreshing.resolve({ props: { status: 'ready' } })
    await Promise.all([refreshed, closed])
    const seen = snapshotsIn(await synced).filter((snapshot) => snapshot.instanceId === instanceId)
    expect(seen.map(({ status }) => status)).toEqual(['active', 'dismissed'])
  })

  test('one instance the current definition cannot read does not hide the others', async () => {
    const { open, store, flows, errors } = createShopServer()
    const { instanceId } = await open('menu.browse')
    await open('order.track', { orderId: 'a' })
    const stored = await store.get(instanceId)
    await store.update({ ...stored!, machine: { status: 'active', value: 'gone', context: {} } }, 1)
    const outputs = await collect(flows.sync({ session, threadId }))
    expect(snapshotsIn(outputs).map(({ intentId }) => intentId)).toEqual(['order.track'])
    expect(errors[0]).toMatchObject({ error: { code: 'STATE_CONFLICT' }, info: { instanceId } })
  })

  test('an overlay replaces the one before it, inline Flows stack', async () => {
    const { flows, open } = createShopServer()
    const invoke = (intentId: string, displayMode?: 'modal' | 'sheet') =>
      collect(flows.invoke({ intentId, displayMode, session, threadId }))
    await open('menu.browse')
    await open('menu.browse')
    await open('order.place')
    const outputs = await invoke('order.place')
    expect(
      snapshotsIn(outputs).map(({ instanceId, status, dismissReason }) => [
        instanceId,
        status,
        dismissReason,
      ]),
    ).toEqual([
      ['id-3', 'dismissed', 'replaced'],
      ['id-4', 'active', undefined],
    ])
    await invoke('menu.browse', 'modal')
    await invoke('menu.browse', 'sheet')
    const live = snapshotsIn(await collect(flows.sync({ session, threadId })))
    expect(live.map(({ displayMode }) => displayMode)).toEqual([
      'inline',
      'inline',
      'fullscreen',
      'modal',
      'sheet',
    ])
  })

  test('overlays started at once leave one', async () => {
    const { flows, open } = createShopServer()
    await Promise.all([open('order.place'), open('order.place'), open('order.place')])
    expect(await collect(flows.sync({ session, threadId }))).toHaveLength(1)
  })

  test('an overlay that cannot open leaves the one before it', async () => {
    const { flows, open, shop } = createShopServer()
    await open('order.place')
    shop.drinks = []
    await collect(flows.invoke({ intentId: 'order.place', session, threadId }))
    const live = snapshotsIn(await collect(flows.sync({ session, threadId })))
    expect(live).toMatchObject([{ instanceId: 'id-1' }])
  })

  test('an instance expires 30 minutes after its last change', async () => {
    const { open, send, clock, flows } = createShopServer()
    const { instanceId } = await open('order.place')
    clock.time += 29 * 60_000
    await send(instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })
    clock.time += 29 * 60_000
    await expect(flows.get({ instanceId, session })).resolves.toMatchObject({ revision: 2 })
    clock.time += 60_000
    // The memory store keeps nothing about an expired instance
    await expect(flows.get({ instanceId, session })).rejects.toMatchObject({
      code: 'INSTANCE_NOT_FOUND',
    })
  })

  test('a store that still has an expired instance gives INSTANCE_EXPIRED, to its owner only', async () => {
    const store = createMemoryStore({ now: () => 0 })
    const { open, send, clock, flows } = createShopServer({ store, instanceTtlMs: 1000 })
    const { instanceId } = await open('order.place')
    clock.time += 1000
    await expect(flows.get({ instanceId, session })).rejects.toMatchObject({
      code: 'INSTANCE_EXPIRED',
    })
    expect(errorsIn(await send(instanceId, 'CONFIRM'))[0]?.code).toBe('INSTANCE_EXPIRED')
    await expect(flows.get({ instanceId, session: {} })).rejects.toMatchObject({
      code: 'INSTANCE_NOT_FOUND',
    })
    expect(await collect(flows.sync({ session, threadId }))).toEqual([])
  })
})

describe('options', () => {
  test.each([
    ['instanceTtlMs', [0, -1, Infinity, Number.NaN, Number.MAX_SAFE_INTEGER]],
    ['maximumPromptLength', [0, 1.5, Number.NaN]],
    ['minimumConfidence', [-0.1, 50, Number.NaN]],
    ['ambiguityMargin', [-0.1, 10, Number.NaN]],
  ])('%s refuses what no Flow server could work with: %j', (name, values) => {
    for (const value of values) {
      expect(() => createShopServer({ [name]: value })).toThrow(RangeError)
      expect(() => createShopServer({ [name]: value })).toThrow(name)
    }
  })

  test('take the ends of their ranges', () => {
    expect(() =>
      createShopServer({
        instanceTtlMs: 365 * 24 * 60 * 60 * 1000,
        maximumPromptLength: Infinity,
        minimumConfidence: 0,
        ambiguityMargin: 1,
      }),
    ).not.toThrow()
  })
})
