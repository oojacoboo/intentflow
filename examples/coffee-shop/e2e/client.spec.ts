import type { Route } from '@playwright/test'
import { CoffeeShop, expect, test } from './coffee-shop.ts'

const isPlaced = /^Order \d+ Was Placed$/

test('a press on a size makes no request', async ({ shop, page }) => {
  await shop.say('Order a latte')
  const order = shop.flow('Place Order')
  await expect(order).toBeVisible()
  await page.waitForLoadState('networkidle')
  const requests = shop.watchRequests()
  await order.getByRole('button', { name: 'Large Latte' }).click()
  await order.getByRole('button', { name: 'Latte Extras: None' }).click()
  await order.getByRole('button', { name: 'Oat Milk, $0.75 more' }).click()
  await order.getByRole('button', { name: 'One More Latte' }).click()
  await expect(order.getByRole('button', { name: 'Place Order: $12.00' })).toBeVisible()
  await page.waitForTimeout(500)
  expect(requests).toEqual([])
  await expect(shop.inspector.getByRole('group').first()).toContainText('No request')
})

test(
  'make it large after a second message: one order, at the end, with the payment method the customer had chosen',
  { tag: ['@mobile', '@dev-server'] },
  async ({ shop }) => {
    await shop.say('Order a latte')
    const order = shop.flow('Place Order')
    await order.getByRole('button', { name: 'Gift Card' }).click()
    await shop.say('Tell me a joke')
    await expect(shop.conversation.getByText(/I am not sure what you mean/)).toBeVisible()
    await shop.say('make it large')
    await expect(order.getByRole('button', { name: 'Place Order: $5.25' })).toBeVisible()
    await expect(shop.conversation.getByRole('article')).toHaveCount(1)
    expect((await shop.feed()).slice(-2)).toEqual(['make it large', '[Place Order]'])
    await expect(order.getByRole('button', { name: 'Gift Card' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(order.getByRole('heading')).toBeInViewport({ ratio: 1 })
  },
)

/** Lets the first order through to the shop, and gives its answer to nobody. `end` says how the page learns of it */
function loseAnswer({ page }: CoffeeShop, end: (route: Route) => Promise<void>) {
  const keys: string[] = []
  const placed = new Promise<{ id: string }>((resolve) => {
    void page.route('**/api/orders', async (route) => {
      keys.push(route.request().headers()['idempotency-key']!)
      if (keys.length > 1) {
        await route.continue()
        return
      }
      resolve(await (await route.fetch()).json())
      await end(route)
    })
  })
  return { keys, placed }
}

test('a reload while the order is being placed, and a press: one order in the API', async ({
  shop,
  page,
}) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  const { keys, placed } = loseAnswer(shop, async () => {})
  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  const { id } = await placed
  await page.reload()

  await expect(order.getByRole('alert')).toHaveText(
    'This was interrupted, and we could not see whether it went through. Press again to find out.',
  )
  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  await expect(order.getByRole('heading', { name: `Order ${id} Was Placed` })).toBeVisible()
  expect(keys).toHaveLength(2)
  expect(new Set(keys).size).toBe(1)
  // Of the request that the reload cut off, in some browsers
  shop.problems.splice(0)
})

test('the API is cut off, comes back, and the customer presses again: one order', async ({
  shop,
}) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  const { keys, placed } = loseAnswer(shop, (route) => route.abort('connectionreset'))
  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  await expect(order.getByRole('alert')).toHaveText('The shop cannot be reached. Please try again.')
  const { id } = await placed
  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  await expect(order.getByRole('heading', { name: `Order ${id} Was Placed` })).toBeVisible()
  expect(new Set(keys).size).toBe(1)
  await shop.expectProblem(/\/api\/orders|cannot be reached/)
})

test('a page with an old price: the shop refuses, the card shows the price of now, and the second press places the order', async ({
  shop,
  page,
}) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  await expect(order.getByRole('button', { name: 'Place Order: $5.25' })).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('coffee-shop')))
    .toContain('"price":525')
  await page.evaluate(() => {
    const kept = sessionStorage.getItem('coffee-shop')!
    sessionStorage.setItem('coffee-shop', kept.replaceAll('"price":525', '"price":500'))
  })
  await page.reload()

  await order.getByRole('button', { name: 'Place Order: $5.00' }).click()
  await expect(
    order.getByText(
      'The prices have changed, and the order now costs $5.25. Please look at it again.',
    ),
  ).toBeVisible()
  await expect(order.getByRole('heading', { name: 'Your Order' })).toBeVisible()
  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  await expect(order.getByRole('heading', { name: isPlaced })).toBeVisible()
  await shop.expectProblem(/\/api\/orders: 409$/)
})

