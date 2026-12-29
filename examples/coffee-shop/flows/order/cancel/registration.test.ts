import { expect, test } from 'vitest'
import { openCoffeeShop } from '../../../server/testing.ts'

async function openOrdered() {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('order.place', { lines: [{ item: 'chai' }] })
  await shop.send(instanceId, 'CONFIRM')
  return shop
}

test('cancels the latest order after asking', async () => {
  const { open, send, shop } = await openOrdered()
  const question = await open('order.cancel')
  expect(question).toMatchObject({
    state: 'confirming',
    displayMode: 'modal',
    props: { order: { customerFirstName: 'Alex' } },
  })
  expect(shop.findOrder('alex')?.status).toBe('received')
  expect((await send(question.instanceId, 'CONFIRM')).state).toBe('cancelled')
  expect(shop.findOrder('alex')?.status).toBe('cancelled')
})

test('keeping the order changes nothing', async () => {
  const { open, send, shop } = await openOrdered()
  const { instanceId } = await open('order.cancel')
  expect((await send(instanceId, 'KEEP')).state).toBe('kept')
  expect(shop.findOrder('alex')?.status).toBe('received')
})

test('an order that became ready while the question was open is not cancelled', async () => {
  const { open, send, shop, pass } = await openOrdered()
  const { instanceId } = await open('order.cancel', { orderId: '1001' })
  pass(90)
  expect(await send(instanceId, 'CONFIRM')).toMatchObject({
    state: 'refused',
    status: 'active',
    events: ['KEEP'],
    context: { refusal: 'Order 1001 is ready for pickup, so it can no longer be cancelled.' },
  })
  expect(shop.findOrder('alex')?.status).toBe('ready')
})

test('a second press after a lost answer finds the order cancelled', async () => {
  const { client, open, send, network, errorOf } = await openOrdered()
  const { instanceId } = await open('order.cancel')
  network.current = async (_request, answer) => {
    await answer()
    throw new TypeError('Failed to fetch')
  }
  expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
  expect(errorOf(instanceId)).toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  network.current = (_request, answer) => answer()
  expect((await send(instanceId, 'CONFIRM')).state).toBe('cancelled')
})

test('an order that was cancelled elsewhere while the question was open answers it', async () => {
  const { client, open, get, shop, errorOf, network } = await openOrdered()
  const { instanceId } = await open('order.cancel')
  network.current = () => Promise.reject(new TypeError('Failed to fetch'))
  await client.send(instanceId, 'CONFIRM')
  await client.refresh({ record: 'order', id: '1001' })
  expect(errorOf(instanceId)).toBeDefined()

  network.current = (_request, answer) => answer()
  shop.cancelOrder('alex', '1001')
  await client.refresh({ record: 'order', id: '1001' })
  expect(get(instanceId)).toMatchObject({ state: 'cancelled', status: 'done' })
  expect(errorOf(instanceId)).toBeUndefined()
})

test('so does one that became ready, and one that is being made does not', async () => {
  const { client, open, get, pass } = await openOrdered()
  const { instanceId } = await open('order.cancel')
  pass(40)
  await client.refresh({ record: 'order', id: '1001' })
  expect(get(instanceId)).toMatchObject({
    state: 'confirming',
    props: { order: { status: 'preparing' } },
  })
  pass(60)
  await client.refresh({ record: 'order', id: '1001' })
  expect(get(instanceId)).toMatchObject({
    state: 'refused',
    context: { refusal: 'Order 1001 is ready for pickup, so it can no longer be cancelled.' },
  })
})

test.each([
  [90, 'Order 1001 is ready for pickup, so it can no longer be cancelled.'],
  [400, 'Order 1001 was already picked up, so it can no longer be cancelled.'],
])('the question does not open after %i seconds', async (seconds, message) => {
  const { client, pass, errorOf } = await openOrdered()
  pass(seconds)
  await client.invoke('order.cancel')
  expect(errorOf()).toMatchObject({
    code: 'HYDRATION_FAILED',
    message,
    recovery: [{ intentId: 'order.track' }],
  })
})

test('the question does not open for an order that is cancelled already', async () => {
  const { client, shop, errorOf } = await openOrdered()
  shop.cancelOrder('alex', '1001')
  await client.invoke('order.cancel')
  expect(errorOf()).toMatchObject({ message: 'Order 1001 is already cancelled.' })
})
