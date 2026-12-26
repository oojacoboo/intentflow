import { FlowError } from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import {
  createFlowServer,
  createMemoryStore,
  createRegistry,
  type FlowOutput,
  type InstanceStore,
} from './index.ts'
import {
  collect,
  counterRegistration,
  createShopServer,
  customer,
  deferred,
  errorsIn,
  lastSnapshot,
  shopRegistrations,
  snapshotsIn,
  thread,
} from './testing/fixtures.ts'

const session = customer
const threadId = thread
const minutes = 60_000
const caller = { session, threadId }

type ShopServer = ReturnType<typeof createShopServer>

const dismiss = ({ flows }: Pick<ShopServer, 'flows'>, instanceId: string, more = {}) =>
  collect(flows.dismiss({ instanceId, eventId: 'close-1', ...caller, ...more }))

const statuses = (outputs: FlowOutput[]) =>
  snapshotsIn(outputs).map(({ intentId, state, status }) => [intentId, state, status])

/** An order, stored before its state was renamed or its Flow was removed */
async function outdated(change: 'renamed state' | 'removed Flow') {
  const server = createShopServer()
  const { instanceId } = await server.open('order.place')
  const { store, clock } = server
  if (change === 'renamed state') {
    const stored = (await store.get(instanceId))!
    const machine = { ...(stored.machine as object), value: 'reviewing' }
    await store.update({ ...stored, machine }, stored.revision)
    return { ...server, instanceId }
  }
  const flows = createFlowServer({
    registry: createRegistry({
      name: 'coffee-shop',
      version: '2.0.0',
      // Rush Order needs the one that is gone
      flows: shopRegistrations(server.shop).slice(1, 3),
    }),
    store,
    now: () => clock.time,
  })
  return { ...server, flows, instanceId }
}

describe('an instance the current definitions cannot read', () => {
  test.each(['renamed state', 'removed Flow'] as const)(
    'does not stop prompts, new Flows or its own end (%s)',
    async (change) => {
      const server = await outdated(change)
      const { flows, instanceId, store } = server
      const answered = await collect(flows.prompt({ text: 'show me the menu', ...caller }))
      expect(errorsIn(answered)).toEqual([])
      expect(lastSnapshot(answered, 'menu.browse').status).toBe('active')

      const opened = await collect(
        flows.invoke({ intentId: 'menu.browse', displayMode: 'fullscreen', ...caller }),
      )
      expect(errorsIn(opened)).toEqual([])
      expect(statuses(opened).map(([intentId, , status]) => [intentId, status])).toEqual([
        ['order.place', 'dismissed'],
        ['menu.browse', 'active'],
      ])
      expect(await store.get(instanceId)).toMatchObject({
        status: 'dismissed',
        dismissReason: 'replaced',
      })
    },
  )

  test.each(['renamed state', 'removed Flow'] as const)(
    'can be dismissed, also when the Flow was not dismissable (%s)',
    async (change) => {
      const server = await outdated(change)
      const { store, instanceId } = server
      const stored = (await store.get(instanceId))!
      await store.update({ ...stored, dismissable: false }, stored.revision)
      const outputs = await dismiss(server, instanceId)
      expect(errorsIn(outputs)).toEqual([])
      expect(snapshotsIn(outputs)).toMatchObject([
        { instanceId, status: 'dismissed', dismissReason: 'cancelled', props: {}, context: {} },
      ])
      expect(await dismiss(server, instanceId)).toEqual(outputs)
    },
  )

  test('is reported when it is in the way', async () => {
    const { flows, errors, instanceId } = await outdated('renamed state')
    await collect(flows.prompt({ text: 'hello', ...caller }))
    expect(errors).toMatchObject([
      { error: { code: 'STATE_CONFLICT' }, info: { operation: 'prompt', instanceId } },
    ])
  })

  test('as a child, is closed so that its parent can go on', async () => {
    const server = createShopServer()
    const { open, send, store, flows } = server
    const parent = await open('order.place')
    const child = lastSnapshot(await send(parent.instanceId, 'ADD_ITEM'), 'menu.browse')
    const stored = (await store.get(child.instanceId))!
    const machine = { ...(stored.machine as object), value: 'gone' }
    await store.update({ ...stored, machine }, stored.revision)
    const outputs = await collect(flows.sync(caller))
    expect(lastSnapshot(outputs, 'order.place').state).toBe('review')
    expect(await store.get(child.instanceId)).toMatchObject({ status: 'dismissed' })
  })
})

