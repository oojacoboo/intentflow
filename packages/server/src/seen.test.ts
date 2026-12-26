import type { FlowSnapshot, SeenInstance } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import {
  collect,
  createShopServer,
  customer as session,
  errorsIn,
  lastSnapshot,
  snapshotsIn,
  thread as threadId,
} from './testing/fixtures.ts'

/** A shop with an order open, and a page that sends what it has seen along with each action */
async function openOrder() {
  const server = createShopServer()
  const { flows, open } = server
  const order = await open('order.place')
  const act = (eventId: string, type: string, seen: SeenInstance, more: object = {}) =>
    collect(
      flows.send({
        instanceId: order.instanceId,
        event: { type, ...more },
        eventId,
        session,
        threadId,
        ...seen,
      }),
    )
  const close = (seen: SeenInstance, { instanceId }: FlowSnapshot = order) =>
    collect(flows.dismiss({ instanceId, eventId: 'close', session, threadId, ...seen }))
  const large = (seen: SeenInstance) => act('large', 'SET_SIZE', seen, { size: 'large' })
  return { ...server, order, act, close, large }
}

const conflict = {
  code: 'STATE_CONFLICT',
  message: 'This changed in the meantime. Please check it and try again.',
}

describe('an event', () => {
  test('is applied to what the user saw', async () => {
    const { act, order, shop } = await openOrder()
    const outputs = await act('pay', 'CONFIRM', { expectedRevision: order.revision })
    expect(errorsIn(outputs)).toEqual([])
    expect(shop.placed).toHaveLength(1)
  })

  test('is refused once something else has changed it, and shows how it is now', async () => {
    const { act, order, send, shop } = await openOrder()
    await send(order.instanceId, { type: 'SET_SIZE', size: 'large' })
    const outputs = await act('pay', 'CONFIRM', { expectedRevision: order.revision })
    expect(errorsIn(outputs)).toMatchObject([
      { ...conflict, eventId: 'pay', instanceId: order.instanceId },
    ])
    const now = lastSnapshot(outputs, 'order.place')
    expect(now).toMatchObject({ state: 'review', context: { size: 'large' } })
    expect(now.revision).toBeGreaterThan(order.revision)
    expect(shop.placed).toEqual([])

    // The same press once more, by someone who has now seen the size
    const again = await act('pay-2', 'CONFIRM', { expectedRevision: now.revision })
    expect(errorsIn(again)).toEqual([])
    expect(shop.placed).toHaveLength(1)
  })

  test('from a client that does not say what it shows is applied to whatever there is', async () => {
    const { act, order, send, shop } = await openOrder()
    await send(order.instanceId, { type: 'SET_SIZE', size: 'large' })
    expect(errorsIn(await act('pay', 'CONFIRM', {}))).toEqual([])
    expect(shop.placed).toHaveLength(1)
  })

  test('follows what the same user did just before', async () => {
    const { act, large, order, shop } = await openOrder()
    const { revision: expectedRevision } = order
    await large({ expectedRevision })
    const outputs = await act('pay', 'CONFIRM', { expectedRevision, pendingEventIds: ['large'] })
    expect(errorsIn(outputs)).toEqual([])
    expect(shop.placed).toHaveLength(1)
  })

  test('is refused when something else came between, before or after what the user did', async () => {
    for (const isBefore of [true, false]) {
      // oxlint-disable no-await-in-loop
      const { act, large, order, send, shop } = await openOrder()
      const { revision: expectedRevision } = order
      const interfere = () => send(order.instanceId, { type: 'SET_SIZE', size: 'small' })
      if (isBefore) await interfere()
      await large({})
      if (!isBefore) await interfere()
      const outputs = await act('pay', 'CONFIRM', { expectedRevision, pendingEventIds: ['large'] })
      expect(errorsIn(outputs)).toMatchObject([conflict])
      expect(shop.placed).toEqual([])
      // oxlint-enable no-await-in-loop
    }
  })

  test('is refused when what it was built on has failed', async () => {
    const { act, order, shop } = await openOrder()
    const { revision: expectedRevision } = order
    const { confirm } = shop
    shop.confirm = async () => {
      throw new Error('declined')
    }
    await act('pay', 'CONFIRM', { expectedRevision })
    shop.confirm = confirm
    const outputs = await act('again', 'CONFIRM', { expectedRevision, pendingEventIds: ['pay'] })
    expect(errorsIn(outputs)).toMatchObject([{ ...conflict, eventId: 'again' }])
    expect(shop.placed).toHaveLength(1)
  })

  test('that was already applied is not a conflict when it is sent again', async () => {
    const { act, order, shop } = await openOrder()
    const { revision: expectedRevision } = order
    await act('pay', 'CONFIRM', { expectedRevision })
    const repeated = await act('pay', 'CONFIRM', { expectedRevision })
    expect(errorsIn(repeated)).toEqual([])
    expect(lastSnapshot(repeated, 'order.place').state).toBe('confirmed')
    expect(shop.placed).toHaveLength(1)
  })
})

