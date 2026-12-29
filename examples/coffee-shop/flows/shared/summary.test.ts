import type { FlowSnapshot } from '@intentflow/core'
import { expect, test } from 'vitest'
import { openCoffeeShop } from '../../server/testing.ts'
import type { OrderStatus } from '../../shop/order.ts'
import { orderWith } from '../order/order.test.fixture.ts'
import { summaryOf } from './summary.ts'

const latte = { item: 'latte', size: 'large', extras: ['honey'] }

async function openOrder(lines: object[] = [latte]) {
  const page = openCoffeeShop()
  const { instanceId } = await page.open('order.place', { lines })
  return { ...page, instanceId, summary: () => summaryOf(page.get(instanceId)!) }
}

test('an order that is open says what is in it, and that it is not placed', async () => {
  const { summary } = await openOrder()
  expect(summary()).toEqual({
    title: 'Your Order',
    line: '1 × Latte, large, with honey. $5.25. Not placed yet.',
  })
})

test('an order of several lines names them all', async () => {
  const { summary } = await openOrder([latte, { item: 'croissant', quantity: 2 }])
  expect(summary().line).toBe(
    '1 × Latte, large, with honey; 2 × Butter Croissant. $12.75. Not placed yet.',
  )
})

test('an order that waits for an item from the menu says the same', async () => {
  const { send, instanceId, summary } = await openOrder()
  await send(instanceId, 'ADD_ITEM')
  expect(summary().line).toBe('1 × Latte, large, with honey. $5.25. Not placed yet.')
})

test('an empty order says so', async () => {
  const { summary } = await openOrder([])
  expect(summary()).toEqual({ title: 'Your Order', line: 'Nothing in it yet.' })
})

test('an order that is being paid says so', async () => {
  const { client, instanceId, summary } = await openOrder()
  const sent = client.send(instanceId, 'CONFIRM')
  expect(summary()).toEqual({ title: 'Your Order', line: 'Placing the order.' })
  await sent
})

test('a declined order has a problem', async () => {
  const { get, send, instanceId, summary } = await openOrder()
  const { paymentMethods } = get(instanceId)!.props as {
    paymentMethods: { id: string; label: string }[]
  }
  const { id } = paymentMethods.find(({ label }) => label.startsWith('Mastercard'))!
  await send(instanceId, { type: 'SELECT_PAYMENT', id })
  await send(instanceId, 'CONFIRM')
  expect(summary()).toEqual({
    title: 'Your Order',
    line: 'The payment did not go through. Not placed yet.',
    hasProblem: true,
  })
})

test('an order that is placed has its number', async () => {
  const { send, instanceId, summary } = await openOrder()
  await send(instanceId, 'CONFIRM')
  expect(summary()).toEqual({
    title: 'Order 1001 Was Placed',
    line: '1 × Latte, large, with honey. $5.25.',
  })
})

/** The strip of an order that was placed, with the status that the shop has of it */
const placed = (receipt: object, status?: OrderStatus) =>
  summaryOf({
    intentId: 'order.place',
    props: { order: status && orderWith(status) },
    state: 'confirmed',
    context: { lines: [], receipt },
  } as unknown as FlowSnapshot)

const { id: orderId, ...order } = orderWith('received')
const orderReceipt = { orderId, ...order }

test('a placed order says what the shop took, not what the card had', () => {
  const receipt = {
    orderId: '1001',
    lines: [{ name: 'Mocha', size: 'small', quantity: 2, extras: [] }],
    total: 950,
  }
  expect(placed(receipt)).toEqual({
    title: 'Order 1001 Was Placed',
    line: '2 × Mocha, small. $9.50.',
  })
})

test.each(['received', 'preparing', 'ready', 'picked_up'] as const)(
  'an order that is %s was placed',
  (status) => {
    expect(placed(orderReceipt, status)).toEqual({
      title: 'Order 1001 Was Placed',
      line: '2 × Latte, large. $10.50.',
    })
  },
)

test('a cancelled order says so, and where the money goes', () => {
  expect(placed(orderReceipt, 'cancelled')).toEqual({
    title: 'Order 1001 Was Cancelled',
    line: '$10.50 goes back to Visa ending 4242.',
  })
})

const cancellation = (state: string, refusal: string | null = null) =>
  summaryOf({
    intentId: 'order.cancel',
    title: 'Cancel Order',
    props: { order: orderWith('received') },
    context: { refusal },
    state,
  } as unknown as FlowSnapshot)

test.each([
  ['confirming', 'Cancel Order 1001?', 'Not cancelled.'],
  ['cancelling', 'Cancel Order 1001?', 'Cancelling the order.'],
  ['kept', 'Cancel Order 1001?', 'You kept it.'],
  ['cancelled', 'Order 1001 Is Cancelled', '$10.50 goes back to Visa ending 4242.'],
])('a cancellation that is %s says what became of the order', (state, title, line) => {
  expect(cancellation(state)).toEqual({ title, line })
})

test('a cancellation that came too late has a problem', () => {
  const reason = 'Order 1001 is ready for pickup, so it can no longer be cancelled.'
  expect(cancellation('refused', reason)).toEqual({
    title: 'Too Late to Cancel Order 1001',
    line: reason,
    hasProblem: true,
  })
})

test('the menu and the tracker have their title and no line', async () => {
  const { send, instanceId, open } = await openOrder()
  await send(instanceId, 'CONFIRM')
  expect(summaryOf(await open('menu.browse'))).toEqual({ title: 'Menu' })
  expect(summaryOf(await open('order.track'))).toEqual({ title: 'Track Order' })
})
