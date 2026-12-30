import type { Page } from '@playwright/test'
import { doublePress, expect, picture, test } from './coffee-shop.ts'

test.describe('with the keyboard', () => {
  test('focus stays in the order when a button has nothing left to do', async ({ shop, page }) => {
    await shop.say('two lattes and a mocha')
    const order = shop.flow('Place Order')
    const fewer = order.getByRole('button', { name: 'One Fewer Latte' })
    await fewer.press('Enter')
    await expect(order.getByRole('button', { name: 'Place Order: $10.00' })).toBeVisible()
    await expect(fewer).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(order.getByRole('button', { name: 'Place Order: $10.00' })).toBeVisible()

    await order.getByRole('button', { name: 'Remove Mocha' }).press('Enter')
    await expect(order.getByRole('listitem')).toHaveCount(1)
    await expect(order.getByRole('button', { name: 'Add Item' })).toBeFocused()
    await page.waitForTimeout(doublePress)
    await order.getByRole('button', { name: 'Remove Latte' }).press('Enter')
    await expect(order.getByText('Nothing here yet. Add something from the menu.')).toBeVisible()
    await expect(order.getByRole('button', { name: 'Add Item' })).toBeFocused()
  })

  test('an item is added from the menu, and focus follows', async ({ shop, page }) => {
    await shop.say('Order a latte')
    const order = shop.flow('Place Order')
    const addItem = order.getByRole('button', { name: 'Add Item' })
    await addItem.press('Enter')
    const menu = shop.overlay('Menu')
    const choose = menu.getByRole('button', { name: 'Choose Mocha' })
    await page.waitForTimeout(doublePress)
    await choose.press('Enter')
    const name = menu.getByRole('heading', { name: 'Mocha' })
    await expect(name).toBeFocused()
    await page.waitForTimeout(doublePress)
    await menu.getByRole('button', { name: 'Back to Menu' }).press('Enter')
    await expect(choose).toBeFocused()

    await page.waitForTimeout(doublePress)
    await page.keyboard.press('Enter')
    await expect(name).toBeFocused()
    await menu.getByRole('button', { name: 'Large Mocha' }).press('Enter')
    await menu.getByRole('button', { name: 'One More Mocha' }).press('Enter')
    await page.waitForTimeout(doublePress)
    await menu.getByRole('button', { name: 'Add Item: $11.50' }).press('Enter')
    await expect(menu).toBeHidden()
    await expect(addItem).toBeFocused()
    await expect(order.getByRole('button', { name: 'Place Order: $16.25' })).toBeVisible()
  })

  test('extras go into a drink, and focus stays on what was pressed', async ({ shop, page }) => {
    await shop.say('Order a latte')
    const order = shop.flow('Place Order')
    const extras = order.getByRole('button', { name: /^Latte Extras/ })
    await extras.press('Enter')
    await expect(extras).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('Tab')
    const honey = order.getByRole('button', { name: 'Honey, free' })
    await expect(honey).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(honey).toHaveAttribute('aria-pressed', 'true')
    await expect(honey).toBeFocused()
    await expect(extras).toHaveAccessibleName('Latte Extras: Honey')
  })

  test('a strip opens and closes its order, and says which', async ({ shop, page }) => {
    await shop.order()
    await shop.say('Order a mocha')
    const strip = shop.conversation.getByRole('button', { name: /^Order \d+ Was Placed/ })
    const inside = shop.conversation.getByRole('button', { name: 'Track Order' })
    await expect(strip).toHaveAttribute('aria-expanded', 'false')
    await strip.press('Enter')
    await expect(strip).toHaveAttribute('aria-expanded', 'true')
    await expect(strip).toBeFocused()
    await expect(inside).toBeVisible()
    await page.waitForTimeout(doublePress)
    await page.keyboard.press('Enter')
    await expect(strip).toHaveAttribute('aria-expanded', 'false')
    await expect(inside).toBeHidden()
  })

  test('an answer to a question says more than its label where there is more', async ({ shop }) => {
    await shop.say('a large latte and a frappe')
    const answer = shop.conversation.getByRole('list', { name: 'Choices' }).getByRole('button')
    await expect(answer.first()).toHaveAccessibleDescription(/./)
  })

  test('focus stays on the tracked order when it is cancelled', async ({ shop, page }) => {
    const tracking = await shop.track(await shop.order())
    await tracking.getByRole('button', { name: 'Cancel Order' }).press('Enter')
    const question = shop.overlay('Cancel Order')
    await expect(question).toBeVisible()
    await page.waitForTimeout(doublePress)
    await question.getByRole('button', { name: 'Cancel Order' }).press('Enter')
    await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeFocused()
  })
})

