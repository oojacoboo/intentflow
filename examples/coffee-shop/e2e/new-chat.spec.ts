import type { Page } from '@playwright/test'
import { expect, picture, test, type CoffeeShop } from './coffee-shop.ts'

/** The names of what the page keeps for this tab */
const keptNames = async (page: Page) =>
  (await page.evaluate(() => Object.keys(sessionStorage))).toSorted()

/** Checks the page as it is and after a reload */
async function expectNewChat(shop: CoffeeShop) {
  await shop.expectStartPage()
  await expect(shop.newChat).toHaveAttribute('aria-disabled', 'true')
  await expect.poll(() => keptNames(shop.page)).not.toContain('coffee-shop')
  await shop.page.reload()
  await shop.expectStartPage()
}

test('leaves an open order, a text and what was opened by hand', async ({ shop, page }) => {
  await shop.order()
  await shop.say('a mocha')
  await shop.strip(/^Order \d+ Was Placed/).click()
  await shop.message.fill('and a')
  expect(await keptNames(page)).toEqual(['coffee-shop', 'coffee-shop.collapsed'])
  await shop.newChat.click()
  await expect(shop.message).toBeFocused()
  await expect.poll(() => keptNames(page)).toEqual([])
  await expectNewChat(shop)
})

test('the shop keeps its orders, and "Where is my order?" finds the last one', async ({
  shop,
  page,
}) => {
  const order = await shop.order()
  const id = await shop.makeLatest(order)
  await shop.track(order)
  const requests = shop.watchRequests()
  await shop.newChat.click()
  await shop.expectStartPage()
  await shop.say('Where is my order?')
  await expect(shop.flow('Track Order').getByRole('heading', { name: `Order ${id}` })).toBeVisible()
  expect(await shop.feed()).toEqual(['Where is my order?', '[Track Order]'])
  // It asks for orders, and has none changed
  expect(requests).toContain('GET /api/orders/latest')
  expect(requests.filter((request) => !request.startsWith('GET '))).toEqual([])
  await page.screenshot({ path: picture('new-chat/after-tracking') })
})

test('takes an open dialog away, and does not track the order that it was about', async ({
  shop,
}) => {
  await shop.makeLatest(await shop.order())
  await shop.cancelInWords()
  // The page behind a dialog cannot be pressed, so this is what a shortcut or another part of the page would do
  await shop.newChat.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(shop.page.getByRole('dialog')).toHaveCount(0)
  await expect(shop.message).toBeFocused()
  await shop.page.waitForTimeout(300)
  await expectNewChat(shop)
})

test('an answer of the shop that comes later opens nothing', async ({ shop, page }) => {
  await shop.makeLatest(await shop.order())
  const release = await shop.holdRequests('**/api/orders/*')
  await shop.say('cancel my order')
  await expect(shop.conversation.getByLabel('Working')).toBeVisible()
  await shop.newChat.click()
  await shop.expectStartPage()
  release()
  await page.waitForTimeout(300)
  await expectNewChat(shop)
  await shop.expectProblem(
    /orders\/latest: (net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$/,
  )
})

test('an order that is being placed goes on at the shop, and says nothing here', async ({
  shop,
  page,
}) => {
  await shop.say('Order a large latte')
  const release = await shop.holdRequests()
  await shop
    .flow('Place Order')
    .getByRole('button', { name: /^Place Order/ })
    .click()
  await expect(shop.conversation.getByRole('button', { name: 'Placing Order' })).toBeVisible()
  await shop.newChat.click()
  await shop.expectStartPage()
  const placed = page.waitForResponse('**/api/orders')
  release()
  expect((await placed).status()).toBe(201)
  await page.waitForTimeout(300)
  await expectNewChat(shop)
})

test('Under the Hood has no record of the old one, and stays open beside the new one', async ({
  shop,
}) => {
  const acts = shop.inspector.getByRole('list', { name: 'What Happened' }).getByRole('listitem')
  await shop.order()
  expect(await acts.count()).toBeGreaterThan(1)
  await shop.newChat.click()
  await expect(shop.inspector).toBeVisible()
  await expect(acts).toHaveCount(0)
  await expect(shop.inspector.getByText('None are open.')).toBeVisible()
  await shop.say('Show me the menu')
  await expect(shop.inspector.getByText('Show me the menu')).toBeVisible()
  await expect(shop.inspector.getByText('Order a large latte')).toHaveCount(0)
})

test(
  'on a phone it shows the conversation again, and opens no keyboard',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await shop.say('Order a large latte')
    await expect(shop.flow('Place Order')).toBeVisible()
    await shop.inspectorToggle.click()
    await expect(shop.conversation).toBeHidden()
    await shop.newChat.click()
    await shop.expectStartPage()
    await expect(shop.inspector).toBeHidden()
    const isTouch = await page.evaluate(() => !matchMedia('(pointer: fine)').matches)
    if (isTouch) await expect(shop.message).not.toBeFocused()
    else await expect(shop.message).toBeFocused()
  },
)

