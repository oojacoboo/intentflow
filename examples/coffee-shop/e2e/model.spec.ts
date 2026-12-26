import type { Page } from '@playwright/test'
import { expect, picture, test } from './coffee-shop.ts'

const take = async (page: Page, project: string, state: string) => {
  await page.waitForTimeout(400)
  await page.screenshot({
    path: picture(`${project}/${state}`),
    fullPage: true,
  })
}

test(
  'a request in several steps ends in an order that the visitor places',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    await expect(
      page.getByRole('main').getByText('Answered by a script that stands in for a model'),
    ).toBeVisible()
    await take(page, project.name, '01-start')

    await page.getByRole('button', { name: 'Order My Usual, but Large' }).click()
    const order = shop.flow('Place Order')
    await expect(order.getByRole('button', { name: 'Large Cappuccino' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(shop.conversation.getByText('Place the order when it looks right.')).toBeVisible()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(shop.conversation.locator('.message-assistant').last()).toBeInViewport({
      ratio: 1,
    })
    await take(page, project.name, '02-order')

    const isNarrow = await shop.inspector.isHidden()
    if (isNarrow) await shop.inspectorToggle.click()
    const calls = shop.inspector.getByRole('list', { name: 'Tool Calls' }).getByRole('listitem')
    await expect(calls).toHaveText([/find_usual_order\s*Done/, /order_place\s*Done/])
    await calls.first().getByText('find_usual_order').click()
    await expect(calls.first().locator('pre').last()).toContainText('"item": "cappuccino"')
    await expect(shop.inspector).toContainText('Asked for find_usual_order, order_place')
    await take(page, project.name, '03-inspector')
    if (isNarrow) await shop.inspectorToggle.click()

    await order.getByRole('button', { name: /^Place Order/ }).click()
    await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
  },
)

for (const height of [800, 500]) {
  test(`what the model says after an order opens is in view, ${height} pixels high`, async ({
    shop,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height })
    await shop.say('Order my usual, but large')
    const answer = shop.conversation.getByText('Place the order when it looks right.')
    await expect(answer).toBeInViewport({ ratio: 1 })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(answer).toBeInViewport({ ratio: 1 })
  })
}

test('the answer appears while it is written', async ({ shop }) => {
  // Every length the newest answer had on the page
  const lengths = shop.conversation.evaluate(
    (log) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = []
        const observer = new MutationObserver(() => {
          const text = [...log.querySelectorAll('.message-assistant')].at(-1)?.textContent ?? ''
          if (!text.includes('You usually have')) return
          seen.push(text.length)
          if (!text.endsWith('croissant.')) return
          observer.disconnect()
          resolve(seen)
        })
        observer.observe(log, { childList: true, characterData: true, subtree: true })
      }),
  )
  await shop.say('What Is My Usual?')
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
  expect(new Set(await lengths).size).toBeGreaterThan(3)
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
  await expect(shop.conversation.locator('.message-assistant').last()).toBeInViewport({ ratio: 1 })
  await expect(shop.conversation.getByRole('article')).toHaveCount(0)
})

test('an order that the visitor has not seen is not placed for them', async ({ shop }) => {
  await shop.say('Order a latte and place it right away')
  const calls = shop.inspector.getByRole('list', { name: 'Tool Calls' }).getByRole('listitem')
  await expect(calls).toHaveText([/order_place\s*Done/, /send_event\s*Refused/])
  const order = shop.flow('Place Order')
  await expect(order.getByRole('button', { name: /^Place Order/ })).toBeVisible()

  await shop.say('Yes, please')
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
  await expect(shop.conversation.getByText('Your order is on its way.')).toBeVisible()
})

test(
  'a press during a slow answer counts at once, and the answer goes on',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    await shop.say('Order a large latte')
    const order = shop.flow('Place Order')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await shop.say('Tell me about your coffee')
    await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeVisible()
    const small = order.getByRole('button', { name: 'Small Latte' })
    // With the key, as the order moves up while the answer grows and Playwright clicks only what stands still
    await small.press('Enter')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
    await expect(small).toHaveAttribute('aria-pressed', 'true')
    await expect(order.getByRole('button', { name: 'Place Order: $4.25' })).toBeVisible()
    await take(page, project.name, '04-answering')

    await expect(
      shop.conversation.getByText(/That is all there is to say about it\.$/),
    ).toBeVisible({ timeout: 15_000 })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(shop.conversation.getByRole('alert')).toHaveCount(0)
  },
)

