import { expect, test } from 'vitest'
import { openCoffeeShop, openPage } from '../../../server/testing.ts'

async function openTracking() {
  const shop = openCoffeeShop()
  const { instanceId: orderId } = await shop.open('order.place', {
    lines: [{ item: 'mocha', quantity: 2, extras: ['honey'] }, { item: 'croissant' }],
  })
  await shop.send(orderId, 'CONFIRM')
  const tracking = await shop.open('order.track')
  const { instanceId } = tracking
  const send = (event: Parameters<typeof shop.send>[1]) => shop.send(instanceId, event)
  return { ...shop, tracking, instanceId, send, sendTo: shop.send }
}

test('shows the latest order when none is named', async () => {
  const { tracking } = await openTracking()
  expect(tracking).toMatchObject({
    state: 'following',
    collapseOn: 'never',
    events: ['REFRESH', 'CANCEL_ORDER'],
    props: { order: { id: '1001', status: 'received', customerFirstName: 'Alex', total: 1425 } },
  })
})

test('without any order it offers to place one', async () => {
  const { client, errorOf } = openCoffeeShop()
  await client.invoke('order.track')
  expect(errorOf()).toMatchObject({
    code: 'HYDRATION_FAILED',
    message: 'You have not ordered anything yet.',
    recovery: [{ type: 'invoke', intentId: 'order.place' }],
  })
})

test("another customer's order does not exist", async () => {
  const sam = openPage(await openTracking(), { customerId: 'sam' })
  await sam.client.invoke('order.track', { orderId: '1001' })
  expect(sam.errorOf()).toMatchObject({ message: 'You have no order 1001.' })
})

test('a refresh shows how far the order is, until it is picked up', async () => {
  const { send, pass } = await openTracking()
  pass(90)
  expect(await send('REFRESH')).toMatchObject({
    state: 'following',
    // Too late to cancel
    events: ['REFRESH'],
    props: { order: { status: 'ready' } },
  })
  pass(300)
  expect(await send('REFRESH')).toMatchObject({
    status: 'done',
    output: { status: 'picked_up' },
    followUp: {
      label: 'Order Again',
      entities: {
        lines: [
          { item: 'mocha', size: 'medium', quantity: 2, extras: ['honey'] },
          { item: 'croissant', quantity: 1 },
        ],
      },
    },
  })
})

test('a refresh that does not reach the shop leaves the tracker as it was', async () => {
  const { client, instanceId, network, errorOf, get } = await openTracking()
  network.current = () => Promise.reject(new TypeError('Failed to fetch'))
  expect(await client.send(instanceId, 'REFRESH')).toBe(false)
  expect(errorOf(instanceId)).toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  expect(get(instanceId)).toMatchObject({ state: 'following', events: ['REFRESH', 'CANCEL_ORDER'] })
})

test('cancelling opens the question and then shows the order as cancelled', async () => {
  const { instanceId, send, sendTo, flow, get } = await openTracking()
  await send('CANCEL_ORDER')
  const question = flow('order.cancel')
  expect(question).toMatchObject({ displayMode: 'modal', parentInstanceId: instanceId })
  await sendTo(question.instanceId, 'CONFIRM')
  expect(get(instanceId)).toMatchObject({
    state: 'finished',
    props: { order: { status: 'cancelled' } },
  })
})

test('a cancellation beside it ends the tracker too', async () => {
  const { instanceId, open, sendTo, get } = await openTracking()
  const question = await open('order.cancel')
  expect(question.parentInstanceId).toBeUndefined()
  await sendTo(question.instanceId, 'CONFIRM')
  await expect
    .poll(() => get(instanceId))
    .toMatchObject({
      state: 'finished',
      output: { status: 'cancelled' },
      props: { order: { status: 'cancelled' } },
    })
})

test('keeping the order goes back to following it, with its status at that moment', async () => {
  const { instanceId, send, sendTo, flow, get, pass } = await openTracking()
  await send('CANCEL_ORDER')
  pass(40)
  await sendTo(flow('order.cancel').instanceId, 'KEEP')
  expect(get(instanceId)).toMatchObject({
    state: 'following',
    props: { order: { status: 'preparing' } },
  })
})

test('an order that became ready in the meantime is shown as ready instead', async () => {
  const { instanceId, send, errorOf, client, get, pass } = await openTracking()
  pass(100)
  await send('CANCEL_ORDER')
  expect(errorOf(instanceId)).toMatchObject({
    message: 'Order 1001 is ready for pickup, so it can no longer be cancelled.',
  })
  expect(client.getState().flows.some(({ intentId }) => intentId === 'order.cancel')).toBe(false)
  expect(get(instanceId)).toMatchObject({
    state: 'following',
    props: { order: { status: 'ready' } },
  })
})

test('Order Again opens an order with every line and the same extras', async () => {
  const { open, send, pass } = await openTracking()
  pass(400)
  const { followUp } = await send('REFRESH')
  const again = await open(followUp!.intentId, followUp!.entities)
  expect(again.context).toMatchObject({
    lines: [
      { itemId: 'mocha', size: 'medium', quantity: 2, extras: [{ id: 'honey', price: 0 }] },
      { itemId: 'croissant', size: 'regular', quantity: 1, extras: [] },
    ],
    notice: null,
  })
})

test('an order is tracked in one place, and another order beside it', async () => {
  const { client, tracking, open, sendTo } = await openTracking()
  const trackers = () =>
    client.getState().flows.filter(({ intentId }) => intentId === 'order.track')
  const again = await open('order.track', { orderId: '1001' })
  expect(again.instanceId).not.toBe(tracking.instanceId)
  expect(trackers()).toMatchObject([{ instanceId: again.instanceId }])
  const order = await open('order.place', { lines: [{ item: 'chai' }] })
  await sendTo(order.instanceId, 'CONFIRM')
  await open('order.track')
  expect(trackers()).toMatchObject([
    { props: { order: { id: '1001' } } },
    { props: { order: { id: '1002' } } },
  ])
})
