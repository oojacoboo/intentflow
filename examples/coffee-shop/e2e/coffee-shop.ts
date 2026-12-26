import {
  test as playwright,
  expect,
  type ConsoleMessage,
  type Locator,
  type Page,
} from '@playwright/test'

export { expect }

/** In milliseconds; what is pressed sooner after a press can be its second half */
export const doublePress = 600

/** The page as a customer uses it */
export class CoffeeShop {
  readonly page: Page
  readonly message: Locator
  readonly conversation: Locator
  readonly inspector: Locator
  readonly inspectorToggle: Locator
  /** What the browser reported as wrong so far. A test takes out what it expects with `expectProblem` */
  readonly problems: string[]

  constructor(page: Page) {
    this.page = page
    this.message = page.getByRole('textbox', { name: 'Message' })
    this.conversation = page.getByRole('log', { name: 'Conversation' })
    this.inspector = page.getByRole('complementary', { name: 'Under the Hood' })
    this.inspectorToggle = page.getByRole('button', { name: 'Under the Hood' })
    this.problems = watchForProblems(page)
  }

  async open() {
    await this.page.goto('./')
    await expect(this.message).toBeVisible()
  }

  async say(text: string) {
    // WebKit under load has left the field empty after a fill that reported no error
    await expect(async () => {
      await this.message.fill(text)
      await expect(this.message).toHaveValue(text, { timeout: 1000 })
    }).toPass()
    await this.message.press('Enter')
  }

  /** The newest Flow with this title in the conversation */
  flow(title: string): Locator {
    return this.conversation.getByRole('article', { name: title }).last()
  }

  overlay(title: string): Locator {
    return this.page.getByRole('dialog', { name: title })
  }

  /** The strip of a collapsed Flow that says this */
  strip(text: string | RegExp): Locator {
    return this.conversation.getByRole('button', { name: text, expanded: false })
  }

  /** What was said and shown, in the order of the page: texts, and the names of the Flows */
  async feed(): Promise<string[]> {
    return this.conversation
      .locator('article, .message')
      .evaluateAll((entries) =>
        entries.map((entry) =>
          entry.matches('article')
            ? `[${entry.ariaLabel}]`
            : entry.textContent.replace(/^(You|The shop) said: /, ''),
        ),
      )
  }

  /** Takes out the problems that a test provokes: the browser reports each refusal of the API as one */
  async expectProblem(text: RegExp) {
    await expect.poll(() => this.problems.some((problem) => text.test(problem))).toBe(true)
    // The browser logs it a second time in words of its own, a moment later
    await this.page.waitForTimeout(100)
    const others = this.problems
      .splice(0)
      .filter((problem) => !text.test(problem) && !problem.startsWith('Failed to load resource'))
    this.problems.push(...others)
  }

  /** Every request to the server from now on, as `POST /api/orders` */
  watchRequests(): string[] {
    const requests: string[] = []
    this.page.on('request', (request) =>
      requests.push(`${request.method()} ${new URL(request.url()).pathname}`),
    )
    return requests
  }

  /** Keeps the orders of the page, or other requests, from the shop until the function it returns is called */
  async holdRequests(address = '**/api/orders'): Promise<() => void> {
    let release: (() => void) | undefined
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    await this.page.route(address, async (route) => {
      await released
      await route.continue()
    })
    return () => release?.()
  }

  /** Orders with the first payment method and waits for the receipt */
  async order(prompt = 'Order a large latte'): Promise<Locator> {
    await this.say(prompt)
    const order = this.flow('Place Order')
    await order.getByRole('button', { name: /^Place Order/ }).click()
    await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
    return order
  }

  async track(order: Locator): Promise<Locator> {
    await order.getByRole('button', { name: 'Track Order' }).click()
    const tracking = this.flow('Track Order')
    await expect(tracking).toBeVisible()
    return tracking
  }
}

/** The file for a picture of the page */
export const picture = (name: string) =>
  `${playwright.info().project.outputDir}/screenshots/${name}.png`

/** What the browser reports as wrong on the page from now on */
export function watchForProblems(page: Page): string[] {
  const problems: string[] = []
  page.on('console', (message) => {
    // Firefox logs what Playwright itself runs in the page as this file
    if (message.text().includes('{file: "debugger eval code"')) return
    if (message.type() !== 'error' && message.type() !== 'warning') return
    const text = message.text()
    const position = problems.push(text) - 1
    // Firefox leaves out what an object holds, so that is asked for and put in its place
    if (!text.includes('JSHandle@')) return
    void describe(message).then(
      (described) => {
        if (problems[position] === text) problems[position] = described
      },
      // The page is gone
      () => undefined,
    )
  })
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('requestfailed', (request) =>
    problems.push(`${request.url()}: ${request.failure()?.errorText}`),
  )
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.url()}: ${response.status()}`)
  })
  return problems
}

const describe = async (message: ConsoleMessage) => {
  const values = message
    .args()
    .map((value) =>
      value.evaluate((it) =>
        it instanceof Error ? `${it.name}: ${it.message}` : JSON.stringify(it),
      ),
    )
  return (await Promise.all(values)).join(' ')
}

/** Playwright's own, except that WebKit gives focus as Safari does */
export const base = playwright.extend({
  context: async ({ context, browserName }, provide) => {
    if (browserName === 'webkit') await context.addInitScript(pressWithoutFocus)
    await provide(context)
  },
})

/** Runs in the page: Safari gives no focus to a button or a link that is pressed, unlike WebKit on Linux */
function pressWithoutFocus() {
  let isPressing = false
  addEventListener('mousedown', () => (isPressing = true), true)
  addEventListener('mouseup', () => (isPressing = false), true)
  addEventListener('focusin', ({ target }) => {
    const isPressed = isPressing && target instanceof HTMLElement
    if (isPressed && target.matches('button, a, summary')) target.blur()
  })
}

/** Opens the shop, and fails a test during which the browser reported a problem */
export const test = base.extend<{ shop: CoffeeShop }>({
  shop: async ({ page }, provide) => {
    const shop = new CoffeeShop(page)
    await shop.open()
    await provide(shop)
    expect(shop.problems).toEqual([])
  },
})