test.describe('what a screen reader is told of a cancellation', () => {
  test('in words: once by the dialog, and once by the tracker', async ({ shop, page }) => {
    await shop.makeLatest(await shop.order())
    const dialog = await shop.cancelInWords()
    await expect(dialog.getByRole('alert')).toHaveText('$5.25 goes back to Visa ending 4242.')
    await page.waitForTimeout(doublePress)
    const told = await listen(page)
    await dialog.getByRole('button', { name: 'Done' }).press('Enter')
    await expect(shop.strip(/^Order \d+ Was Cancelled/)).toBeVisible()
    await expect(shop.message).toBeFocused()
    expect(await told()).toEqual([expect.stringMatching(/Cancelled.*goes back to Visa/)])
  })

  test('in the tracker: once by the tracker, also with the order opened above it', async ({
    shop,
    page,
  }) => {
    const order = await shop.order()
    const tracking = await shop.track(order)
    await shop.strip(/^Order \d+ Was Placed/).click()
    await tracking.getByRole('button', { name: 'Cancel Order' }).click()
    const told = await listen(page)
    await shop.overlay('Cancel Order').getByRole('button', { name: 'Cancel Order' }).click()
    await expect(order.locator('.card-title')).toHaveText(/Was Cancelled$/)
    await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeVisible()
    const texts = await told()
    expect(texts.filter((text) => text === 'Cancelled')).toHaveLength(1)
    // The sentence about the money is the tracker's too, and the order above says neither again
    expect(texts.filter((text) => text.includes('goes back'))).toHaveLength(1)
    expect(texts.join(' ')).not.toContain('Was Cancelled')
  })
})

/** Notes each text about a cancellation that appears in the feed from now on where it is read out. Not in a dialog */
async function listen(page: Page): Promise<() => Promise<string[]>> {
  const heard = await page.evaluateHandle(() => {
    const texts: string[] = []
    const log = document.querySelector('[role=log]')!
    new MutationObserver((records) => {
      for (const { type, target, addedNodes } of records) {
        for (const node of type === 'characterData' ? [target] : addedNodes) {
          const element = node instanceof Element ? node : node.parentElement
          const isRead = element?.closest('[aria-live]')?.getAttribute('aria-live') !== 'off'
          const text = node.textContent ?? ''
          const isAbout = /cancelled|goes back|went back/i.test(text)
          if (isRead && isAbout && element?.checkVisibility()) texts.push(text)
        }
      }
    }).observe(log, { childList: true, characterData: true, subtree: true })
    return texts
  })
  return () => heard.jsonValue()
}

test.describe('in the colors of the system', () => {
  test.skip(({ browserName }) => browserName === 'webkit', 'Safari has no forced colors')
  for (const colorScheme of ['dark', 'light'] as const) {
    test(`the marks and the edges of the buttons can be seen, ${colorScheme}`, async ({
      shop,
      page,
    }) => {
      await page.emulateMedia({ forcedColors: 'active', colorScheme })
      await shop.say('Order a large latte')
      const order = shop.flow('Place Order')
      await expect(order).toBeVisible()
      const text = await colorOf(page, '.card-title', 'color')
      for (const place of ['.masthead', '.card']) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        expect(await colorOf(page, `${place} .shop-mark-cups`, 'fill')).toBe(text)
        // oxlint-disable-next-line no-await-in-loop
        expect(await colorOf(page, `${place} .shop-mark-smile`, 'stroke')).toBe(text)
      }
      expect(await colorOf(page, '.option .ring path', 'stroke')).toBe(text)
      expect(await colorOf(page, '.double-underline path', 'stroke')).toBe(text)
      expect(await colorOf(page, '.total-amount .handwriting', 'color')).toBe(text)
      expect(await colorOf(page, '[aria-pressed=true] .printed-box path', 'stroke')).toBe(text)
      await expect(order.getByRole('button', { name: /^Place Order/ })).toHaveCSS(
        'border-top-width',
        '2px',
      )
      await page.screenshot({
        path: picture(`system-colors/${colorScheme}-order`),
      })

      await order.getByRole('button', { name: 'Latte Extras: None' }).click()
      await order.getByRole('button', { name: 'Honey, free' }).click()
      await expect(order.locator('.extra-options')).toHaveCSS('border-top-width', '1px')
      expect(await colorOf(page, '.extra-option .printed-box path', 'stroke')).toBe(text)
      await page.screenshot({
        path: picture(`system-colors/${colorScheme}-extras`),
      })

      await order.getByRole('button', { name: 'Add Item' }).click()
      await expect(shop.overlay('Menu')).toBeVisible()
      await page.screenshot({
        path: picture(`system-colors/${colorScheme}-menu`),
      })
      await shop.overlay('Menu').getByRole('button', { name: 'Choose Cappuccino' }).click()
      const item = shop.overlay('Menu').locator('.item-choice')
      await expect(item).toBeVisible()
      expect(await colorOf(page, '.item-choice .handwriting', 'color')).toBe(text)
      expect(await colorOf(page, '.item-choice .ring path', 'stroke')).toBe(text)
      await expect(item.locator('.white-box')).toHaveCSS('border-top-width', '1px')
      await page.screenshot({
        path: picture(`system-colors/${colorScheme}-item`),
      })
      await page.keyboard.press('Escape')
      await order.getByRole('button', { name: /^Place Order/ }).click()
      await expect(order.getByRole('button', { name: 'Track Order' })).toBeVisible()
      await shop.say('Order a mocha')
      const strip = shop.strip(/^Order \d+ Was Placed/)
      await expect(strip).toBeVisible()
      expect(await colorOf(page, '.flow-strip .check-mark path', 'stroke')).toBe(text)
      await page.screenshot({
        path: picture(`system-colors/${colorScheme}-strip`),
      })
    })
  }
})

const colorOf = async (page: Page, selector: string, property: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property)
