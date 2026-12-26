import { expect, test as base, type Page } from '@playwright/test'

/** Fails a test during which the browser reported a problem */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, provide) => {
    const problems: string[] = []
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text())
    })
    page.on('pageerror', (error) => problems.push(error.message))
    await provide(page)
    expect(problems).toEqual([])
  },
})

const isWiderThanTheScreen = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)

for (const width of [320, 360, 375, 768, 1280]) {
  test(`at ${width} pixels the home page keeps its margins`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await isWiderThanTheScreen(page)).toBe(false)

    const website = page.locator('.website')
    const column = await website.evaluate((element) => {
      const { paddingLeft, paddingRight } = getComputedStyle(element)
      const { left, right } = element.getBoundingClientRect()
      return { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) }
    })
    const outside = await website.locator('.hero *').evaluateAll(
      (elements, { left, right }) =>
        elements
          .filter((element) => {
            const box = element.getBoundingClientRect()
            return box.left < left - 0.5 || box.right > right + 0.5
          })
          .map(({ className, textContent }) => `${className}: ${textContent}`),
      column,
    )
    expect(outside).toEqual([])
    await page.screenshot({ path: `test-results/home-${width}.png`, fullPage: true })
  })
}

for (const width of [375, 1280]) {
  test(`at ${width} pixels the page for a wrong address looks as VitePress draws it`, async ({
    browser,
    page: _page,
    baseURL,
  }) => {
    // Its answer is a 404, which the browser reports as an error
    const page = await browser.newPage({ baseURL, viewport: { width, height: 800 } })
    const response = await page.goto('/docs/no-such-page')
    expect(response?.status()).toBe(404)
    const code = page.getByText('404', { exact: true })
    const link = page.getByRole('link', { name: 'go to home' })
    await expect(code).toHaveCSS('display', 'block')
    await expect(code).toHaveCSS('border-top-width', '0px')
    await expect(code.locator('xpath=..').locator('.action')).toHaveCSS('border-top-width', '0px')
    for (const element of [code, link]) {
      const box = await element.boundingBox()
      expect(Math.abs(box!.x + box!.width / 2 - width / 2)).toBeLessThan(2)
    }
    await page.screenshot({ path: `test-results/not-found-${width}.png` })
    await page.close()
  })
}

test('a page of the documentation opens from the home page, and its links lead on', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Read the Docs' }).click()
  await expect(page).toHaveURL(/\/docs\/$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('IntentFlow Documentation')
  await page.screenshot({ path: 'test-results/docs.png' })

  await page.getByRole('main').getByRole('link', { name: 'State and Events' }).first().click()
  await expect(page).toHaveURL(/\/docs\/concepts\/state-and-events$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('State and Events')
  await page.screenshot({ path: 'test-results/docs-page.png' })
})

test('the home page leads to the commands that run the example', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Run the Example' }).click()
  await expect(page).toHaveURL(/\/#try-it$/)
  await expect(page.getByRole('heading', { name: 'Try It on Your Computer' })).toBeInViewport()
  const commands = page.locator('.status pre')
  await expect(commands).toContainText('make init')
  await expect(commands).toContainText('make start')
  await expect(commands).toBeInViewport()
})