describe('a dismissal', () => {
  test('is refused once something else has changed the Flow, and goes through after that', async () => {
    const { close, order, send } = await openOrder()
    await send(order.instanceId, { type: 'SET_SIZE', size: 'large' })
    const outputs = await close({ expectedRevision: order.revision })
    expect(errorsIn(outputs)).toMatchObject([{ ...conflict, eventId: 'close' }])
    const now = lastSnapshot(outputs, 'order.place')
    expect(now).toMatchObject({ status: 'active', context: { size: 'large' } })

    const closed = await close({ expectedRevision: now.revision })
    expect(errorsIn(closed)).toEqual([])
    expect(snapshotsIn(closed)).toMatchObject([{ status: 'dismissed' }])
  })

  test('follows what the same user did just before, also when that failed', async () => {
    const { act, close, order, shop } = await openOrder()
    const { revision: expectedRevision } = order
    shop.confirm = async () => {
      throw new Error('declined')
    }
    await act('pay', 'CONFIRM', { expectedRevision })
    const closed = await close({ expectedRevision, pendingEventIds: ['pay'] })
    expect(errorsIn(closed)).toEqual([])
    expect(snapshotsIn(closed)).toMatchObject([{ status: 'dismissed' }])
  })

  test('from a client that does not say what it shows closes whatever there is', async () => {
    const { close, order, send } = await openOrder()
    await send(order.instanceId, { type: 'SET_SIZE', size: 'large' })
    expect(snapshotsIn(await close({}))).toMatchObject([{ status: 'dismissed' }])
  })
})

test('what the end of a child did to its parent has to be seen, too', async () => {
  const { act, order, flows } = await openOrder()
  const outputs = await act('add', 'ADD_ITEM', { expectedRevision: order.revision })
  const child = lastSnapshot(outputs, 'menu.browse')
  const parent = lastSnapshot(outputs, 'order.place')
  const chosen = await collect(
    flows.send({
      instanceId: child.instanceId,
      event: { type: 'SELECT', drinkId: 'espresso' },
      eventId: 'choose',
      session,
      threadId,
      expectedRevision: child.revision,
    }),
  )
  expect(errorsIn(chosen)).toEqual([])
  const returned = lastSnapshot(chosen, 'order.place')
  expect(returned.revision).toBeGreaterThan(parent.revision)

  // The user has not seen what the end of the child made of the order
  const early = await act('pay', 'CONFIRM', { expectedRevision: parent.revision })
  expect(errorsIn(early)).toMatchObject([conflict])
  expect(errorsIn(await act('pay-2', 'CONFIRM', { expectedRevision: returned.revision }))).toEqual(
    [],
  )
})

/** The order with the menu before the user, who chooses from it with the eventId `choose` */
async function openMenu() {
  const server = await openOrder()
  const outputs = await server.act('add', 'ADD_ITEM', {})
  const { revision: expectedRevision } = lastSnapshot(outputs, 'order.place')
  const choose = async () => {
    const { instanceId } = lastSnapshot(outputs, 'menu.browse')
    return server.send(instanceId, { type: 'SELECT', drinkId: 'espresso' }, 'choose')
  }
  return { ...server, choose, expectedRevision }
}

describe('a press on a parent before the end of its child was answered', () => {
  test('follows what that end did to the parent', async () => {
    const { act, choose, expectedRevision, order, shop } = await openMenu()
    await choose()
    const pay = await act('pay', 'CONFIRM', { expectedRevision, pendingEventIds: ['choose'] })
    expect(errorsIn(pay)).toEqual([])
    expect(shop.placed).toHaveLength(1)

    // The same from before the child was opened
    const all = await openMenu()
    await all.choose()
    const later = await all.act('pay', 'CONFIRM', {
      expectedRevision: order.revision,
      pendingEventIds: ['add', 'choose'],
    })
    expect(errorsIn(later)).toEqual([])
  })

  test('is refused when something else came between, or when the parent could not take the end', async () => {
    const changed = await openMenu()
    await changed.choose()
    await changed.send(changed.order.instanceId, { type: 'SET_SIZE', size: 'large' })
    const seen = { expectedRevision: changed.expectedRevision, pendingEventIds: ['choose'] }
    expect(errorsIn(await changed.act('pay', 'CONFIRM', seen))).toMatchObject([conflict])

    const failed = await openMenu()
    failed.shop.addDrink = () => {
      throw new Error('sold out')
    }
    await failed.choose()
    const { expectedRevision } = failed
    const size = await failed.act('size', 'CANCEL', {
      expectedRevision,
      pendingEventIds: ['choose'],
    })
    expect(errorsIn(size)).toMatchObject([conflict])
  })

  test('leaves the event to the child, which took it', async () => {
    const { act, choose } = await openMenu()
    const parent = lastSnapshot(await choose(), 'order.place')
    expect(parent.ackEventIds).toEqual(['add'])
    // For the parent the id is a new one
    const own = await act('choose', 'SET_SIZE', {}, { size: 'large' })
    expect(lastSnapshot(own, 'order.place').context).toMatchObject({ size: 'large' })
  })
})
