import { FlowError } from '@intentflow/core'
import { Hono } from 'hono'
import { describe, expect, test, vi } from 'vitest'
import { createShopClient } from '../shop/client.ts'
import type { OrderInput } from '../shop/order.ts'
import { ShopError } from '../shop/shop-error.ts'
import { createShop, type Shop } from '../shop/shop.ts'
import { createShopApi } from './api.ts'

function openApi(options: Parameters<typeof createShop>[0] = {}) {
  let time = Date.parse('2026-05-04T08:00:00Z')
  const shop = createShop({ now: () => time, paymentDelay: 0, ...options })
  return {
    shop,
    ...connect(shop),
    pass: (seconds: number) => {
      time += seconds * 1000
    },
  }
}

function connect(shop: Shop) {
  const app = new Hono().route('/api', createShopApi(shop))
  const fetch = async (url: string, init?: RequestInit) => app.request(url, init)

  /** What anybody can send, and what comes back */
  async function ask(
    path: string,
    { body, ...init }: Omit<RequestInit, 'body'> & { body?: unknown } = {},
  ) {
    const response = await app.request(`/api${path}`, {
      ...init,
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    })
    return { status: response.status, body: await response.json() }
  }

  const order = (
    changes: Partial<Record<keyof OrderInput, unknown>> = {},
    { key = 'first', customer }: { key?: string; customer?: string } = {},
  ) =>
    ask('/orders', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': key,
        ...(customer && { 'x-demo-user': customer }),
      },
      body: { ...latte, ...changes },
    })

  return {
    ask,
    order,
    clientOf: (customerId?: string) => createShopClient({ url: '', customerId, fetch }),
  }
}

const latte = {
  lines: [{ itemId: 'latte', size: 'large', quantity: 1, extras: ['oat-milk'] }],
  paymentMethodId: 'visa-4242',
  total: 600,
} satisfies OrderInput

const declinedMessage =
  'Mastercard ending 0002 was declined, and nothing was charged. Choose another way to pay and try again.'

const refusedWith = (status: number, code: string, message: string) => ({
  status,
  body: { code, message },
})

describe('what it answers', () => {
  test('GET /customer: who asks, with their ways to pay and what they usually have', async () => {
    const { ask } = openApi()
    expect(await ask('/customer')).toEqual({
      status: 200,
      body: {
        id: 'alex',
        firstName: 'Alex',
        paymentMethods: [
          { id: 'visa-4242', label: 'Visa ending 4242' },
          { id: 'gift-card', label: 'Gift Card' },
          {
            id: 'mastercard-0002',
            label: 'Mastercard ending 0002',
            note: 'This demo card is always declined, so you can see a payment fail.',
          },
        ],
        usualOrder: [
          { itemId: 'cappuccino', size: 'medium', quantity: 1, extras: ['honey'] },
          { itemId: 'croissant', size: 'regular', quantity: 1, extras: [] },
        ],
      },
    })
    const sam = await ask('/customer', { headers: { 'x-demo-user': 'sam' } })
    expect(sam.body).toMatchObject({ id: 'sam', firstName: 'Sam', usualOrder: [] })
  })

  test('POST /orders: the order, at the prices of the menu', async () => {
    const { order } = openApi()
    expect(await order()).toEqual({
      status: 201,
      body: {
        id: '1001',
        status: 'received',
        customerFirstName: 'Alex',
        lines: [
          {
            itemId: 'latte',
            name: 'Latte',
            size: 'large',
            quantity: 1,
            extras: ['oat-milk'],
            amount: 600,
          },
        ],
        total: 600,
        paidWith: 'Visa ending 4242',
        readyAt: '2026-05-04T08:01:30.000Z',
        pickupPlace: 'Friendly Face, 12 Market Street',
      },
    })
  })

  test('GET /orders/latest and /orders/:id: one of their own orders, as it is now', async () => {
    const { ask, order, pass } = openApi()
    await order()
    await order({}, { key: 'second' })
    pass(30)
    expect(await ask('/orders/latest')).toMatchObject({
      status: 200,
      body: { id: '1002', status: 'preparing' },
    })
    expect(await ask('/orders/1001')).toMatchObject({ status: 200, body: { id: '1001' } })
  })

  test('POST /orders/:id/cancellation: the order, and the same again', async () => {
    const { ask, order } = openApi()
    await order()
    const cancel = () => ask('/orders/1001/cancellation', { method: 'POST' })
    const cancelled = await cancel()
    expect(cancelled).toMatchObject({ status: 200, body: { id: '1001', status: 'cancelled' } })
    expect(await cancel()).toEqual(cancelled)
  })
})

