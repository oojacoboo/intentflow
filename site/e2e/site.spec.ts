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

const lime = 'rgb(200, 244, 56)'
const ink = 'rgb(19, 34, 15)'
const colors = {
  light: { ground: 'rgb(255, 255, 255)', field: lime, link: 'rgb(63, 107, 0)' },
  dark: { ground: ink, field: ink, link: lime },
}

for (const colorScheme of ['light', 'dark'] as const) {
  const { ground, field, link } = colors[colorScheme]

  for (const width of [320, 360, 375, 768, 960, 1280]) {
    test(`at ${width} pixels the home page keeps its margins in ${colorScheme} mode`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width, height: 800 })
      const poster = page.waitForResponse('**/promo-poster.webp')
      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await expect(page.locator('body')).toHaveCSS('background-color', ground)
      const firstScreen = page.locator(width < 960 ? '.introduction' : '.hero')
      for (const part of [page.locator('.VPNav'), firstScreen]) {
        await expect(part).toHaveCSS('background-color', field)
      }
      expect(await isWiderThanTheScreen(page)).toBe(false)

      const website = page.locator('.website')
      const column = await website.evaluate((element) => {
        const { paddingLeft, paddingRight } = getComputedStyle(element)
        const { left, right } = element.getBoundingClientRect()
        return { left: left + parseFloat(paddingLeft), right: right - parseFloat(paddingRight) }
      })
      // What is inside the player is only for a browser without video
      const outside = await website.locator('.hero *, .film :not(video *), .targets *').evaluateAll(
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
      await (await poster).finished()
      await page.screenshot({
        path: `test-results/home-${colorScheme}-${width}.png`,
        fullPage: true,
      })
      await page
        .locator('.film')
        .screenshot({ path: `test-results/film-${colorScheme}-${width}.png` })
    })
  }

  test(`a page of the documentation has the colors of ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.goto('/docs/concepts/flows')
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Flows')
    await expect(page.locator('body')).toHaveCSS('background-color', ground)
    await expect(page.locator('.VPNav')).toHaveCSS('background-color', field)
    await expect(page.locator('.vp-doc p a').first()).toHaveCSS('color', link)
    await page.screenshot({ path: `test-results/docs-page-${colorScheme}.png` })
  })
}

for (const width of [375, 1280]) {
  test(`at ${width} pixels the styles of the home page leave the page for a wrong address alone`, async ({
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
  const commands = page.locator('.try pre')
  await expect(commands).toContainText('make init')
  await expect(commands).toContainText('make start')
  await expect(commands).toBeInViewport()
})

test('the home page shows where a Flow can open, and each place leads to its page', async ({
  page,
}) => {
  await page.goto('/')
  const targets = page.locator('.targets')
  await expect(targets.getByRole('heading', { level: 3 })).toHaveText([
    'Web Apps',
    'MCP Hosts',
    'Siri',
    'Android',
  ])
  await expect(targets.getByRole('link', { name: 'Compare the targets' })).toHaveAttribute(
    'href',
    '/docs/targets/',
  )
  // The whole card is the link of its heading
  await targets.locator('.place', { hasText: 'AppFunctions' }).click({ position: { x: 8, y: 8 } })
  await expect(page).toHaveURL(/\/docs\/targets\/android$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Android')
})

test('the home page ends with the way into the documentation', async ({ page }) => {
  await page.goto('/')
  const docs = page.locator('.docs')
  await expect(docs.getByRole('heading', { name: 'Read the Docs' })).toBeVisible()
  await expect(docs.getByRole('link', { name: 'All the Docs' })).toHaveAttribute('href', '/docs/')
  await docs.getByRole('link', { name: 'Get Started' }).click()
  await expect(page).toHaveURL(/\/docs\/getting-started$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Getting Started')
})

test('the home page leads to the film, which waits to be asked for', async ({ page }) => {
  const requested: string[] = []
  page.on('request', (request) => requested.push(new URL(request.url()).pathname))
  await page.goto('/')
  await page.getByRole('link', { name: 'Watch the Film' }).click()
  await expect(page).toHaveURL(/\/#film$/)
  const heading = page.getByRole('heading', { name: 'Their Words. Your Screens.' })
  const player = page.getByLabel('The IntentFlow Film')
  await expect(heading).toBeInViewport({ ratio: 1 })
  await expect(player).toBeInViewport({ ratio: 1 })
  const navigation = await page.locator('.VPNav').boundingBox()
  expect((await heading.boundingBox())!.y).toBeGreaterThan(navigation!.height)

  await expect(player).toHaveJSProperty('controls', true)
  await expect(player).toHaveAttribute('poster', '/promo-poster.webp')
  await expect.poll(() => requested).toContain('/promo-poster.webp')
  expect(requested).not.toContain('/promo.mp4')

  const film = await page.request.get('/promo.mp4')
  expect(film.headers()['content-type']).toBe('video/mp4')
  expect((await film.body()).length).toBeGreaterThan(1_000_000)
  const poster = await page.request.get('/promo-poster.webp')
  expect(poster.headers()['content-type']).toBe('image/webp')
})
