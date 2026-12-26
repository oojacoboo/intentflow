import { expect, test } from 'vitest'
import { errorsIn, lastSnapshot, openCoffeeShop } from '../../../server/testing.ts'

async function openOrdered() {
  const shop = openCoffeeShop()
  const order = lastSnapshot(await shop.invoke('order.place', { lines: [{ item: 'chai' }] }))
  await shop.send(order.instanceId, 'CONFIRM')
  return shop
}

test('cancels the latest order after asking', async () => {
  const { invoke, send, shop } = await openOrdered()
  const question = lastSnapshot(await invoke('order.cancel'))
  expect(question).toMatchObject({
    state: 'confirming',
    displayMode: 'modal',
    props: { order: { customerFirstName: 'Alex' } },
  })
  expect(shop.findOrder('alex')?.status).toBe('received')
  expect(lastSnapshot(await send(question.instanceId, 'CONFIRM')).state).toBe('cancelled')
  expect(shop.findOrder('alex')?.status).toBe('cancelled')
})

test('keeping the order changes nothing', async () => {
  const { invoke, send, shop } = await openOrdered()
  const { instanceId } = lastSnapshot(await invoke('order.cancel'))
  expect(lastSnapshot(await send(instanceId, 'KEEP')).state).toBe('kept')
  expect(shop.findOrder('alex')?.status).toBe('received')
})

test('an order that became ready while the question was open is not cancelled', async () => {
  const { invoke, send, shop, pass } = await openOrdered()
  const { instanceId } = lastSnapshot(await invoke('order.cancel', { orderId: '1001' }))
  pass(90)
  expect(lastSnapshot(await send(instanceId, 'CONFIRM'))).toMatchObject({
    state: 'refused',
    status: 'active',
    events: ['KEEP'],
    context: { refusal: 'Order 1001 is ready for pickup, so it can no longer be cancelled.' },
  })
  expect(shop.findOrder('alex')?.status).toBe('ready')
})

test('the question does not open for an order that is ready', async () => {
  const { invoke, pass } = await openOrdered()
  pass(90)
  expect(errorsIn(await invoke('order.cancel'))).toMatchObject([
    { code: 'HYDRATION_FAILED', recovery: [{ intentId: 'order.track' }] },
  ])
})