test('a second order collapses the first', { tag: '@mobile' }, async ({ shop, page }) => {
  await shop.order()
  await shop.say('Order a mocha')
  const strip = shop.strip(/^Order \d+ Was Placed 1 × Latte, large\. \$5\.25\.$/)
  await expect(strip).toBeVisible()
  const orders = shop.conversation.getByRole('article', { name: 'Place Order' })
  await expect(orders).toHaveCount(2)
  await expect(orders.first().getByRole('button', { name: 'Track Order' })).toBeHidden()

  await strip.click()
  await expect(orders.first().getByRole('button', { name: 'Track Order' })).toBeVisible()
  await page.reload()
  // What was opened by hand is still open
  await expect(orders.first().getByRole('button', { name: 'Track Order' })).toBeVisible()
  await expect(orders.last().getByRole('button', { name: /^Place Order/ })).toBeVisible()
})

test('focus in an order that collapses moves to its strip', async ({ shop }) => {
  const order = await shop.order()
  await shop.message.fill('Order a mocha')
  // The next order opens once the shop has said who asks. Until then the customer goes on in the first one
  const release = await shop.holdRequests('**/api/customer')
  await shop.message.press('Enter')
  await order.getByRole('button', { name: 'Track Order' }).focus()
  release()
  await expect(shop.strip(/^Order \d+ Was Placed/)).toBeFocused()
})

test('focus is never lost when the order it was in moves or closes', async ({ shop, page }) => {
  await shop.say('Order a latte')
  const order = shop.flow('Place Order')
  await expect(order).toBeVisible()
  await shop.message.fill('make it large')
  await order.getByRole('button', { name: 'Gift Card' }).focus()
  // Without the keyboard, which has its focus in the order
  await page.evaluate(() =>
    document.querySelector<HTMLFormElement>('.composer form')!.requestSubmit(),
  )
  await expect(order.getByRole('button', { name: 'Place Order: $5.25' })).toBeVisible()
  expect((await shop.feed()).at(-1)).toBe('[Place Order]')
  // It stays where it was, or goes on in the message field where the browser takes it away
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.matches('.inline-flow *, .composer input')),
    )
    .toBe(true)

  await order.getByRole('button', { name: 'Discard' }).focus()
  await page.keyboard.press('Enter')
  await expect(order).toBeHidden()
  await expect(shop.message).toBeFocused()
})

test('a duplicated tab places the same order: one order in the API', async ({ shop, page }) => {
  await shop.say('Order a large latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('coffee-shop')))
    .toContain('order.place')
  const opened = page.waitForEvent('popup')
  // The new tab gets a copy of what this one has kept, as one that is duplicated does
  await page.evaluate(() => void open(location.href))
  const copy = new CoffeeShop(await opened)

  const keys: (string | undefined)[] = []
  const tabs = [shop, copy]
  for (const tab of tabs) {
    tab.page.on('request', (request) => {
      const isOrder = request.method() === 'POST' && request.url().endsWith('/api/orders')
      if (isOrder) keys.push(request.headers()['idempotency-key'])
    })
  }
  await Promise.all(
    tabs.map((tab) =>
      tab.flow('Place Order').getByRole('button', { name: 'Place Order: $5.25' }).click(),
    ),
  )
  const titles = await Promise.all(
    tabs.map((tab) =>
      tab.flow('Place Order').getByRole('heading', { name: isPlaced }).textContent(),
    ),
  )
  expect(titles[0]).toBe(titles[1])
  expect(keys).toHaveLength(2)
  expect(new Set(keys).size).toBe(1)
  expect(copy.problems).toEqual([])
})
