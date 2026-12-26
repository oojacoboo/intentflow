import { expect, test } from './coffee-shop.ts'

test('the inspector follows an order from the prompt to the receipt', async ({ shop }) => {
  await expect(shop.inspector).toBeVisible()
  await shop.say('Order a large latte')

  const prompt = shop.inspector.getByRole('region', { name: 'Last Prompt' })
  await expect(prompt).toContainText('order.place')
  await expect(prompt).toContainText(/Confidence0\.\d\d|Confidence1\.00/)
  await expect(prompt).toContainText('"size":"large"')

  const flow = shop.inspector.getByRole('article', { name: 'order.place' })
  await expect(flow).toContainText('Statereviewing')
  await expect(flow).toContainText('Revision1')
  await expect(flow).toContainText('CHANGE_SIZE')
  await flow.getByText('Props').click()
  await expect(flow.locator('pre').first()).toContainText('"paymentMethods": [')

  await shop
    .flow('Place Order')
    .getByRole('button', { name: /^Place Order/ })
    .click()
  await expect(flow).toContainText('Stateprocessing')
  await expect(flow).toContainText('Stateconfirmed')
  await expect(flow).toContainText('Done')

  const messages = shop.inspector.getByRole('list', { name: 'Messages' })
  await expect(messages).toContainText('Predictedorder.place')
  const confirm = messages.getByRole('listitem').filter({ hasText: /Sentevent.*CONFIRM/ })
  await confirm.first().click()
  await expect(confirm.locator('pre')).toContainText('"type": "CONFIRM"')
  await shop.inspector.getByRole('button', { name: 'Clear' }).click()
  await expect(messages.getByRole('listitem')).toHaveCount(0)
})

test('a state is marked as predicted until the server has answered', async ({ shop, page }) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  await expect(order).toBeVisible()
  let answer: (() => void) | undefined
  const held = new Promise<void>((resolve) => {
    answer = resolve
  })
  await page.route('**/agent', async (route) => {
    await held
    await route.continue()
  })
  await order.getByRole('button', { name: 'Small Latte' }).click()
  const flow = shop.inspector.getByRole('article', { name: 'order.place' })
  await expect(flow.getByText('Predicted')).toBeVisible()
  await expect(order.getByRole('button', { name: /^Place Order: \$4/ })).toBeVisible()
  answer?.()
  await expect(flow.getByText('Predicted')).toBeHidden()
  await expect(flow).toContainText('Revision2')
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