/** An order that waits for a drink from the menu */
async function waiting() {
  const server = createShopServer()
  const parent = await server.open('order.place')
  const outputs = await server.send(parent.instanceId, 'ADD_ITEM')
  const childId = lastSnapshot(outputs, 'menu.browse').instanceId
  return { ...server, parentId: parent.instanceId, childId }
}

describe('a parent whose child is gone', () => {
  test('sync sends it on', async () => {
    const { flows, store, clock, childId } = await waiting()
    await store.delete(childId)
    clock.time += 5 * minutes
    expect(statuses(await collect(flows.sync(caller)))).toEqual([
      ['order.place', 'review', 'active'],
      ['order.place', 'review', 'active'],
    ])
    expect(await collect(flows.sync(caller))).toHaveLength(1)
  })

  test('so do an event and a prompt', async () => {
    const { flows, store, clock, childId, parentId, send } = await waiting()
    // As when the process stopped between closing the child and telling the parent
    const stored = (await store.get(childId))!
    await store.update(
      { ...stored, status: 'dismissed', revision: stored.revision + 1 },
      stored.revision,
    )
    clock.time += 5 * minutes
    const outputs = await send(parentId, 'CONFIRM')
    expect(errorsIn(outputs)).toEqual([])
    expect(lastSnapshot(outputs, 'order.place').state).toBe('confirmed')

    const other = await waiting()
    await other.store.delete(other.childId)
    other.clock.time += 5 * minutes
    const answered = await collect(other.flows.prompt({ text: 'confirm', ...caller }))
    expect(lastSnapshot(answered, 'order.place').state).toBe('confirmed')
    expect(await flows.get({ instanceId: parentId, session })).toMatchObject({ status: 'done' })
  })

  test('is left alone while another process may still be starting the child', async () => {
    const { flows, store, clock, childId } = await waiting()
    await store.delete(childId)
    clock.time += 1000
    expect(statuses(await collect(flows.sync(caller)))).toEqual([
      ['order.place', 'adding', 'active'],
    ])
  })
})

describe('two processes with one store', () => {
  test('start the handler of an event that reaches both only once', async () => {
    const first = createShopServer()
    const second = createShopServer({ store: first.store })
    const { instanceId } = await first.open('order.place')
    const answers = await Promise.all([
      first.send(instanceId, 'CONFIRM', 'click-1'),
      second.send(instanceId, 'CONFIRM', 'click-1'),
    ])
    expect([...first.shop.placed, ...second.shop.placed]).toHaveLength(1)
    expect(answers.flatMap(errorsIn)).toEqual([])
    const [order] = snapshotsIn(await collect(second.flows.sync(caller)))
    expect(order).toMatchObject({ state: 'confirmed', status: 'done' })
  })

  test('leave an instance waiting whose handler was lost with its process, and can close it', async () => {
    const stopped = createShopServer()
    const { instanceId } = await stopped.open('order.place')
    stopped.shop.confirm = () => deferred().promise
    void stopped.send(instanceId, 'CONFIRM', 'click-1')
    await vi.waitFor(() => expect(stopped.shop.placed).toHaveLength(1))

    const next = createShopServer({ store: stopped.store })
    const repeated = await next.send(instanceId, 'CONFIRM', 'click-1')
    expect(statuses(repeated)).toEqual([['order.place', 'processing', 'active']])
    expect(errorsIn(repeated)).toEqual([])
    expect(next.shop.placed).toEqual([])
    expect(statuses(await collect(next.flows.sync(caller)))).toEqual([
      ['order.place', 'processing', 'active'],
    ])
    expect(statuses(await dismiss(next, instanceId))).toEqual([
      ['order.place', 'processing', 'dismissed'],
    ])
  })
})

