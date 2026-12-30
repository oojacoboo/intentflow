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

/** What the browser says of a request to the model that the page ended, in Chromium, Firefox and WebKit */
export const abortedAnswer =
  /\/agent: (net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$/

/** Where the page reads one order by its number */
const orderAddress = /\/api\/orders\/\d+$/

/** The page as a customer uses it */
export class CoffeeShop {
  readonly page: Page
  readonly message: Locator
  readonly conversation: Locator
  readonly inspector: Locator
  readonly inspectorToggle: Locator
  readonly newChat: Locator
  /** What the browser reported as wrong so far. A test takes out what it expects with `expectProblem` */
  readonly problems: string[]

  constructor(page: Page) {
    this.page = page
    this.message = page.getByRole('textbox', { name: 'Message' })
    this.conversation = page.getByRole('log', { name: 'Conversation' })
    this.inspector = page.getByRole('complementary', { name: 'Under the Hood' })
    this.inspectorToggle = page.getByRole('button', { name: 'Under the Hood' })
    this.newChat = page.getByRole('button', { name: 'New Chat' })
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

  /** Nothing is said or open, nothing is written, and the shop asks what it can get */
  async expectStartPage() {
    await expect(
      this.conversation.locator('article, .message, .stopped, [role=alert]'),
    ).toHaveCount(0)
    await expect(this.page.getByRole('heading', { name: 'What can I get you?' })).toBeInViewport()
    await expect(this.page.getByRole('list', { name: 'Suggestions' })).toBeVisible()
    await expect(this.page.getByRole('dialog')).toHaveCount(0)
    await expect(this.message).toHaveValue('')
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

  /**
   * Does something, and waits for the last of the reads of an order that the page begins because of it
   *
   * The page shows nothing of such a read. The browser reports one that a reload or New Chat cuts off, and the page
   * reports one whose answer it had not taken in yet.
   */
  private async untilRead(act: () => Promise<void>, reads = 1) {
    const taken = await this.page.evaluateHandle(watchAnswers)
    let begun = 0
    const [last] = await Promise.all([
      this.page.waitForRequest((request) => {
        if (request.method() === 'GET' && orderAddress.test(request.url())) begun += 1
        return begun === reads
      }),
      act(),
    ])
    const response = await last.response()
    // It failed, which is among the problems already
    if (!response) return
    await response.finished()
    // The network can be done with an answer before the page is
    await expect
      .poll(async () => (await taken.jsonValue()).filter((url) => orderAddress.test(url)).length)
      .toBeGreaterThanOrEqual(reads)
  }

  /** Orders with the first payment method and waits for the receipt */
  async order(prompt = 'Order a large latte'): Promise<Locator> {
    await this.say(prompt)
    const order = this.flow('Place Order')
    await this.untilRead(async () => {
      await order.getByRole('button', { name: /^Place Order/ }).click()
      await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
    })
    return order
  }

  /** Has "my order" mean this one, as the tests beside this order for the same customer. Returns its number */
  async makeLatest(order: Locator): Promise<string> {
    const [id] = /\d+/.exec((await order.getByRole('heading').textContent())!)!
    await this.page.route('**/api/orders/latest', (route) =>
      // Not `continue`, for a test that answers these requests itself
      route.fallback({
        url: route
          .request()
          .url()
          .replace(/latest$/, id),
      }),
    )
    return id
  }

  /** Says "cancel my order" and says yes, up to the dialog that says that it is cancelled */
  async cancelInWords(): Promise<Locator> {
    await this.say('cancel my order')
    const dialog = this.overlay('Cancel Order')
    await this.untilRead(async () => {
      await dialog.getByRole('button', { name: 'Cancel Order' }).click()
      await expect(dialog.getByRole('heading', { name: /^Order \d+ Is Cancelled$/ })).toBeVisible()
    })
    return dialog
  }

  async track(order: Locator): Promise<Locator> {
    const tracking = this.flow('Track Order')
    // It opens with the order, and asks for it anew when its card appears. Under StrictMode, which only the dev server
    // has, it asks a third time
    await this.untilRead(async () => {
      await order.getByRole('button', { name: 'Track Order' }).click()
      await expect(tracking).toBeVisible()
    }, 2)
    return tracking
  }
}

/** Runs in the page: the addresses of the answers that it has taken in from now on, broken ones included */
function watchAnswers(): string[] {
  const taken: string[] = []
  // oxlint-disable-next-line typescript/unbound-method -- it is called on the answer below
  const { json } = Response.prototype
  Response.prototype.json = async function (this: Response) {
    try {
      return await json.call(this)
    } finally {
      taken.push(this.url)
    }
  }
  return taken
}

/** The file for a picture of the page */
export const picture = (name: string) =>
  `${playwright.info().project.outputDir}/screenshots/${name}.png`

/** How WebKit, Chromium and Firefox name a request that the page itself ended by loading anew */
const CUT_OFF = new Set(['Load request cancelled', 'net::ERR_ABORTED', 'NS_BINDING_ABORTED'])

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
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText
    // A reload that cuts off a font's loading, which a slow run does, is reported as a failed request
    if (request.resourceType() === 'font' && reason !== undefined && CUT_OFF.has(reason)) return
    problems.push(`${request.url()}: ${reason}`)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.url()}: ${response.status()}`)
  })
  return problems
}

/** The text of an element, line by line as it breaks */
export const linesOf = (locator: Locator): Promise<string[]> =>
  locator.evaluate((element) => {
    const lines: { top: number; text: string }[] = []
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    while (texts.nextNode()) {
      const node = texts.currentNode as Text
      for (let position = 0; position < node.length; position += 1) {
        range.setStart(node, position)
        range.setEnd(node, position + 1)
        const rect = [...range.getClientRects()].at(-1)
        if (!rect) continue
        const line = lines.at(-1)
        if (line && Math.abs(rect.top - line.top) < rect.height / 2)
          line.text += node.data[position]
        else lines.push({ top: rect.top, text: node.data[position]! })
      }
    }
    return lines.map(({ text }) => text.trim()).filter((text) => text !== '')
  })

/** The title begins at the left edge of the card's print, and the shop's mark ends its first line, clear of it */
export async function expectMarkAtEndOfTitle(card: Locator) {
  const { start, end, line, isClear } = await card.evaluate((element) => {
    const block = element.querySelector('.printed-block')!
    const { paddingLeft, paddingRight } = getComputedStyle(block)
    const { left, right } = block.getBoundingClientRect()
    const sign = element.querySelector('.shop-sign')!.getBoundingClientRect()
    const closeRoom = parseFloat(getComputedStyle(element).getPropertyValue('--close-room')) || 0
    const text = document.createRange()
    text.selectNodeContents(element.querySelector('.card-title')!)
    const lines = [...text.getClientRects()]
    return {
      start: lines[0]!.left - left - parseFloat(paddingLeft),
      end: right - parseFloat(paddingRight) - closeRoom - sign.right,
      line: (sign.top + sign.bottom) / 2 - (lines[0]!.top + lines[0]!.bottom) / 2,
      isClear: lines.every((rect) => rect.right <= sign.left || rect.top >= sign.bottom - 4),
    }
  })
  expect(Math.abs(start)).toBeLessThanOrEqual(1)
  // The drawing ends a little before its own edge
  expect(Math.abs(end)).toBeLessThanOrEqual(3)
  expect(Math.abs(line)).toBeLessThanOrEqual(4)
  expect(isClear).toBe(true)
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