describe('what it refuses', () => {
  test('400 without a key', async () => {
    const { ask } = openApi()
    expect(await ask('/orders', { method: 'POST', body: latte })).toEqual({
      status: 400,
      body: { code: 'invalid_request', message: 'An order needs the header Idempotency-Key.' },
    })
  })

  test.each([
    ['no list of lines', { lines: 'latte' }],
    ['an item that is not on the menu', { lines: [{ ...latte.lines[0], itemId: 'frappe' }] }],
    ['a line without extras', { lines: [{ itemId: 'latte', size: 'large', quantity: 1 }] }],
    ['none of a line', { lines: [{ ...latte.lines[0], quantity: 0 }] }],
    ['no total', { total: undefined }],
  ])('400 for a body with %s', async (_what, changes) => {
    expect(await openApi().order(changes)).toEqual({
      status: 400,
      body: { code: 'invalid_request', message: 'The shop cannot read this order.' },
    })
  })

  test('400 for a body that is no JSON', async () => {
    const { ask } = openApi()
    const headers = { 'idempotency-key': 'first' }
    expect(await ask('/orders', { method: 'POST', headers, body: '{' })).toMatchObject({
      status: 400,
      body: { code: 'invalid_request' },
    })
  })

  test('402 for a card that is declined', async () => {
    const { ask, order } = openApi()
    expect(await order({ paymentMethodId: 'mastercard-0002' })).toEqual({
      status: 402,
      body: {
        code: 'declined',
        message: declinedMessage,
        paymentMethodId: 'mastercard-0002',
      },
    })
    expect((await ask('/orders/latest')).status).toBe(404)
  })

  test('403 for a customer that it does not know', async () => {
    const { ask, order } = openApi()
    const refusal = {
      status: 403,
      body: { code: 'unknown_customer', message: 'The shop does not know this customer.' },
    }
    const headers = { 'x-demo-user': 'mallory' }
    expect(await order({}, { customer: 'mallory' })).toEqual(refusal)
    expect(await ask('/customer', { headers })).toEqual(refusal)
    expect(await ask('/orders/latest', { headers })).toEqual(refusal)
    expect(await ask('/orders/1001/cancellation', { method: 'POST', headers })).toEqual(refusal)
  })

  test("404 for an order that is not there, and somebody else's order is not found", async () => {
    const { ask, order } = openApi()
    expect(await ask('/orders/latest')).toEqual(
      refusedWith(404, 'not_found', 'You have not ordered anything yet.'),
    )
    expect(await ask('/orders/1001')).toEqual(
      refusedWith(404, 'not_found', 'You have no order 1001.'),
    )
    expect(await ask('/nowhere')).toEqual(
      refusedWith(404, 'not_found', 'The shop has nothing at this address.'),
    )

    await order({ paymentMethodId: 'amex-1005' }, { customer: 'sam' })
    expect(await ask('/orders/latest')).toEqual(
      refusedWith(404, 'not_found', 'You have not ordered anything yet.'),
    )
    expect(await ask('/orders/1001')).toEqual(
      refusedWith(404, 'not_found', 'You have no order 1001.'),
    )
    expect(await ask('/orders/1001/cancellation', { method: 'POST' })).toEqual(
      refusedWith(404, 'not_found', 'You have no order 1001.'),
    )
    const sam = { headers: { 'x-demo-user': 'sam' } }
    expect((await ask('/orders/1001', sam)).body).toMatchObject({ status: 'received' })
  })

  test('409: a wrong total answers with the lines and the prices of now', async () => {
    const lines = [{ itemId: 'cappuccino', size: 'medium', quantity: 1, extras: ['extra-shot'] }]
    expect(await openApi().order({ lines, total: 500 })).toEqual({
      status: 409,
      body: {
        code: 'total_changed',
        message: 'The prices have changed, and the order now costs $5.50. Please look at it again.',
        lines: [
          {
            itemId: 'cappuccino',
            name: 'Cappuccino',
            size: 'medium',
            quantity: 1,
            extras: [{ id: 'extra-shot', price: 100 }],
            sizes: [
              { size: 'small', price: 400 },
              { size: 'medium', price: 450 },
              { size: 'large', price: 500 },
            ],
          },
        ],
      },
    })
  })

  test('a wrong total charges nothing', async () => {
    const { ask, order } = openApi()
    // The card would be declined, so it was not asked
    const refused = await order({ total: 1, paymentMethodId: 'mastercard-0002' })
    expect(refused).toMatchObject({ status: 409, body: { code: 'total_changed' } })
    expect((await ask('/orders/latest')).status).toBe(404)
  })

  test('409 for an order that is too far along, with the reason', async () => {
    const { ask, order, pass } = openApi()
    await order()
    const cancel = () => ask('/orders/1001/cancellation', { method: 'POST' })
    pass(90)
    expect(await cancel()).toEqual(
      refusedWith(
        409,
        'not_cancellable',
        'Order 1001 is ready for pickup, so it can no longer be cancelled.',
      ),
    )
    pass(300)
    expect(await cancel()).toEqual(
      refusedWith(
        409,
        'not_cancellable',
        'Order 1001 was already picked up, so it can no longer be cancelled.',
      ),
    )
  })

  const line = latte.lines[0]
  test.each([
    ['an empty order', { lines: [] }, 'There is nothing in this order.'],
    [
      'more than 10 of a line',
      { lines: [{ ...line, quantity: 11 }] },
      'We make at most 10 of one item at a time.',
    ],
    [
      'an extra on a pastry',
      { lines: [{ itemId: 'croissant', size: 'regular', quantity: 1, extras: ['honey'] }] },
      'Extras go into drinks, so a Butter Croissant comes without honey.',
    ],
    [
      'an extra twice',
      { lines: [{ ...line, extras: ['honey', 'honey'] }] },
      'Each extra goes into a drink at most once.',
    ],
    ['no way to pay', { paymentMethodId: '' }, 'Please choose how to pay.'],
    ["somebody else's way to pay", { paymentMethodId: 'amex-1005' }, 'Please choose how to pay.'],
  ])('422 for %s', async (_what, changes, message) => {
    expect(await openApi().order(changes)).toEqual({
      status: 422,
      body: { code: 'invalid_order', message },
    })
  })
})