test('an overlay that opens lets the mutation in the one before it finish first', async () => {
  const { open, send, shop, flows } = createShopServer()
  const { instanceId } = await open('order.place')
  const answer = deferred()
  shop.confirm = () => answer.promise
  const confirming = send(instanceId, 'CONFIRM')
  await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
  const opening = collect(
    flows.invoke({ intentId: 'menu.browse', displayMode: 'fullscreen', ...caller }),
  )
  await new Promise((resolve) => {
    setTimeout(resolve, 20)
  })
  answer.resolve({ event: { type: 'SUCCESS', orderId: 'order-7' } })
  expect(statuses(await confirming)).toEqual([
    ['order.place', 'processing', 'active'],
    ['order.place', 'confirmed', 'done'],
  ])
  expect(statuses(await opening)).toEqual([
    ['order.place', 'confirmed', 'dismissed'],
    ['menu.browse', 'browsing', 'active'],
  ])
})

test('children that replace each other do not wait for each other for ever', async () => {
  const { flows, send } = createShopServer()
  const open = async (displayMode: 'inline' | 'sheet') => {
    const outputs = await collect(flows.invoke({ intentId: 'order.place', displayMode, ...caller }))
    return lastSnapshot(outputs, 'order.place').instanceId
  }
  const parents = [await open('inline'), await open('inline')]
  await Promise.all(parents.map((parentId) => send(parentId, 'ADD_ITEM')))
  const live = snapshotsIn(await collect(flows.sync(caller)))
  expect(live.filter(({ intentId }) => intentId === 'menu.browse')).toHaveLength(1)
  expect(live.map(({ state }) => state)).toEqual(
    expect.arrayContaining(['adding', 'browsing', 'review']),
  )
  expect(live).toHaveLength(3)
})

test('the result for an instance that another process closed is kept and shown', async () => {
  const { open, send, shop, store, errors } = createShopServer()
  const { instanceId } = await open('order.place')
  shop.confirm = async () => {
    const stored = (await store.get(instanceId))!
    const { revision } = stored
    await store.update({ ...stored, status: 'dismissed', revision: revision + 1 }, revision)
    return { event: { type: 'SUCCESS', orderId: 'order-1' } }
  }
  const outputs = await send(instanceId, 'CONFIRM')
  expect(snapshotsIn(outputs).at(-1)).toMatchObject({
    status: 'dismissed',
    state: 'confirmed',
    context: { orderId: 'order-1' },
  })
  expect(errors).toEqual([])
})

