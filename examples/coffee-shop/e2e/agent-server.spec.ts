import { expect, test } from './coffee-shop.ts'

const latte = {
  lines: [{ itemId: 'latte', size: 'large', quantity: 1, extras: [] }],
  paymentMethodId: 'visa-4242',
  total: 525,
}
const placeOrder = (key: string, customer = 'alex') => ({
  headers: { 'idempotency-key': key, 'x-demo-user': customer },
  data: latte,
})

test('without /agent the shop works with keywords', async ({ shop, page, request }) => {
  expect((await request.post('agent', { data: {} })).status()).toBe(404)
  const requests = shop.watchRequests()
  await expect(page.getByRole('main').getByText(/^Answered by keywords/)).toBeVisible()
  await shop.order()
  // The last one is the order as the shop has it, for the card
  await expect
    .poll(() => requests)
    .toEqual([
      'GET /api/customer',
      'POST /api/orders',
      expect.stringMatching(/^GET \/api\/orders\/\d+$/),
    ])
})

test('the API takes a total that is right, once for each key', async ({ request }) => {
  const key = crypto.randomUUID()
  const wrong = await request.post('api/orders', {
    ...placeOrder(crypto.randomUUID()),
    data: { ...latte, total: 1 },
  })
  expect(wrong.status()).toBe(409)
  expect(await wrong.json()).toMatchObject({ code: 'total_changed' })

  const first = await (await request.post('api/orders', placeOrder(key))).json()
  const second = await (await request.post('api/orders', placeOrder(key))).json()
  expect(first).toMatchObject({ total: 525 })
  expect(second).toEqual(first)
})

test('another customer cannot see or cancel an order', async ({ request }) => {
  const placed = await request.post('api/orders', placeOrder(crypto.randomUUID()))
  const { id } = await placed.json()
  const headers = { 'x-demo-user': 'sam' }
  expect((await request.get(`api/orders/${id}`, { headers })).status()).toBe(404)
  const cancelled = await request.post(`api/orders/${id}/cancellation`, { headers })
  expect(cancelled.status()).toBe(404)
  expect((await request.get(`api/orders/${id}`)).ok()).toBe(true)
})