describe('a key', () => {
  test('gives the same order, also when the card would be declined now', async () => {
    const { ask, order } = openApi()
    const first = await order()
    expect(first.status).toBe(201)
    expect(await order()).toEqual(first)
    expect(await order({ paymentMethodId: 'mastercard-0002', total: 1 })).toEqual(first)
    // It is looked up before anything else is
    const headers = { 'idempotency-key': 'first' }
    expect(await ask('/orders', { method: 'POST', headers, body: '{' })).toEqual(first)
    expect(await order({}, { key: 'second' })).toMatchObject({ body: { id: '1002' } })
  })

  test('gives one order for two requests at once', async () => {
    const { ask, order } = openApi({ paymentDelay: 20 })
    const [first, second] = await Promise.all([order(), order()])
    expect(second).toEqual(first)
    expect((await ask('/orders/1002')).status).toBe(404)
  })

  test.each([
    ['declined', { paymentMethodId: 'mastercard-0002' }],
    ['total_changed', { total: 1 }],
    ['invalid_order', { lines: [] }],
  ])(
    'gives the same refusal %s, and the key of the second try gives the order',
    async (code, changes) => {
      const { order } = openApi()
      const refused = await order(changes)
      expect(refused.body).toMatchObject({ code })
      expect(await order()).toEqual(refused)
      expect((await order({}, { key: 'second' })).status).toBe(201)
    },
  )

  test('keeps no 400 and no 403', async () => {
    const { order } = openApi()
    expect((await order({ lines: 'latte' })).status).toBe(400)
    expect((await order({}, { customer: 'mallory' })).status).toBe(403)
    expect((await order()).status).toBe(201)
  })

  test('is each customer’s own: two customers with one key get two orders', async () => {
    const { order } = openApi()
    expect((await order()).body).toMatchObject({ id: '1001', customerFirstName: 'Alex' })
    const sam = await order({ paymentMethodId: 'amex-1005' }, { customer: 'sam' })
    expect(sam.body).toMatchObject({ id: '1002', customerFirstName: 'Sam' })
  })

  test('a fault is not kept', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    let isBroken = true
    const { order } = openApi({
      now() {
        if (isBroken) throw new Error('The clock has stopped')
        return 0
      },
    })
    expect(await order()).toEqual({
      status: 500,
      body: { message: 'Something went wrong in the shop. Please try again.' },
    })
    expect(report).toHaveBeenCalledOnce()
    isBroken = false
    expect(await order()).toMatchObject({ status: 201, body: { id: '1001' } })
    report.mockRestore()
  })
})