describe('a failed handler', () => {
  test('does not undo what another process saved in the meantime', async () => {
    const { registration, work } = counterRegistration()
    const store = createMemoryStore({ now: () => Date.parse('2026-01-01T09:00:00Z') })
    const first = createShopServer({ store, extraFlows: [registration] })
    const second = createShopServer({ store, extraFlows: [registration] })
    const { instanceId } = await first.open('counter.run')
    const saving = first.send(instanceId, 'SAVE', 's1')
    await vi.waitFor(() => expect(work.calls).toHaveLength(1))
    await second.send(instanceId, 'TICK', 't1')
    work.fail(new Error('down'))
    const outputs = await saving
    expect(errorsIn(outputs)).toMatchObject([{ code: 'MUTATION_FAILED', eventId: 's1' }])
    expect(lastSnapshot(outputs, 'counter.run')).toMatchObject({
      context: { ticks: 1 },
      ackEventIds: ['t1'],
    })
    expect(await first.flows.get({ instanceId, session })).toMatchObject({ context: { ticks: 1 } })
  })

  test('is told again when its event is repeated, and never acknowledged', async () => {
    const { open, send, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    shop.confirm = () => {
      throw new FlowError('RATE_LIMITED', 'Slow down', { retryAfter: 5 })
    }
    const outputs = await send(instanceId, 'CONFIRM', 'c1')
    expect(snapshotsIn(outputs).at(-1)).not.toHaveProperty('ackEventIds')
    expect(await send(instanceId, 'CONFIRM', 'c1')).toEqual(outputs.slice(-2))
    expect(shop.placed).toHaveLength(1)
  })
})

test('a store that fails on the parent does not keep the handler of its child from running', async () => {
  const memory = createMemoryStore({ now: () => Date.parse('2026-01-01T09:00:00Z') })
  let isFailing = false
  const store: InstanceStore = {
    ...memory,
    async update(record, revision) {
      if (isFailing && record.intentId === 'order.place') {
        isFailing = false
        throw new Error('store is down')
      }
      return memory.update(record, revision)
    },
  }
  const { registration, work } = counterRegistration()
  const server = createShopServer({ store, extraFlows: [registration] })
  const parent = await server.open('order.place')
  const [counter] = snapshotsIn(
    await collect(
      server.flows.invoke({
        intentId: 'counter.run',
        parentInstanceId: parent.instanceId,
        ...caller,
      }),
    ),
  )
  isFailing = true
  const sent = server.send(counter!.instanceId, 'SAVE')
  await vi.waitFor(() => expect(work.calls).toHaveLength(1))
  work.finish()
  expect(errorsIn(await sent)).toEqual([])
  expect(server.errors).toMatchObject([
    { error: { cause: { message: 'store is down' } }, info: { operation: 'send' } },
  ])
})

describe('idempotencyKey', () => {
  test('differs between instances for the same eventId, and repeats for the same event', async () => {
    const { open, send, shop } = createShopServer()
    const first = await open('order.place')
    await send(first.instanceId, 'CONFIRM', 'fixed')
    const second = await open('order.place')
    await send(second.instanceId, 'CONFIRM', 'fixed')
    const keys = shop.placed.map(({ idempotencyKey }) => idempotencyKey)
    expect(keys).toEqual([
      `${first.instanceId}:CONFIRM:fixed`,
      `${second.instanceId}:CONFIRM:fixed`,
    ])
  })

  test('of a parent is made from the child that ended', async () => {
    const { open, send, shop } = createShopServer()
    const parent = await open('order.place')
    const child = lastSnapshot(await send(parent.instanceId, 'ADD_ITEM'), 'menu.browse')
    await send(child.instanceId, { type: 'SELECT', drinkId: 'latte' }, 'pick-1')
    expect(shop.added).toEqual([`${parent.instanceId}:done.selected:${child.instanceId}`])
  })
})

describe('a user who may no longer use the Flow', () => {
  const demoted = { userId: 'ada', roles: [] }

  test('can close it, but gets nothing of what it holds', async () => {
    const server = createShopServer()
    const { instanceId } = await server.open('order.place')
    const outputs = await dismiss(server, instanceId, { session: demoted })
    expect(snapshotsIn(outputs)).toMatchObject([
      { instanceId, status: 'dismissed', props: {}, context: {}, events: [], tags: [] },
    ])
    expect(await dismiss(server, instanceId, { session: demoted })).toEqual(outputs)
    const [full] = snapshotsIn(await dismiss(server, instanceId))
    expect(full?.context).toMatchObject({ paymentId: 'visa' })
  })

  test('nor of a finished one', async () => {
    const server = createShopServer()
    const { instanceId } = await server.open('order.place')
    await server.send(instanceId, 'CONFIRM')
    const [closed] = snapshotsIn(await dismiss(server, instanceId, { session: demoted }))
    expect(closed).toMatchObject({ status: 'dismissed', props: {}, context: {} })
    expect(closed).not.toHaveProperty('output')
    expect(closed).not.toHaveProperty('followUp')
  })
})

describe('invoke with a parent', () => {
  test('a repeated eventId returns the child it started', async () => {
    const { flows, open } = createShopServer()
    const parent = await open('order.place')
    const invoke = () =>
      collect(
        flows.invoke({
          intentId: 'menu.browse',
          parentInstanceId: parent.instanceId,
          eventId: 'open-1',
          ...caller,
        }),
      )
    const [first] = snapshotsIn(await invoke())
    expect(first?.parentInstanceId).toBe(parent.instanceId)
    expect(snapshotsIn(await invoke())).toEqual([first])
  })

  test('refuses a parent that has ended', async () => {
    const server = createShopServer()
    const parent = await server.open('order.place')
    await dismiss(server, parent.instanceId)
    const outputs = await collect(
      server.flows.invoke({
        intentId: 'menu.browse',
        parentInstanceId: parent.instanceId,
        ...caller,
      }),
    )
    expect(outputs).toMatchObject([{ type: 'error', error: { code: 'INVALID_TRANSITION' } }])
  })
})

describe('handlerTimeoutMs', () => {
  test('ends a handler that never settles, puts the instance back and lets others in', async () => {
    const server = createShopServer({ handlerTimeoutMs: 20 })
    const { open, send, shop, errors } = server
    const { instanceId } = await open('order.place')
    shop.confirm = () => new Promise(() => {})
    const sent = send(instanceId, 'CONFIRM', 'c1')
    const closing = dismiss(server, instanceId)
    const outputs = await sent
    expect(errorsIn(outputs)).toMatchObject([{ code: 'TIMEOUT', instanceId, eventId: 'c1' }])
    expect(lastSnapshot(outputs, 'order.place').state).toBe('review')
    expect(shop.signals[0]?.aborted).toBe(true)
    expect(statuses(await closing)).toEqual([['order.place', 'review', 'dismissed']])
    expect(errors).toMatchObject([{ error: { code: 'TIMEOUT' } }])
  })

  test('ends a handler that waits for an overlay to take its own place', async () => {
    const { open, send, shop, flows } = createShopServer({ handlerTimeoutMs: 20 })
    const { instanceId } = await open('order.place')
    let invoked: Promise<FlowOutput[]> | undefined
    shop.confirm = () => (invoked = collect(flows.invoke({ intentId: 'order.place', ...caller })))
    const outputs = await send(instanceId, 'CONFIRM')
    expect(errorsIn(outputs)).toMatchObject([{ code: 'TIMEOUT', instanceId }])
    expect(statuses((await invoked) ?? [])).toEqual([
      ['order.place', 'review', 'dismissed'],
      ['order.place', 'review', 'active'],
    ])
  })

  test('reports a mutation that succeeds after all', async () => {
    const { open, send, shop, errors } = createShopServer({ handlerTimeoutMs: 20 })
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise
    await send(instanceId, 'CONFIRM', 'c1')
    answer.resolve({ event: { type: 'SUCCESS', orderId: 'late' } })
    await vi.waitFor(() => expect(errors).toHaveLength(2))
    expect(errors[1]).toMatchObject({
      error: {
        code: 'TIMEOUT',
        cause: { message: expect.stringContaining('CONFIRM finished after') },
      },
      info: { instanceId, eventId: 'c1' },
    })
  })

  test('ends a hydrator too', async () => {
    const { flows, shop } = createShopServer({ handlerTimeoutMs: 20 })
    shop.readMenu = () => new Promise(() => {})
    const outputs = await collect(flows.invoke({ intentId: 'menu.browse', ...caller }))
    expect(errorsIn(outputs)).toMatchObject([{ code: 'TIMEOUT' }])
  })

  test('Infinity means no limit, and other values must make sense', async () => {
    const { open, send } = createShopServer({ handlerTimeoutMs: Infinity })
    const { instanceId } = await open('order.place')
    expect(lastSnapshot(await send(instanceId, 'CONFIRM'), 'order.place').state).toBe('confirmed')
    expect(() => createShopServer({ handlerTimeoutMs: 0 })).toThrow(RangeError)
    expect(() => createShopServer({ handlerTimeoutMs: NaN })).toThrow(RangeError)
  })
})
