import { test as playwright, expect, type Locator, type Page } from '@playwright/test'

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
  /** What the browser reported as wrong so far. A test takes out what it expects */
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
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text())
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
