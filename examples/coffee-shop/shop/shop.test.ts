import { expect, test } from 'vitest'
import type { ShopError } from './shop-error.ts'
import { createShop, type PlaceOrderInput } from './shop.ts'

function openShop() {
  let time = Date.parse('2026-05-04T08:00:00Z')
  const shop = createShop({ now: () => time, paymentDelay: 0 })
  const input: PlaceOrderInput = {
    customerId: 'alex',
    lines: [
      { itemId: 'latte', size: 'large', quantity: 2, extras: [] },
      { itemId: 'croissant', size: 'regular', quantity: 1, extras: [] },
    ],
    paymentMethodId: 'visa-4242',
    total: 1425,
    idempotencyKey: 'first',
  }
  const pass = (seconds: number) => {
    time += seconds * 1000
  }
  return { shop, input, pass }
}

test('an order is charged at the prices of the menu', async () => {
  const { shop, input } = openShop()
  expect(await shop.placeOrder(input)).toMatchObject({
    id: '1001',
    status: 'received',
    customerFirstName: 'Alex',
    lines: [
      { name: 'Latte', amount: 1050 },
      { name: 'Butter Croissant', amount: 375 },
    ],
    total: 1425,
    paidWith: 'Visa ending 4242',
    readyAt: '2026-05-04T08:01:30.000Z',
  })
})

test('an order has the name of whoever placed it', async () => {
  const { shop, input } = openShop()
  await shop.placeOrder({ ...input, customerId: 'sam', paymentMethodId: 'amex-1005' })
  expect(shop.findOrder('sam')?.customerFirstName).toBe('Sam')
  expect(shop.cancelOrder('sam', '1001').customerFirstName).toBe('Sam')
})

test('the same idempotency key gives the same order, and another key a new one', async () => {
  const { shop, input } = openShop()
  const [first, repeated] = await Promise.all([shop.placeOrder(input), shop.placeOrder(input)])
  expect(repeated).toEqual(first)
  expect((await shop.placeOrder({ ...input, idempotencyKey: 'second' })).id).toBe('1002')
})

test('the numbers of the orders start where the shop is told to', async () => {
  const shop = createShop({ paymentDelay: 0, firstNumber: 4711 })
  const { input } = openShop()
  expect((await shop.placeOrder(input)).id).toBe('4711')
  expect((await shop.placeOrder({ ...input, idempotencyKey: 'second' })).id).toBe('4712')
})

test('an order moves on with time', async () => {
  const { shop, input, pass } = openShop()
  await shop.placeOrder(input)
  const status = () => shop.findOrder('alex')?.status
  expect(status()).toBe('received')
  pass(30)
  expect(status()).toBe('preparing')
  pass(60)
  expect(status()).toBe('ready')
  pass(210)
  expect(status()).toBe('picked_up')
})

test('an order can be cancelled until it is ready', async () => {
  const { shop, input, pass } = openShop()
  await shop.placeOrder(input)
  await shop.placeOrder({ ...input, idempotencyKey: 'second' })
  pass(45)
  expect(shop.cancelOrder('alex', '1001').status).toBe('cancelled')
  expect(shop.cancelOrder('alex', '1001')).toMatchObject({ id: '1001', status: 'cancelled' })
  pass(45)
  expect(() => shop.cancelOrder('alex', '1002')).toThrow('ready for pickup')
  pass(300)
  expect(() => shop.cancelOrder('alex', '1002')).toThrow('already picked up')
})

test('one card is always declined, and leaves no order', async () => {
  const { shop, input } = openShop()
  const declined = shop.placeOrder({ ...input, paymentMethodId: 'mastercard-0002' })
  await expect(declined).rejects.toThrow('Mastercard ending 0002 was declined')
  expect(shop.findOrder('alex')).toBeUndefined()
})

test('an order without items, a card or a customer is refused', async () => {
  const { shop, input } = openShop()
  const refusal = (changes: Partial<PlaceOrderInput>, idempotencyKey: string) =>
    shop
      .placeOrder({ ...input, ...changes, idempotencyKey })
      .catch((error: ShopError) => error.message)
  expect(await refusal({ lines: [] }, 'a')).toBe('There is nothing in this order.')
  expect(await refusal({ paymentMethodId: 'amex-1005' }, 'b')).toBe('Please choose how to pay.')
  expect(await refusal({ customerId: 'nobody' }, 'c')).toBe('Please sign in to order.')
})

test("a customer sees only the customer's own orders", async () => {
  const { shop, input } = openShop()
  await shop.placeOrder(input)
  expect(shop.findOrder('sam')).toBeUndefined()
  expect(shop.findOrder('sam', '1001')).toBeUndefined()
  expect(() => shop.cancelOrder('sam', '1001')).toThrow('You have no order 1001.')
})
