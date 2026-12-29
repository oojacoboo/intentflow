import { describe, expect, test, vi } from 'vitest'
import { createMachine } from 'xstate'
import * as z from 'zod'
import { defineFlow, FlowError } from '../index.ts'
import {
  createFlowEngine,
  createRunner,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '../runtime.ts'
import { openAnswer, settled } from './testing/engine.ts'
import { waitsFor } from './testing/machines.ts'
import {
  createOrders,
  createOrdersClient,
  placeOrder,
  trackFlow,
  type Order,
} from './testing/orders.ts'

const inOrder = (status: string): Order => ({ id: '1001', status })

describe('a record is asked for', () => {
  test('once for ten Flows, when a handler may have changed it', async () => {
    const trackers = Array.from({ length: 8 }, () => 'order.track')
    const { send, takeRequests, statuses } = await placeOrder({}, ...trackers, 'order.cancel')
    await send('order.cancel', 'CONFIRM')
    expect(takeRequests()).toEqual(['CANCEL 1001', 'READ 1001'])
    expect(statuses()).toEqual([
      ['order.place', 'cancelled'],
      ...trackers.map((intentId) => [intentId, 'cancelled']),
      ['order.cancel', 'cancelled'],
    ])
  })

  test('also when only one Flow is about it, which was about nothing before', async () => {
    const { open, send, flow, takeRequests } = createOrdersClient()
    expect(await open('order.place')).not.toHaveProperty('about')
    expect(takeRequests()).toEqual([])
    await send('order.place', 'CONFIRM')
    expect(takeRequests()).toEqual(['POST 1001', 'READ 1001'])
    expect(flow('order.place')).toMatchObject({
      about: { record: 'order', id: '1001' },
      props: { order: inOrder('received') },
    })
  })

  test('for the record alone that was changed', async () => {
    const { open, send, takeRequests, statuses } = await placeOrder()
    await open('order.place')
    await send('order.place', 'CONFIRM')
    await open('order.cancel', '1001')
    takeRequests()
    await send('order.cancel', 'CONFIRM')
    expect(takeRequests()).toEqual(['CANCEL 1001', 'READ 1001'])
    expect(statuses()).toEqual([
      ['order.place', 'cancelled'],
      ['order.place', 'received'],
      ['order.cancel', 'cancelled'],
    ])
  })

  test.each([
    ['a refusal', new FlowError('PERMISSION_DENIED', 'It is being made.')],
    ['a failure', new Error('socket hang up')],
  ])('after %s too', async (_what, thrown) => {
    const { send, instead, takeRequests, orders, statuses, flow } = await placeOrder(
      {},
      'order.cancel',
    )
    instead.CANCEL = () => {
      orders.set('1001', inOrder('preparing'))
      throw thrown
    }
    expect(await send('order.cancel', 'CONFIRM')).toBe(false)
    expect(takeRequests()).toEqual(['CANCEL 1001', 'READ 1001'])
    expect(statuses()).toEqual([
      ['order.place', 'preparing'],
      ['order.cancel', 'preparing'],
    ])
    expect(flow('order.cancel').state).toBe('asking')
  })

  test('after a handler whose Flow is gone by then', async () => {
    const { client, flow, instead, takeRequests, orders, statuses } = await placeOrder(
      {},
      'order.track',
    )
    await client.send(flow('order.track').instanceId, 'CANCEL')
    const { promise, answer } = openAnswer()
    instead.CANCEL = () => {
      orders.set('1001', inOrder('cancelled'))
      return promise
    }
    const cancelling = client.send(flow('order.cancel').instanceId, 'CONFIRM')
    const closing = client.dismiss(flow('order.track').instanceId)
    answer(undefined)
    await Promise.all([cancelling, closing])
    await settled()
    expect(takeRequests().filter((request) => request === 'READ 1001')).toHaveLength(1)
    expect(statuses()).toEqual([['order.place', 'cancelled']])
  })

  test('when the request that changed it is over, and not for each of its steps', async () => {
    const { send, takeRequests, statuses } = await placeOrder({}, 'order.track')
    await send('order.track', 'CANCEL')
    takeRequests()
    await send('order.cancel', 'CONFIRM')
    // The tracker looks by itself once its question has ended
    expect(takeRequests()).toEqual(['CANCEL 1001', 'GET 1001', 'READ 1001'])
    expect(statuses()).toEqual([
      ['order.place', 'cancelled'],
      ['order.track', 'cancelled'],
    ])
  })

  test('but not to a child that has ended and stays only until its parent has heard', async () => {
    const { client, send, flow, instead, orders, takeRequests } = await placeOrder(
      {},
      'order.track',
    )
    await send('order.track', 'CANCEL')
    const { promise, answer } = openAnswer()
    instead.GET = () => promise
    const cancelling = client.send(flow('order.cancel').instanceId, 'CONFIRM')
    await settled()
    const ended = flow('order.cancel')
    expect(ended).toMatchObject({ status: 'done', props: { order: inOrder('received') } })
    takeRequests()

    orders.set('1001', inOrder('ready'))
    // The tracker hears of it after its handler
    const refreshed = client.refresh({ record: 'order', id: '1001' })
    await settled()
    expect(takeRequests()).toEqual(['READ 1001'])
    expect(flow('order.place').props['order']).toEqual(inOrder('ready'))
    expect(flow('order.cancel')).toEqual(ended)
    answer(inOrder('ready'))
    await Promise.all([cancelling, refreshed])
    expect(flow('order.track').props['order']).toEqual(inOrder('ready'))
  })

  test('not after a hydrator that finds the same, and after one that finds something else', async () => {
    const { open, orders, takeRequests, statuses } = await placeOrder({}, 'order.track')
    await open('order.track')
    expect(takeRequests()).toEqual(['GET 1001'])
    orders.set('1001', inOrder('ready'))
    await open('order.track')
    expect(takeRequests()).toEqual(['GET 1001', 'READ 1001'])
    expect(statuses()).toEqual([
      ['order.place', 'ready'],
      ['order.track', 'ready'],
      ['order.track', 'ready'],
      ['order.track', 'ready'],
    ])
  })

  test('nor after a handler that only reads, unless it finds something else', async () => {
    const { send, orders, takeRequests, statuses } = await placeOrder({}, 'order.track')
    await send('order.track', 'REFRESH')
    expect(takeRequests()).toEqual(['GET 1001'])
    orders.set('1001', inOrder('ready'))
    await send('order.track', 'REFRESH')
    expect(takeRequests()).toEqual(['GET 1001', 'READ 1001'])
    expect(statuses()).toEqual([
      ['order.place', 'ready'],
      ['order.track', 'ready'],
    ])
  })

  test('never for what makes no request itself', async () => {
    const { client, open, send, orders, takeRequests } = await placeOrder({}, 'order.track')
    orders.set('1001', inOrder('ready'))
    const { instanceId } = await open('order.place')
    await client.send(instanceId, { type: 'SET_NOTE', note: 'Hot' })
    await client.send(instanceId, 'NO_SUCH_EVENT')
    await client.dismiss(instanceId)
    expect(await send('order.place', 'CONFIRM')).toBe(false)
    expect(takeRequests()).toEqual([])
  })

  test('a field that is undefined is the same as none', async () => {
    const { client, orders, open, takeRequests } = await placeOrder({}, 'order.track')
    const before = client.getState()
    orders.set('1001', { ...inOrder('received'), note: undefined })
    await client.refresh({ record: 'order', id: '1001' })
    expect(client.getState()).toBe(before)
    takeRequests()
    await open('order.track')
    expect(takeRequests()).toEqual(['GET 1001'])
  })
})

describe('what was read', () => {
  test('changes a finished Flow without an event', async () => {
    const { flow, orders, refresh } = await placeOrder()
    const before = flow('order.place')
    orders.set('1001', inOrder('cancelled'))
    await refresh()
    const after = flow('order.place')
    expect(after).toEqual({
      ...before,
      revision: before.revision + 1,
      props: { order: inOrder('cancelled') },
      updatedAt: after.updatedAt,
    })
    expect(after.status).toBe('done')
  })

  test('is an event for an open one, when that takes it', async () => {
    const { flow, orders, refresh, open, send } = await placeOrder({}, 'order.track')
    orders.set('1001', inOrder('ready'))
    await refresh()
    expect(flow('order.track')).toMatchObject({ state: 'following', context: { status: 'ready' } })
    // While it asks, it takes none
    await send('order.track', 'CANCEL')
    orders.set('1001', inOrder('cancelled'))
    await refresh()
    expect(flow('order.track')).toMatchObject({
      state: 'asking',
      context: { status: 'ready' },
      props: { order: inOrder('cancelled') },
    })
    await open('order.track')
    expect(flow('order.track')).toMatchObject({ state: 'over', status: 'done' })
  })

  test('is an event again for a machine that missed it, although the record is the same', async () => {
    const shop = await placeOrder({}, 'order.track')
    const records = shop.client
      .getRecords()
      .map((record) =>
        record.intentId === 'order.track'
          ? { ...record, props: { order: inOrder('ready') } }
          : record,
      )
    shop.orders.set('1001', inOrder('ready'))
    const again = createOrdersClient({ api: shop, records })
    expect(again.flow('order.track').context).toEqual({ status: 'received' })
    await settled()
    expect(again.flow('order.track').context).toEqual({ status: 'ready' })
  })

  test('changes nothing when it is the same, not even the revision', async () => {
    const storage = { getItem: () => null, setItem: vi.fn<() => void>(), removeItem: () => {} }
    const { client, refresh, takeRequests } = await placeOrder({ storage }, 'order.track')
    const before = client.getState()
    const listener = vi.fn<() => void>()
    client.subscribe(listener)
    storage.setItem.mockClear()
    await refresh()
    expect(takeRequests()).toEqual(['READ 1001'])
    expect(client.getState()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  test('before the last change is dropped, and so is its failure', async () => {
    const { client, instead, refresh, flow, takeRequests, statuses, errors } = await placeOrder(
      {},
      'order.track',
      'order.cancel',
    )
    const old = openAnswer()
    instead.READ = () => {
      delete instead.READ
      return old.promise
    }
    const refreshed = refresh()
    await client.send(flow('order.cancel').instanceId, 'CONFIRM')
    old.answer(inOrder('received'))
    await refreshed
    expect(takeRequests()).toEqual(['READ 1001', 'CANCEL 1001', 'READ 1001'])
    expect(statuses().map(([, status]) => status)).toEqual(['cancelled', 'cancelled', 'cancelled'])

    const lost = openAnswer()
    instead.READ = () => {
      delete instead.READ
      return lost.promise
    }
    const again = Promise.all([refresh(), refresh()])
    lost.fail(new Error('socket hang up'))
    await again
    expect(takeRequests()).toEqual(['READ 1001', 'READ 1001'])
    expect(errors).toEqual([])
  })

  test('that hangs does not hold up what is asked after a change', async () => {
    const { send, instead, refresh, statuses, errors, takeRequests } = await placeOrder(
      {},
      'order.cancel',
    )
    instead.READ = () => {
      delete instead.READ
      return new Promise(() => {})
    }
    const refreshed = refresh()
    await send('order.cancel', 'CONFIRM')
    expect(statuses().map(([, status]) => status)).toEqual(['cancelled', 'cancelled'])
    await refreshed
    expect(takeRequests()).toEqual(['READ 1001', 'CANCEL 1001', 'READ 1001'])
    expect(errors).toEqual([])
  })

  test('whose answer no longer counts is ended by its signal', async () => {
    const api = createOrders()
    const signals: AbortSignal[] = []
    const runner = createRunner({ registry: api.registry })
    const shop = await placeOrder({
      api,
      runner: {
        ...runner,
        read(request, signal) {
          signals.push(signal)
          return runner.read!(request, signal)
        },
      },
    })
    signals.length = 0
    await Promise.all([shop.refresh(), shop.refresh()])
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, false])
  })

  test('leaves a Flow alone that has a later answer of its own, and is asked for once more', async () => {
    const { open, send, instead, refresh, orders, takeRequests, flow, client, statuses } =
      createOrdersClient()
    orders.set('1001', inOrder('received'))
    await open('order.track')
    takeRequests()
    const seen: unknown[] = []
    client.subscribe(() => seen.push(...statuses().map(([, status]) => status)))
    const slow = openAnswer()
    instead.READ = () => {
      delete instead.READ
      return slow.promise
    }
    const refreshed = refresh()
    orders.set('1001', inOrder('ready'))
    await send('order.track', 'REFRESH')
    slow.answer(inOrder('preparing'))
    await refreshed
    expect(takeRequests()).toEqual(['READ 1001', 'GET 1001', 'READ 1001'])
    expect(flow('order.track').props).toEqual({ order: inOrder('ready') })
    expect(seen).not.toContain('preparing')
  })

  test('leaves one alone that opened after the record was asked for', async () => {
    const { instead, refresh, open, flow, takeRequests, statuses } = await placeOrder()
    const slow = openAnswer()
    instead.READ = () => slow.promise
    const refreshed = refresh()
    // It finds what the other one holds, so this alone is no reason to ask
    const { revision } = await open('order.track')
    slow.answer(inOrder('preparing'))
    const second = openAnswer()
    instead.READ = () => second.promise
    await settled()
    expect(statuses()).toEqual([
      ['order.place', 'preparing'],
      ['order.track', 'received'],
    ])
    expect(flow('order.track').revision).toBe(revision)
    second.answer(inOrder('ready'))
    await refreshed
    expect(takeRequests()).toEqual(['READ 1001', 'GET 1001', 'READ 1001'])
    expect(statuses().map(([, status]) => status)).toEqual(['ready', 'ready'])
  })

  test('comes to a busy Flow in its turn, and holds up no other', async () => {
    const { client, instead, refresh, orders, statuses, flow, takeRequests } = await placeOrder(
      {},
      'order.track',
    )
    const slow = openAnswer()
    instead.GET = () => slow.promise
    const looking = client.send(flow('order.track').instanceId, 'REFRESH')
    orders.set('1001', inOrder('ready'))
    const first = refresh()
    await settled()
    expect(statuses()).toEqual([
      ['order.place', 'ready'],
      ['order.track', 'received'],
    ])
    // Neither does it hold up the next one, whose answer is the one that counts
    orders.set('1001', inOrder('cancelled'))
    const second = refresh()
    await settled()
    expect(statuses()[0]).toEqual(['order.place', 'cancelled'])
    expect(takeRequests()).toEqual(['GET 1001', 'READ 1001', 'READ 1001'])
    const seen: unknown[] = []
    client.subscribe(() => seen.push(statuses()[1]?.[1]))
    slow.answer(inOrder('cancelled'))
    await Promise.all([looking, first, second])
    expect(flow('order.track')).toMatchObject({
      status: 'done',
      props: { order: inOrder('cancelled') },
    })
    expect(seen).not.toContain('ready')
  })

  test('is not given to a busy Flow when the record has been asked for anew since', async () => {
    const { client, instead, refresh, orders, statuses, flow } = await placeOrder(
      {},
      'order.cancel',
    )
    const slow = openAnswer()
    instead.CANCEL = () => slow.promise
    const cancelling = client.send(flow('order.cancel').instanceId, 'CONFIRM')
    orders.set('1001', inOrder('ready'))
    const first = refresh()
    await settled()
    orders.set('1001', inOrder('collected'))
    const second = refresh()
    await settled()
    const seen: unknown[] = []
    client.subscribe(() => seen.push(statuses()[1]?.[1]))
    slow.fail(new FlowError('PERMISSION_DENIED', 'It has been collected.'))
    await Promise.all([cancelling, first, second])
    expect(statuses().map(([, status]) => status)).toEqual(['collected', 'collected'])
    expect(seen).not.toContain('ready')
  })

  test('does not ask an open question anew', async () => {
    const { send, flow, orders, refresh, statuses, takeRequests } = await placeOrder(
      {},
      'order.track',
    )
    await send('order.track', 'CANCEL')
    takeRequests()
    const { instanceId } = flow('order.cancel')
    orders.set('1001', inOrder('ready'))
    await refresh()
    expect(flow('order.cancel').instanceId).toBe(instanceId)
    expect(takeRequests()).toEqual(['READ 1001'])
    expect(statuses().map(([, status]) => status)).toEqual(['ready', 'ready', 'ready'])
  })

  test('tells the parent of a child that ends by it', async () => {
    const { client, flow, orders, refresh } = await placeOrder({ extraFlows: [desk] })
    await client.invoke('order.desk')
    expect(flow('order.track').parentInstanceId).toBe(flow('order.desk').instanceId)
    orders.set('1001', inOrder('cancelled'))
    await refresh()
    expect(client.getState().flows.map(({ intentId, state }) => [intentId, state])).toEqual([
      ['order.place', 'placed'],
      ['order.desk', 'cleared'],
    ])
  })

  test('leaves an error of the Flow, and the mark of an unfinished event', async () => {
    const { send, client, instead, flow, orders, refresh } = await placeOrder({}, 'order.cancel')
    instead.CANCEL = () => {
      throw new Error('socket hang up')
    }
    await send('order.cancel', 'CONFIRM')
    const { instanceId } = flow('order.cancel')
    const { errors } = client.getState()
    expect(errors[instanceId]).toMatchObject({ code: 'MUTATION_FAILED' })
    orders.set('1001', inOrder('ready'))
    await refresh()
    expect(flow('order.cancel').props).toEqual({ order: inOrder('ready') })
    expect(client.getState().errors).toBe(errors)
    expect(client.getRecords().at(-1)).toMatchObject({ unfinished: 'CONFIRM', answered: {} })
  })

  test('ends the error of a Flow whose state it changes', async () => {
    const { send, client, flow, instead, orders, refresh } = await placeOrder({}, 'order.track')
    instead.GET = () => {
      throw new Error('socket hang up')
    }
    expect(await send('order.track', 'REFRESH')).toBe(false)
    const { instanceId } = flow('order.track')
    expect(client.getState().errors[instanceId]).toBeDefined()
    orders.set('1001', inOrder('ready'))
    await refresh()
    expect(client.getState().errors[instanceId]).toBeDefined()
    orders.set('1001', inOrder('cancelled'))
    await refresh()
    expect(flow('order.track').state).toBe('over')
    expect(client.getState().errors).toEqual({})
  })

  test('is not waited for by send, and shows nothing at work', async () => {
    const { client, flow, instead, statuses, refresh } = await placeOrder({}, 'order.cancel')
    const slow = openAnswer()
    instead.READ = () => slow.promise
    expect(await client.send(flow('order.cancel').instanceId, 'CONFIRM')).toBe(true)
    expect(statuses()[0]).toEqual(['order.place', 'received'])
    const { status, pending, messages } = client.getState()
    expect({ status, pending }).toEqual({ status: 'idle', pending: {} })
    slow.answer(inOrder('cancelled'))
    delete instead.READ
    await refresh()
    expect(statuses()[0]).toEqual(['order.place', 'cancelled'])
    expect(client.getState().messages).toBe(messages)
  })

  test('has an outdated event of a model refused', async () => {
    const { registry, orders } = createOrders()
    orders.set('1001', inOrder('received'))
    const seen: unknown[] = []
    const shop = createOrdersClient({
      api: { ...createOrders(), registry, orders },
      agent: {
        async run({ tools }) {
          orders.set('1001', inOrder('ready'))
          await shop.refresh()
          const press = tools.find(({ name }) => name === 'send_event')
          const { instanceId } = shop.flow('order.cancel')
          const event = { instance_id: instanceId, event: 'CONFIRM', unmatched: [], confidence: 1 }
          seen.push(await press?.execute(event))
        },
      },
    })
    await shop.open('order.cancel')
    await shop.client.prompt('Yes, cancel it')
    expect(seen).toEqual([expect.objectContaining({ error: expect.anything() })])
    expect(shop.flow('order.cancel').state).toBe('asking')
    expect(orders.get('1001')).toEqual(inOrder('ready'))
  })
})

/** Waits for a tracker, which is a child of it */
const desk = ((): FlowRegistration => {
  const flow = defineFlow({
    intentId: 'order.desk',
    meta: { title: 'Desk', description: 'Watches an order' },
    schema: z.object({}),
    machine: createMachine({
      initial: 'watching',
      states: {
        watching: {
          ...waitsFor('order.track', 'cleared'),
          meta: { child: { intentId: 'order.track', entities: () => ({ orderId: '1001' }) } },
        },
        cleared: {},
      },
    }) as never,
  })
  return { flow, intent: defineIntent({ flow, examples: ['Watch my order'] }) }
})()

/** About an order too, and knows fewer statuses than the shop has */
const badge = ((): FlowRegistration => {
  const flow = defineFlow({
    intentId: 'order.badge',
    meta: { title: 'Badge', description: 'The status alone' },
    schema: z.object({ order: z.object({ id: z.string(), status: z.enum(['received']) }) }),
    machine: createMachine({ initial: 'shown', states: { shown: {} } }) as never,
    about: { record: 'order', id: ({ props: { order } }) => order.id },
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: ['Show the badge'] }),
    hydrator: defineHydrator({
      flow,
      hydrate: () => ({ order: { id: '1001', status: 'received' as const } }),
    }),
  }
})()

/** About an order too, for those who make it */
const ticket = ((): FlowRegistration => {
  const flow = defineFlow({
    intentId: 'order.ticket',
    meta: { title: 'Ticket', description: 'What to make' },
    schema: z.object({ order: z.object({ id: z.string(), status: z.string() }) }),
    machine: createMachine({ initial: 'shown', states: { shown: {} } }) as never,
    permissions: { roles: ['barista'] },
    about: { record: 'order', id: ({ props: { order } }) => order.id },
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: ['Show the ticket'] }),
    hydrator: defineHydrator({ flow, hydrate: () => ({ order: inOrder('received') }) }),
  }
})()

