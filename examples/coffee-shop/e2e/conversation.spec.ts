import { expect, test } from './coffee-shop.ts'

test('Enter sends and focus returns to the prompt box', async ({ shop }) => {
  await shop.say('Show me the menu')
  await expect(shop.flow('Menu')).toBeVisible()
  await expect(shop.message).toBeFocused()
  await expect(shop.message).toHaveValue('')
})

test('a suggestion is sent with one press', async ({ shop, page }) => {
  await page.getByRole('button', { name: 'Order a Large Latte' }).click()
  await expect(shop.flow('Place Order')).toBeVisible()
  await expect(shop.message).toBeFocused()
})

test('a second press on a suggestion is not a second order', async ({ shop, page }) => {
  await page.getByRole('button', { name: 'Order a Large Latte' }).dblclick()
  await expect(shop.flow('Place Order')).toBeVisible()
  await page.waitForTimeout(500)
  await expect(shop.conversation.getByRole('article')).toHaveCount(1)
})

test('what is said last is in view on a small screen', async ({ shop, page }) => {
  await page.setViewportSize({ width: 740, height: 360 })
  await page.reload()
  await shop.say('Order a large latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  await shop.say('make it small')
  await expect(
    shop.conversation.getByText(/^The shop said: Your order: 1 × Latte, small/),
  ).toBeInViewport({ ratio: 1 })
  await shop.say('Tell me a joke')
  await expect(shop.conversation.locator('.message-assistant').last()).toBeInViewport()
})

test('an error is shown where the visitor is looking', async ({ shop, page }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await page.reload()
  await shop.say('Show me the menu')
  await expect(shop.flow('Menu')).toBeVisible()
  const refused = {
    type: 'CUSTOM',
    name: 'intentflow.error',
    value: {
      code: 'INTERNAL_ERROR',
      category: 'internal',
      message: 'The shop is closed.',
      recoverable: true,
    },
  }
  await page.route('**/agent', async (route) => {
    const { threadId, runId } = route.request().postDataJSON()
    const events = [
      { type: 'RUN_STARTED', threadId, runId },
      refused,
      { type: 'RUN_FINISHED', threadId, runId },
    ]
    await route.fulfill({
      contentType: 'text/event-stream',
      body: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    })
  })
  await shop.say('Order a large latte')
  await expect(shop.conversation.getByRole('alert')).toBeInViewport({ ratio: 1 })
})

test('focus stays where the visitor moved it while the shop answers', async ({ shop }) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  await expect(order).toBeVisible()
  await expect(shop.message).toBeFocused()
  await shop.message.fill('confirm')
  await shop.message.press('Enter')
  await shop.inspectorToggle.focus()
  await expect(order.getByRole('heading', { name: /Was Placed$/ })).toBeVisible()
  await expect(shop.inspectorToggle).toBeFocused()
})

test('the tab and the masthead carry the name of the shop', async ({ shop, page }) => {
  await expect(page).toHaveTitle('Friendly Face: An IntentFlow Demo')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Friendly Face')
  await expect(shop.conversation.getByText(/You are signed in as Alex Rivera/)).toBeInViewport()
  const icon = await page.locator('link[rel=icon]').evaluate((link: HTMLLinkElement) => link.href)
  const response = await page.request.get(icon)
  expect(response.ok()).toBe(true)
  // A missing file is answered with the page
  expect(response.headers()['content-type']).toContain('image/svg+xml')
})

test('the name and the button share a line on the smallest screen', async ({ shop, page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.evaluate(() => document.fonts.ready)
  const name = await page.getByText('Orders for pickup').boundingBox()
  const button = await shop.inspectorToggle.boundingBox()
  expect(button!.x).toBeGreaterThanOrEqual(name!.x + name!.width)
  expect(button!.x + button!.width).toBeLessThanOrEqual(320)
})

test('the first screen says what it is and leads to the project', async ({ shop }) => {
  await expect(shop.conversation.getByText(/This shop is a demo of IntentFlow/)).toBeInViewport()
  for (const name of ['IntentFlow', 'Documentation', 'Source Code']) {
    await expect(shop.conversation.getByRole('link', { name, exact: true })).toBeVisible()
  }
})

test('a question from the shop has its answers as buttons', async ({ shop }) => {
  await shop.say('menu or track my order')
  const choices = shop.conversation.getByRole('list', { name: 'Choices' })
  await choices.getByRole('button', { name: 'Menu' }).click()
  await expect(shop.conversation.getByRole('article')).toBeVisible()
  await expect(choices).toBeHidden()
})

test('Escape closes an overlay and returns focus to what opened it', async ({ shop, page }) => {
  await shop.say('Order a large latte')
  const addItem = shop.flow('Place Order').getByRole('button', { name: 'Add Item' })
  await addItem.click()
  const menu = shop.overlay('Menu')
  await expect(menu).toBeVisible()
  await expect(menu.locator(':focus')).toHaveCount(1)
  // Nothing behind the overlay can be reached with the keyboard
  for (let presses = 0; presses < 20; presses += 1) {
    await page.keyboard.press('Tab')
    await expect(page.locator('main :focus, header :focus')).toHaveCount(0)
  }
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(addItem).toBeFocused()
})

test('the page asks for nothing from another address', async ({ shop, page }) => {
  const outside: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) outside.push(request.url())
  })
  await page.waitForLoadState('networkidle')
  await page.reload()
  await shop.say('Show me the menu')
  await expect(shop.flow('Menu')).toBeVisible()
  expect(outside).toEqual([])
})

test('the page keeps the height of the window, however long the conversation', async ({
  shop,
  page,
}) => {
  for (const text of [
    'Show me the menu',
    'Order a latte',
    'Tell me a joke',
    'menu or track my order',
  ]) {
    await shop.say(text)
    await expect(shop.conversation.getByText(text)).toBeVisible()
    await expect(shop.message).toBeFocused()
  }
  const { page: height, window: viewport } = await page.evaluate(() => ({
    page: document.documentElement.scrollHeight,
    window: innerHeight,
  }))
  expect(height).toBe(viewport)
})
