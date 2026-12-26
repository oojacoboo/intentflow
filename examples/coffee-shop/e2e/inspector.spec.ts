import { expect, test } from './coffee-shop.ts'

test('the inspector follows an order from the prompt to the receipt', async ({ shop }) => {
  await expect(shop.inspector).toBeVisible()
  await shop.say('Order a large latte')
  const acts = shop.inspector.getByRole('list', { name: 'What Happened' }).locator(':scope > li')
  const newest = acts.first()
  await expect(newest).toContainText('Order a large latte')
  await expect(newest).toContainText('Intentorder.place')
  await expect(newest).toContainText(/Confidence[01]\.\d\d, of at least 0\.50/)
  await expect(newest).toContainText('Opened in reviewing')
  await expect(newest).toContainText('GET /api/customer 200')

  const flow = shop.inspector.getByRole('article', { name: 'order.place' })
  await expect(flow).toContainText('Statereviewing')
  await expect(flow).toContainText('CHANGE_SIZE')
  await flow.getByText('Props').click()
  await expect(flow.locator('pre').first()).toContainText('"paymentMethods": [')

  const order = shop.flow('Place Order')
  await order.getByRole('button', { name: 'Small Latte' }).click()
  await expect(newest).toContainText('CHANGE_SIZE')
  await expect(newest).toContainText('RequestsNo request')

  const release = await shop.holdRequests()
  await order.getByRole('button', { name: /^Place Order/ }).click()
  await expect(newest).toContainText('POST /api/orders Waiting')
  await expect(newest).toContainText('Idempotency key')
  release()
  await expect(newest).toContainText('POST /api/orders 201')
  await expect(newest).toContainText('reviewing → confirmed')
  await expect(flow).toContainText('Done')

  await expect(acts).toHaveCount(3)
  await shop.inspector.getByRole('button', { name: 'Clear' }).click()
  await expect(acts).toHaveCount(0)
})

test(
  'on a narrow screen the inspector takes the place of the conversation',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(shop.inspector).toBeHidden()
    await shop.say('Show me the menu')
    await expect(shop.flow('Menu')).toBeVisible()
    await shop.inspectorToggle.click()
    await expect(shop.inspector).toBeVisible()
    await expect(shop.message).toBeHidden()
    await shop.inspectorToggle.click()
    await expect(shop.message).toBeVisible()
  },
)

test('who answers is said under the hood where a low window has no room for it below', async ({
  shop,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await shop.say('Order a latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  await expect(page.getByRole('main').getByText(/^Answered by/)).toBeHidden()
  await expect(shop.inspector.getByText(/^Answered by keywords/)).toBeVisible()
})