test('a record is read for a Flow that the user may use, when another one is not for them any more', async () => {
  const first = createOrdersClient({
    extraFlows: [ticket],
    session: { userId: 'ada', roles: ['barista'] },
  })
  first.orders.set('1001', inOrder('received'))
  await first.client.invoke('order.ticket')
  await first.open('order.track')
  first.takeRequests()
  first.orders.set('1001', inOrder('ready'))
  const again = createOrdersClient({
    api: first,
    records: first.client.getRecords(),
    session: { userId: 'ada' },
  })
  await settled()
  expect(again.takeRequests()).toEqual(['READ 1001'])
  expect(again.statuses()).toEqual([
    ['order.ticket', 'ready'],
    ['order.track', 'ready'],
  ])
})

describe('a record that cannot be read', () => {
  test('leaves all as it was, and onError hears of it once', async () => {
    const { client, instead, refresh, errors, takeRequests } = await placeOrder({}, 'order.track')
    const before = client.getState()
    instead.READ = () => {
      throw new Error('socket hang up')
    }
    await refresh()
    expect(client.getState()).toBe(before)
    expect(takeRequests()).toEqual(['READ 1001'])
    expect(errors).toEqual([
      {
        error: expect.objectContaining({ code: 'INTERNAL_ERROR' }),
        info: { operation: 'read', intentId: 'order.place', instanceId: expect.any(String) },
      },
    ])
    // A refusal is no fault
    instead.READ = () => {
      throw new FlowError('PERMISSION_DENIED', 'This order is not yours.')
    }
    await refresh()
    expect(errors).toHaveLength(1)
  })

  test('is given up after the time of a handler', async () => {
    const shop = await placeOrder({ handlerTimeoutMs: 20 })
    shop.instead.READ = () => new Promise(() => {})
    await shop.refresh()
    expect(shop.errors).toEqual([
      {
        error: expect.objectContaining({
          code: 'TIMEOUT',
          cause: new Error('The reader of "order" did not finish within 20 ms'),
        }),
        info: expect.objectContaining({ operation: 'read' }),
      },
    ])
    delete shop.instead.READ
    shop.orders.set('1001', inOrder('ready'))
    await shop.refresh()
    expect(shop.statuses()).toEqual([['order.place', 'ready']])
  })

  test('because there is none changes nothing', async () => {
    const { client, orders, refresh, errors } = await placeOrder({}, 'order.track')
    const before = client.getState()
    orders.clear()
    await refresh()
    expect(client.getState()).toBe(before)
    expect(errors).toEqual([])
  })

  test('because there is none is no event either, for a machine that missed one', async () => {
    const shop = await placeOrder({}, 'order.track')
    const props = { order: inOrder('ready') }
    const records = shop.client.getRecords().slice(1)
    shop.orders.clear()
    const again = createOrdersClient({
      api: shop,
      records: records.map((record) => ({ ...record, props })),
    })
    await settled()
    expect(again.takeRequests()).toEqual(['READ 1001'])
    expect(again.flow('order.track').context).toEqual({ status: 'received' })
  })

  test('by one Flow is still given to the others', async () => {
    const { client, orders, refresh, errors, statuses } = await placeOrder({ extraFlows: [badge] })
    await client.invoke('order.badge')
    orders.set('1001', inOrder('ready'))
    await refresh()
    expect(statuses()).toEqual([
      ['order.place', 'ready'],
      ['order.badge', 'received'],
    ])
    expect(errors).toEqual([
      {
        error: expect.objectContaining({ code: 'INVALID_PROPS' }),
        info: { operation: 'read', intentId: 'order.badge', instanceId: expect.any(String) },
      },
    ])
    expect(client.getState().errors).toEqual({})
  })
})