for (const width of [320, 390, 1280]) {
  test(`its button stands beside Under the Hood, ${width} pixels wide`, async ({ shop, page }) => {
    await page.setViewportSize({ width, height: 700 })
    await page.reload()
    await shop.expectStartPage()
    await page.evaluate(() => document.fonts.ready)
    const places = () =>
      page.locator('.masthead h1, .masthead p, .masthead button').evaluateAll((elements) =>
        elements.map((element) => {
          const { left, right, top, bottom } = element.getBoundingClientRect()
          return { left, right, top, bottom }
        }),
      )
    const before = await places()
    const [name, line, newChat, toggle] = before
    for (const text of [name, line]) expect(newChat!.left).toBeGreaterThan(text!.right)
    expect(toggle!.left).toBeGreaterThan(newChat!.right)
    expect(toggle!.right).toBeLessThanOrEqual(width)
    expect(toggle!.top).toBe(newChat!.top)
    for (const button of [newChat, toggle]) {
      expect(button!.right - button!.left).toBeGreaterThanOrEqual(44)
      expect(button!.bottom - button!.top).toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: picture(`new-chat/${width}-start`) })

    await shop.order()
    await shop.say('and a')
    await page.screenshot({ path: picture(`new-chat/${width}-before`) })
    expect(await places()).toEqual(before)
    await shop.newChat.click()
    await shop.expectStartPage()
    await page.screenshot({ path: picture(`new-chat/${width}-after`) })
    expect(await places()).toEqual(before)
    // From the top, as far down as the old conversation was
    expect(await page.locator('.conversation').evaluate(({ scrollTop }) => scrollTop)).toBe(0)
  })
}

test('a double click leaves the focus in the message box', async ({ shop, page }) => {
  await shop.order()
  await shop.newChat.dblclick()
  await shop.expectStartPage()
  await expect(shop.message).toBeFocused()
  await page.keyboard.type('a mocha')
  await page.keyboard.press('Enter')
  await expect(shop.flow('Place Order')).toBeVisible()
  expect(await shop.feed()).toEqual(['a mocha', '[Place Order]'])
})

test('with the keyboard alone', async ({ shop, page }) => {
  await shop.say('Order a large latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  await expect(shop.message).toBeFocused()
  // Safari leaves buttons out, unless the visitor asks for them
  await shop.newChat.focus()
  await page.keyboard.press('Enter')
  await shop.expectStartPage()
  await expect(shop.message).toBeFocused()
  await page.keyboard.type('a mocha')
  await page.keyboard.press('Enter')
  await expect(shop.flow('Place Order')).toBeVisible()
  expect(await shop.feed()).toEqual(['a mocha', '[Place Order]'])

  // With nothing to leave it can still have the focus, and keeps it
  await shop.newChat.focus()
  await page.keyboard.press('Space')
  await shop.expectStartPage()
  await shop.newChat.focus()
  await page.keyboard.press('Enter')
  await expect(shop.newChat).toBeFocused()
})

test('a screen reader is told once, each time', async ({ shop, page }) => {
  await expect(shop.newChat).toMatchAriaSnapshot('- button "New Chat" [disabled]')
  const heard = await page.evaluateHandle(() => {
    const texts: string[] = []
    new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          const isRead = node.parentElement?.closest(
            'output, [role=log], [role=status], [role=alert]',
          )
          if (isRead && node.textContent) texts.push(node.textContent)
        }
      }
    }).observe(document.body, { childList: true, subtree: true })
    return texts
  })
  const news = 'A new chat has started.'
  const isNews = (text: string) => text === news
  for (const times of [1, 2]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await shop.say('Order a large latte')
    // oxlint-disable-next-line no-await-in-loop
    await expect(shop.flow('Place Order')).toBeVisible()
    // oxlint-disable-next-line no-await-in-loop
    await heard.evaluate((texts) => void texts.splice(0))
    // oxlint-disable-next-line no-await-in-loop
    await shop.newChat.click()
    // oxlint-disable-next-line no-await-in-loop
    await expect
      .poll(async () => (await heard.jsonValue()).filter(isNews), String(times))
      .toEqual([news])
    // oxlint-disable-next-line no-await-in-loop
    expect(await heard.jsonValue()).toEqual([news])
  }
})
