import { expect, picture, test } from './coffee-shop.ts'

/** What a visitor sets as the font sizes of the browser, twice the usual ones */
const sizes = { standard: 32, fixed: 26 }

test.use({
  // Firefox takes them when it starts
  launchOptions: async ({ browserName, launchOptions }, provide) => {
    const firefoxUserPrefs = {
      'font.size.variable.x-western': sizes.standard,
      'font.size.monospace.x-western': sizes.fixed,
    }
    await provide(
      browserName === 'firefox' ? { ...launchOptions, firefoxUserPrefs } : launchOptions,
    )
  },
})

test.skip(
  ({ browserName }) => browserName === 'webkit',
  'Playwright cannot set the font size of WebKit',
)

for (const width of [390, 1280]) {
  test(`with text at twice the size nothing overlaps or leaves its box, ${width} pixels wide`, async ({
    shop,
    page,
    browserName,
  }) => {
    await page.setViewportSize({ width, height: 844 })
    if (browserName === 'chromium') {
      const browser = await page.context().newCDPSession(page)
      await browser.send('Page.setFontSizes', { fontSizes: sizes })
    }
    await page.reload()
    const check = async (state: string) => {
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: picture(`large-text/${width}-${state}`),
      })
      expect.soft(await page.evaluate(misplacedTexts), state).toEqual([])
    }
    await check('1-start')
    await shop.say('Show me the menu')
    await expect(shop.flow('Menu')).toBeVisible()
    await check('2-menu')
    await shop.flow('Menu').getByRole('button', { name: 'Choose Cappuccino' }).click()
    await expect(shop.flow('Menu').getByRole('button', { name: /^Order This/ })).toBeVisible()
    await check('2-menu-item')
    await shop.flow('Menu').getByRole('button', { name: 'Back to Menu' }).click()
    await shop.say('Order a large latte')
    const order = shop.flow('Place Order')
    await expect(order).toBeVisible()
    await check('3-order')
    await order.getByRole('button', { name: 'Add Item' }).click()
    const menu = shop.overlay('Menu')
    await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
    await expect(menu.getByRole('button', { name: /^Add Item/ })).toBeVisible()
    await check('3-add-item')
    await menu.getByRole('button', { name: /^Add Item/ }).click()
    await expect(menu).toBeHidden()
    await check('3-item-added')
    await order.getByRole('button', { name: /^Place Order/ }).click()
    await expect(order.getByRole('button', { name: 'Track Order' })).toBeVisible()
    await check('4-placed')
    const tracking = await shop.track(order)
    await check('5-tracking')
    await tracking.getByRole('button', { name: 'Cancel Order' }).click()
    await expect(shop.overlay('Cancel Order')).toBeVisible()
    await check('6-cancel')
  })
}

/** Runs in the page: what is written over something else, or past the sides of what holds it */
function misplacedTexts(): string[] {
  const tolerance = 3
  const found: string[] = []
  // What scrolls runs under the rest of the page
  for (const region of document.querySelectorAll('.masthead, .conversation, .composer, dialog')) {
    const texts: { text: string; rects: DOMRect[] }[] = []
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement!
      const text = walker.currentNode.textContent!.trim()
      const isSeen = parent.checkVisibility() && !parent.closest('.visually-hidden')
      if (text === '' || !isSeen) continue
      const range = document.createRange()
      range.selectNodeContents(walker.currentNode)
      const rects = [...range.getClientRects()].filter(({ width }) => width > 0)
      const box = parent.closest('button, .white-box, li, dl > div, .masthead > div') ?? region
      const { left, right } = box.getBoundingClientRect()
      // A tilted word reaches further than its letters
      const slack = parent.closest('.handwriting') ? 3 * tolerance : tolerance
      if (rects.some((rect) => rect.left < left - slack || rect.right > right + slack)) {
        found.push(`"${text}" leaves its box`)
      }
      if (!parent.closest('.handwriting')) texts.push({ text, rects })
    }
    for (const [position, one] of texts.entries()) {
      for (const other of texts.slice(position + 1)) {
        const isOver = one.rects.some((a) =>
          other.rects.some((b) => {
            // The letters fill about the middle half of the height
            const height = (Math.min(a.height, b.height) * 3) / 4
            return (
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > tolerance &&
              Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < height
            )
          }),
        )
        if (isOver) found.push(`"${one.text}" is over "${other.text}"`)
      }
    }
  }
  return found
}