describe('refresh', () => {
  test('asks for nothing without a Flow about the record, and never rejects', async () => {
    const { client, refresh, instead, takeRequests } = await placeOrder({ onError: () => {} })
    await refresh('7')
    await client.refresh({ record: 'invoice', id: '1001' })
    expect(takeRequests()).toEqual([])
    instead.READ = () => {
      throw new Error('socket hang up')
    }
    await expect(refresh()).resolves.toBeUndefined()
    expect(takeRequests()).toEqual(['READ 1001'])
  })

  test('asks once for several calls at the same time, and once more for those after the first', async () => {
    const { refresh, takeRequests } = await placeOrder({}, 'order.track')
    await Promise.all([refresh(), refresh(), refresh()])
    expect(takeRequests()).toEqual(['READ 1001', 'READ 1001'])
  })

  test('asks for no Flow that has closed meanwhile', async () => {
    const { client, flow, instead, refresh, takeRequests } = await placeOrder()
    const slow = openAnswer()
    instead.READ = () => slow.promise
    const refreshed = [refresh(), refresh()]
    await client.dismiss(flow('order.place').instanceId)
    slow.answer(inOrder('ready'))
    await Promise.all(refreshed)
    expect(takeRequests()).toEqual(['READ 1001'])
    expect(client.getState().flows).toEqual([])
  })
})