test(
  'Stop ends the answer, and the message that waited goes out',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    const stop = page.getByRole('button', { name: 'Stop' })
    await expect(stop).toHaveCount(0)
    await shop.say('Tell me about your coffee')
    const answer = shop.conversation.getByText(/Our coffee comes from/)
    await expect(answer).toBeVisible()
    await stop.click()
    await expect(shop.conversation.getByText('You stopped the answer.')).toBeInViewport()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(stop).toHaveCount(0)
    const said = await answer.textContent()
    expect(said).not.toContain('That is all')
    await take(page, project.name, '05-stopped')
    await expect(answer).toHaveText(said!)

    await shop.say('Tell me about your coffee')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
    await shop.say('Show me the menu')
    await expect(shop.message).toHaveValue('Show me the menu')
    await expect(page.getByText('Goes out when this answer is finished.')).toBeVisible()
    await take(page, project.name, '06-waiting')
    await stop.click()
    await expect(shop.flow('Menu')).toBeVisible()
    await expect(shop.message).toHaveValue('')
    await expect(shop.conversation.getByText('Here is what we have today.')).toBeVisible()
    await expect(shop.conversation.getByText(/That is all there is to say/)).toHaveCount(0)
    // In the words of Chromium, Firefox and WebKit
    const aborted = expect.stringMatching(
      /\/agent: (net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$/,
    )
    expect(shop.problems.splice(0)).toEqual([aborted, aborted])
  },
)

test(
  'the next message can be typed during an answer, without going back to the field',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await shop.message.click()
    await page.keyboard.type('Tell me about your coffee')
    await page.keyboard.press('Enter')
    await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeVisible()
    await page.keyboard.type('Show me the menu')
    await expect(shop.message).toHaveValue('Show me the menu')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Goes out when this answer is finished.')).toBeVisible()
    await expect(shop.flow('Menu')).toBeVisible({ timeout: 15_000 })
    await expect(shop.message).toBeFocused()
  },
)

test('a request that the shop cannot meet is a question, and an answer opens the order', async ({
  shop,
  page,
}, { project }) => {
  await shop.say('A cappuccino with cinnamon, please')
  const choices = shop.conversation.getByRole('list', { name: 'Choices' })
  await expect(choices.getByRole('button')).toHaveText([
    'With Caramel Syrup',
    'With Vanilla Syrup',
    'With a Cinnamon Roll',
  ])
  await expect(shop.conversation.getByRole('article')).toHaveCount(0)
  await expect(page.getByPlaceholder('Or say it in your own words')).toBeVisible()
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')

  await take(page, project.name, '07-question')

  const requests = shop.watchRequests()
  await choices.getByRole('button', { name: 'With Vanilla Syrup' }).click()
  await expect(
    shop.flow('Place Order').getByRole('button', { name: 'Cappuccino Extras: Vanilla Syrup' }),
  ).toBeVisible()
  expect(requests).toEqual(['GET /api/customer'])
  expect((await shop.feed()).slice(-2)).toEqual(['With Vanilla Syrup', '[Place Order]'])
  await page.getByText('We do not have cinnamon').evaluate((said) => said.scrollIntoView())
  await take(page, project.name, '08-question-answered')
})

test('the endpoint answers one step, and leaves the tools of the page to the page', async ({
  shop,
  page,
}) => {
  const bodies: string[] = []
  page.on('response', (response) => {
    if (new URL(response.url()).pathname !== '/agent') return
    void response.text().then((text) => bodies.push(text))
  })
  await shop.say('Order a large latte')
  await expect(shop.conversation.getByText('Here is your latte.')).toBeVisible()
  await expect.poll(() => bodies.length).toBe(2)
  expect(bodies[0]).toContain('"toolCallName":"order_place"')
  expect(bodies[0]).not.toContain('Here is')
  expect(bodies[1]).toContain('RUN_FINISHED')
})