describe('the client of the shop', () => {
  test('asks as the customer it was made for, and as Alex without one', async () => {
    const { clientOf } = openApi()
    expect((await clientOf().getCustomer()).firstName).toBe('Alex')
    expect((await clientOf('sam').getCustomer()).firstName).toBe('Sam')
  })

  test('places, finds and cancels an order', async () => {
    const client = openApi().clientOf()
    expect(await client.findOrder()).toBeUndefined()
    const order = await client.placeOrder(latte, { idempotencyKey: 'first' })
    expect(order.id).toBe('1001')
    expect(await client.findOrder()).toEqual(order)
    expect(await client.findOrder('1001')).toEqual(order)
    expect(await client.findOrder('../customer')).toBeUndefined()
    expect(await client.cancelOrder('1001')).toMatchObject({ status: 'cancelled' })
  })

  test('throws a refusal with its code, its words and the lines of a changed price', async () => {
    const client = openApi().clientOf()
    const refusal = await client
      .placeOrder({ ...latte, total: 1 }, { idempotencyKey: 'first' })
      .catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(ShopError)
    expect(refusal).toMatchObject({
      code: 'total_changed',
      message: 'The prices have changed, and the order now costs $6.00. Please look at it again.',
      lines: [{ itemId: 'latte', extras: [{ id: 'oat-milk', price: 75 }] }],
    })
    await expect(client.cancelOrder('1009')).rejects.toMatchObject({ code: 'not_found' })
    await expect(openApi().clientOf('mallory').findOrder()).rejects.toMatchObject({
      code: 'unknown_customer',
    })
  })

  test.each([
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a page of a proxy', async () => new Response('<p>Bad Gateway', { status: 502 })],
    ['an answer of another form', async () => Response.json({ hello: 'there' })],
    ['a request that took too long', async () => new Response('', { status: 408 })],
  ])('takes %s for a shop that cannot be reached', async (_what, fetch) => {
    const failure = await createShopClient({ url: '', fetch })
      .findOrder()
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(FlowError)
    expect(failure).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'The shop cannot be reached. Please try again.',
      cause: expect.any(Error),
    })
  })

  test.each([
    [401, 'PERMISSION_DENIED', 'The shop does not let you do this.'],
    [403, 'PERMISSION_DENIED', 'The shop does not let you do this.'],
    [413, 'INVALID_PAYLOAD', 'The shop does not take this request.'],
    [418, 'INVALID_PAYLOAD', 'The shop does not take this request.'],
    [429, 'RATE_LIMITED', 'The shop has too much to do right now. Please try again in a minute.'],
  ])('takes a %i that is not the shop’s own for a refusal', async (status, code, message) => {
    for (const answer of [
      () => new Response('Nope', { status }),
      () => Response.json({}, { status }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop
      const failure = await createShopClient({ url: '', fetch: async () => answer() })
        .placeOrder(latte, { idempotencyKey: 'first' })
        .catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(FlowError)
      expect(failure).toMatchObject({ code, message })
    }
  })
})