/** A storage that outlasts the client */
const memory = (isLater: boolean) => {
  const texts = new Map<string, string>()
  const later = <Value>(value: Value) => (isLater ? Promise.resolve(value) : value)
  return {
    getItem: (key: string) => later(texts.get(key) ?? null),
    setItem: (key: string, text: string) => void texts.set(key, text),
    removeItem: (key: string) => void texts.delete(key),
  }
}

describe('after a reload', () => {
  test.each([
    ['at once', false],
    ['later', true],
  ])('each record is asked for once, with a storage that answers %s', async (_when, isLater) => {
    const storage = memory(isLater)
    const first = await placeOrder({ storage }, 'order.track')
    await first.open('order.place')
    await first.send('order.place', 'CONFIRM')
    await first.open('order.place')
    await settled()
    first.takeRequests()

    first.orders.set('1001', inOrder('cancelled'))
    const slow = openAnswer()
    first.instead.READ = () => slow.promise
    const again = createOrdersClient({ api: first, storage, firstId: 100 })
    await settled()
    // What was kept is shown until the API has answered
    expect(again.statuses()).toEqual(first.statuses())
    expect(again.client.getState().status).toBe('idle')
    delete first.instead.READ
    slow.fail(new Error('socket hang up'))
    await settled()
    expect(again.statuses()).toEqual(first.statuses())
    expect(again.takeRequests()).toEqual(['READ 1001', 'READ 1002'])

    const third = createOrdersClient({ api: first, storage, firstId: 200 })
    await settled()
    expect(third.takeRequests()).toEqual(['READ 1001', 'READ 1002'])
    expect(third.statuses()).toEqual([
      ['order.place', 'cancelled'],
      ['order.track', 'cancelled'],
      ['order.place', 'received'],
      ['order.place', undefined],
    ])
    expect(third.flow('order.track')).toMatchObject({ state: 'over', status: 'done' })
  })

  test('refresh waits for a storage that answers later', async () => {
    const storage = memory(true)
    const first = await placeOrder({ storage })
    await settled()
    first.orders.set('1001', inOrder('ready'))
    const again = createOrdersClient({ api: first, storage, firstId: 100 })
    await again.refresh()
    expect(again.statuses()).toEqual([['order.place', 'ready']])
  })
})

