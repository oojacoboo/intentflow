import { expect, test } from 'vitest'
import { errorsIn, lastSnapshot, openCoffeeShop, snapshots } from '../../../server/testing.ts'

async function openTracking() {
  const shop = openCoffeeShop()
  const order = lastSnapshot(
    await shop.invoke('order.place', {
      lines: [{ item: 'mocha', quantity: 2 }, { item: 'croissant' }],
    }),
  )
  await shop.send(order.instanceId, 'CONFIRM')
  const tracking = lastSnapshot(await shop.invoke('order.track'))
  return { ...shop, tracking, instanceId: tracking.instanceId }
}

test('shows the latest order when none is named', async () => {
  const { tracking } = await openTracking()
  expect(tracking).toMatchObject({
    state: 'following',
    events: ['REFRESH', 'CANCEL_ORDER'],
    props: { order: { id: '1001', status: 'received', customerFirstName: 'Alex', total: 1425 } },
  })
})

test('without any order it offers to place one', async () => {
  const { invoke } = openCoffeeShop()
  expect(errorsIn(await invoke('order.track'))).toMatchObject([
    {
      message: 'You have not ordered anything yet.',
      recovery: [{ type: 'invoke', intentId: 'order.place' }],
    },
  ])
})

test("another customer's order does not exist", async () => {
  const { invoke } = await openTracking()
  expect(
    errorsIn(await invoke('order.track', { orderId: '1001' }, { userId: 'sam' })),
  ).toMatchObject([{ message: 'You have no order 1001.' }])
})

test('a refresh shows how far the order is, until it is picked up', async () => {
  const { instanceId, send, pass } = await openTracking()
  pass(90)
  expect(lastSnapshot(await send(instanceId, 'REFRESH'))).toMatchObject({
    state: 'following',
    // Too late to cancel
    events: ['REFRESH'],
    props: { order: { status: 'ready' } },
  })
  pass(300)
  expect(lastSnapshot(await send(instanceId, 'REFRESH'))).toMatchObject({
    status: 'done',
    output: { status: 'picked_up' },
    followUp: {
      label: 'Order Again',
      entities: {
        lines: [
          { item: 'mocha', size: 'medium', quantity: 2 },
          { item: 'croissant', quantity: 1 },
        ],
      },
    },
  })
})

test('cancelling opens the question and then shows the order as cancelled', async () => {
  const { instanceId, send } = await openTracking()
  const question = lastSnapshot(await send(instanceId, 'CANCEL_ORDER'), 'order.cancel')
  expect(question).toMatchObject({ displayMode: 'modal', parentInstanceId: instanceId })
  const outputs = await send(question.instanceId, 'CONFIRM')
  expect(lastSnapshot(outputs, 'order.track')).toMatchObject({
    state: 'finished',
    props: { order: { status: 'cancelled' } },
  })
})

test('keeping the order goes back to following it, with its status at that moment', async () => {
  const { instanceId, send, pass } = await openTracking()
  const question = lastSnapshot(await send(instanceId, 'CANCEL_ORDER'), 'order.cancel')
  pass(40)
  expect(lastSnapshot(await send(question.instanceId, 'KEEP'), 'order.track')).toMatchObject({
    state: 'following',
    props: { order: { status: 'preparing' } },
  })
})

test('an order that became ready in the meantime is shown as ready instead', async () => {
  const { instanceId, send, pass } = await openTracking()
  pass(100)
  const outputs = await send(instanceId, 'CANCEL_ORDER')
  expect(errorsIn(outputs)).toMatchObject([
    { instanceId, message: 'Order 1001 is ready for pickup, so it can no longer be cancelled.' },
  ])
  expect(lastSnapshot(outputs, 'order.track')).toMatchObject({
    state: 'following',
    props: { order: { status: 'ready' } },
  })
})

test('Order Again opens an order with every line', async () => {
  const { instanceId, send, pass, invoke } = await openTracking()
  pass(400)
  const { followUp } = lastSnapshot(await send(instanceId, 'REFRESH'))
  const again = lastSnapshot(await invoke(followUp!.intentId, followUp!.entities))
  expect(again.context).toMatchObject({
    lines: [
      { itemId: 'mocha', size: 'medium', quantity: 2 },
      { itemId: 'croissant', size: 'regular', quantity: 1 },
    ],
    notice: null,
  })
})

test('an order is tracked in one place, and another order beside it', async () => {
  const { tracking, invoke, send } = await openTracking()
  const again = await invoke('order.track', { orderId: '1001' })
  expect(snapshots(again)).toMatchObject([
    { instanceId: tracking.instanceId, status: 'dismissed', dismissReason: 'replaced' },
    { status: 'active', props: { order: { id: '1001' } } },
  ])
  const order = lastSnapshot(await invoke('order.place', { lines: [{ item: 'chai' }] }))
  await send(order.instanceId, 'CONFIRM')
  expect(snapshots(await invoke('order.track'))).toMatchObject([
    { status: 'active', props: { order: { id: '1002' } } },
  ])
})
