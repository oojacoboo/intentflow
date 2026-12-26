import type { Page } from '@playwright/test'
import { CoffeeShop, expect, picture, test } from './coffee-shop.ts'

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
    await expect(page.getByText('Answered by a script that stands in for a model')).toBeVisible()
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

    await order.getByRole('button', { name: /^Place Order/ }).click()
    await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()

    if (await shop.inspector.isHidden()) await shop.inspectorToggle.click()
    const calls = shop.inspector.getByRole('list', { name: 'Tool Calls' }).getByRole('listitem')
    await expect(calls).toHaveText([/find_usual_order\s*Done/, /order_place\s*Done/])
    await calls.first().getByText('find_usual_order').click()
    await expect(calls.first().locator('pre').last()).toContainText('"item": "cappuccino"')
    await take(page, project.name, '03-inspector')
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
    const answered = page.waitForResponse(
      (response) => response.request().postData()?.includes('CHANGE_SIZE') === true,
    )
    // With the key, as the order moves up while the answer grows and Playwright clicks only what stands still
    await small.press('Enter')
    await (await answered).finished()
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

test(
  'an order that was changed in another tab shows how it is, and takes a second press',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    await shop.say('Order a large latte')
    const order = shop.flow('Place Order')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')

    // Has the session storage of this one, as a duplicated tab does, and with it the conversation
    const opened = page.waitForEvent('popup')
    await page.evaluate(() => {
      open(location.href)
    })
    const otherTab = new CoffeeShop(await opened)
    const changed = otherTab.page.waitForResponse(
      (response) => response.request().postData()?.includes('CHANGE_QUANTITY') === true,
    )
    await otherTab.flow('Place Order').getByRole('button', { name: 'One More Latte' }).click()
    await (await changed).finished()
    expect(otherTab.problems).toEqual([])
    await otherTab.page.close()

    await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
    const refusal = order.getByRole('alert')
    await expect(refusal).toHaveText('This changed in the meantime. Please check it and try again.')
    await expect(refusal).toBeInViewport({ ratio: 1 })
    await expect(shop.conversation.getByText(/in the meantime/)).toHaveCount(1)
    await take(page, project.name, '07-changed')
    await order.getByRole('button', { name: 'Place Order: $10.50' }).click()
    await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
    await expect(refusal).toHaveCount(0)
  },
)