/** Goes from an order to its cancellation, with Flows that are about it or not */
async function useFlows(isAboutOrders: boolean) {
  const shop = createOrdersClient({ isAboutOrders })
  await shop.open('order.place')
  await shop.client.send(shop.flow('order.place').instanceId, { type: 'SET_NOTE', note: 'Hot' })
  await shop.send('order.place', 'CONFIRM')
  await shop.open('order.track')
  await shop.send('order.track', 'REFRESH')
  await shop.send('order.track', 'CANCEL')
  await shop.send('order.cancel', 'CONFIRM')
  await shop.client.refresh({ record: 'order', id: '1001' })
  return shop
}

describe('nothing is asked for', () => {
  test('for Flows about no record, which are as they were before there were any', async () => {
    const plain = await useFlows(false)
    const usual = ['POST 1001', 'GET 1001', 'GET 1001', 'GET 1001', 'CANCEL 1001', 'GET 1001']
    expect(plain.takeRequests()).toEqual(usual)
    expect(JSON.stringify(plain.client.getState())).not.toContain('about')
    const [receipt, tracker] = plain.client.getState().flows
    expect(receipt).toMatchObject({ revision: 4, state: 'placed', props: {} })

    const about = await useFlows(true)
    expect(about.takeRequests().filter((request) => !request.startsWith('READ'))).toEqual(usual)
    const [receiptAbout, trackerAbout] = about.client.getState().flows
    const order = { record: 'order', id: '1001' }
    const { updatedAt: _, ...sameTracker } = tracker!
    expect(trackerAbout).toMatchObject({ ...sameTracker, about: order })
    expect(receiptAbout).toMatchObject({
      ...receipt,
      // Once when it was placed, and once when it was cancelled
      revision: 6,
      about: order,
      props: { order: inOrder('cancelled') },
      updatedAt: expect.any(String),
    })
    expect(about.client.getState().messages).toEqual(plain.client.getState().messages)
  })

  test('with a runner that reads no records', async () => {
    const api = createOrders()
    const { read: _, ...runner } = createRunner({ registry: api.registry })
    const shop = createOrdersClient({ api, runner })
    await shop.open('order.place')
    await shop.send('order.place', 'CONFIRM')
    await shop.refresh()
    expect(shop.takeRequests()).toEqual(['POST 1001'])
    expect(shop.flow('order.place').about).toEqual({ record: 'order', id: '1001' })
    expect(shop.errors).toEqual([])
  })

  test('by an engine', async () => {
    const { registry, requests } = createOrders()
    const engine = createFlowEngine({ registry })
    const { instanceId } = await engine.open({ intentId: 'order.place' })
    await engine.send({ instanceId, event: { type: 'CONFIRM' } })
    const again = createFlowEngine({ registry, records: engine.getRecords() })
    await settled()
    expect(requests).toEqual(['POST 1001'])
    expect(again.getSnapshots()[0]).toMatchObject({ about: { record: 'order', id: '1001' } })
  })
})

test('the event of a record that is no internal one is a fault of the application', async () => {
  const flow = { ...trackFlow, about: { ...trackFlow.about!, event: () => ({ type: 'CANCEL' }) } }
  const api = createOrders()
  const registration = api.registry.getRegistration('order.track')!
  const registry = {
    ...api.registry,
    getFlow: (intentId: string) =>
      intentId === 'order.track' ? flow : api.registry.getFlow(intentId),
    getRegistration: (intentId: string) =>
      intentId === 'order.track' ? registration : api.registry.getRegistration(intentId),
  }
  const shop = await placeOrder({ api: { ...api, registry } }, 'order.track')
  shop.orders.set('1001', inOrder('ready'))
  await shop.refresh()
  expect(shop.statuses()).toEqual([
    ['order.place', 'ready'],
    ['order.track', 'received'],
  ])
  expect(shop.errors).toEqual([
    {
      error: expect.objectContaining({
        cause: new Error(
          'Flow "order.track": about.event raised CANCEL, which is an event for clients',
        ),
      }),
      info: { operation: 'read', intentId: 'order.track', instanceId: expect.any(String) },
    },
  ])
})
