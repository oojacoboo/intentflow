import type { FrameLocator, Page } from '@playwright/test'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { FlowSnapshot } from '@intentflow/core'
import {
  base,
  expect,
  expectMarkAtEndOfTitle,
  linesOf,
  picture,
  watchForProblems,
} from './coffee-shop.ts'

interface HostSettings {
  theme?: 'light' | 'dark'
  /** `shared` where the views have one origin, and with it one storage and one channel */
  origin?: 'shared' | 'separate'
  keepsState?: boolean
}

/** A conversation in the MCP host of mcp-host/, where the model has called tools */
class Conversation {
  readonly page: Page

  constructor(page: Page) {
    this.page = page
  }

  async open({ theme = 'light', origin = 'separate', keepsState = false }: HostSettings = {}) {
    const query = new URLSearchParams({ theme, origin, ...(keepsState && { viewState: '' }) })
    await this.page.goto(`./?${query}`)
    await this.page.waitForFunction(() => globalThis.testHost !== undefined)
  }

  /** Calls a tool as a model that is sure of it does, and returns the Flow */
  async callTool(name: string, input: object = {}): Promise<FlowSnapshot> {
    const given = { unmatched: [], ...input, confidence: 1 }
    const { isError, _meta } = (await this.page.evaluate(
      ([tool, values]) => globalThis.testHost!.callTool(tool, values),
      [name, given] as const,
    )) as CallToolResult
    expect(isError).not.toBe(true)
    return _meta?.['ing.intentflow/flow'] as FlowSnapshot
  }

  /** Takes a card away and shows it anew, as hosts do with one that was out of sight */
  drawAgain(position: number): Promise<void> {
    return this.page.evaluate((index) => globalThis.testHost!.drawAgain(index), position)
  }

  /** Keeps what the views ask of one kind of Flow from the server, until it is let go */
  async holdCalls(intentId: string): Promise<() => void> {
    let letGo!: () => void
    const isLetGo = new Promise<void>((resolve) => {
      letGo = resolve
    })
    await this.page.route('**/mcp', async (route) => {
      if (route.request().postData()?.includes(`"intentId":"${intentId}"`)) await isLetGo
      await route.continue()
    })
    return letGo
  }

  /** Holds once the last thing that a view asked for is about this kind of Flow */
  async expectLastCallOf(intentId: string) {
    await expect
      .poll(async () => (await this.calls()).at(-1)?.arguments)
      .toMatchObject({ intentId })
  }

  /** Notes from now on what the tracker says while it is in sight. Returns what reads the notes */
  async watchStatus(position: number): Promise<() => Promise<string[]>> {
    const notes = await this.card(position)
      .locator('article[aria-label="Track Order"]')
      .evaluateHandle((tracker) => {
        const statuses = new Set<string>()
        new MutationObserver(() => {
          const status = tracker.querySelector('.status-text h3')?.textContent
          if (!(tracker as HTMLElement).hidden && status) statuses.add(status)
        }).observe(document.body, { subtree: true, childList: true, attributes: true })
        return statuses
      })
    return () => notes.evaluate((statuses) => [...statuses])
  }

  /** The view of the first call, or of a later one */
  card(position = 0): FrameLocator {
    return this.page.locator('#cards > section').nth(position).frameLocator('iframe')
  }

  flow(title: string, position = 0) {
    return this.card(position).getByRole('article', { name: title })
  }

  /**
   * Holds once the host's frame around a card is as tall as what the card shows
   *
   * A card tells its height in a frame of the page's clock. Where a test has stopped that clock, `passTime` moves it on.
   */
  async expectFrameToFit(position = 0, passTime?: () => Promise<void>) {
    const frame = this.page.locator('#cards > section').nth(position).locator('iframe')
    const content = this.card(position).locator('body')
    // Safari's engine lets a page measure itself only while its frame is in sight
    await frame.scrollIntoViewIfNeeded()
    await expect
      .poll(async () => {
        await passTime?.()
        const [outside, inside] = [await frame.boundingBox(), await content.boundingBox()]
        return Math.abs(outside!.height - inside!.height)
      })
      .toBeLessThanOrEqual(1)
  }

  /** What the views asked the host to call, as the JSON of each call */
  async calls(): Promise<{ name: string; arguments: Record<string, unknown> }[]> {
    const list = this.page.getByRole('list', { name: 'Calls From the View' })
    return (await list.getByRole('listitem').allTextContents()).map((call) => JSON.parse(call))
  }

  /** Makes the frame of every card this wide. The page of the host makes none wider than 560 pixels */
  async resizeFrames(width: number) {
    await this.page.setViewportSize({ width: width + 28, height: 900 })
    await expect(this.page.locator('iframe').first()).toHaveJSProperty('offsetWidth', width)
  }

  async take(state: string) {
    // The host follows the height of the view a moment later
    await this.page.waitForTimeout(400)
    await this.page.screenshot({ path: picture(`mcp/${state}`), fullPage: true })
  }

  get modelContext() {
    return this.page.getByRole('list', { name: 'What the Model Reads' }).getByRole('listitem')
  }
}

const test = base.extend<{ chat: Conversation }>({
  chat: async ({ page }, provide) => {
    // A script may catch what the policy forbids, and only Firefox logs that by itself
    await page.addInitScript(() => {
      addEventListener('securitypolicyviolation', ({ violatedDirective, blockedURI }) => {
        console.error(`The policy forbids ${blockedURI} for ${violatedDirective}`)
      })
    })
    const problems = watchForProblems(page)
    await provide(new Conversation(page))
    // What Chromium and Firefox say of a page of ours in a frame of ours
    expect(
      problems.filter((problem) => !/can (escape|remove) its sandboxing/.test(problem)),
    ).toEqual([])
  },
})

const latte = { lines: [{ item: 'latte', size: 'large' }] }
const mocha = { lines: [{ item: 'mocha' }] }
const isPlaced = /^Order \d+ Was Placed$/

test('the user places the order that the model opened', async ({ chat }) => {
  await chat.open()
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  await expect(order.getByRole('button', { name: 'Large Latte' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await chat.take('01-order')
  // A host blocks a font that is asked for by address
  const loaded = await order.evaluate(() =>
    [...document.fonts].filter(({ status }) => status === 'loaded').map(({ family }) => family),
  )
  expect(loaded.toSorted()).toEqual(['Covered By Your Grace', 'Libre Franklin'])

  await order.getByRole('button', { name: 'Latte Extras: None' }).click()
  await order.getByRole('button', { name: 'Honey, free' }).click()
  await chat.take('02-extras')
  // The Flow runs in the view, so nothing was asked of the server so far
  expect(await chat.calls()).toEqual([])

  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  await expect(order.getByRole('heading', { name: isPlaced })).toBeVisible()
  await expect(order.getByText('with honey')).toBeVisible()
  await chat.take('03-confirmed')
  // What the shop has of the order comes after it
  await expect
    .poll(() => chat.calls())
    .toMatchObject([
      { name: 'flow_ui_run', arguments: { type: 'handle', intentId: 'order.place' } },
      { name: 'flow_ui_run', arguments: { type: 'read', intentId: 'order.place' } },
    ])
  const report = chat.modelContext.last()
  await expect(report).toContainText('finished, in the state')
  // In the shop's words, and with no invitation to repeat them
  await expect(report).toContainText('was placed: 1 × Latte, large, with honey. Total $5.25')
  await expect(report).toContainText('so it is no news to them')
  await expect(report).not.toContainText('"props"')
})

test('a card alone in a chat says whose it is: with the mark, and with the name where there is room', async ({
  chat,
  page,
}) => {
  await chat.open({ origin: 'shared' })
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  const mark = order.locator('.card .shop-mark')
  const name = order.locator('.shop-sign-name')
  await expect(mark).toHaveCount(1)
  await expect(mark).toBeVisible()
  await expect(name).toBeVisible()
  await expectMarkAtEndOfTitle(order.locator('.card'))
  // The page says the name to a screen reader, and the card does not
  await expect(chat.card().getByRole('main')).toHaveCount(1)
  await expect(chat.card().getByRole('main', { name: 'Friendly Face', exact: true })).toBeVisible()
  expect(await order.locator('.card-head').ariaSnapshot()).toBe('- heading "Your Order" [level=2]')
  // Nor does a copy of it
  const copy = await order.locator('.card-head').evaluate((head) => {
    getSelection()!.selectAllChildren(head)
    return String(getSelection())
  })
  expect(copy.trim()).toBe('Your Order')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(name).toBeHidden()
  await expect(mark).toBeVisible()

  await order.getByRole('button', { name: /^Place Order/ }).click()
  await expect(order.getByRole('heading', { name: isPlaced })).toBeVisible()
  await chat.callTool('order_place', mocha)
  const strip = chat.card().getByRole('button', { name: /^Order \d+ Was Placed/ })
  await expect(strip).toHaveAttribute('aria-expanded', 'false')
  await expect(strip.locator('.shop-mark')).toBeVisible()
  await expect(strip.locator('.shop-mark-smile')).toHaveCSS('stroke', 'rgb(21, 22, 26)')
  await expect(mark).toBeHidden()
  // The card below an open strip has it
  await strip.click()
  await expect(mark).toBeVisible()
  await expect(chat.card().locator('.flow-strip .shop-mark')).toBeHidden()
})

/** Of a frame, in pixels. A card is as wide in the last one as in any wider one */
const frameWidths = [320, 360, 440, 560]

test('no title takes a line more for the mark and the name beside it', async ({ chat }) => {
  await chat.open()
  const { tracking, question, cancel } = await trackOrder(chat)
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order', 2)
  await order.getByRole('button', { name: /^Place Order/ }).click()
  const receipt = order.getByRole('heading', { name: isPlaced })
  const [orderId] = /\d+/.exec((await receipt.textContent())!)!
  await chat.callTool('order_cancel', { orderId })
  const asked = chat.flow('Cancel Order', 3)
  await chat.callTool('order_place', latte)
  const draft = chat.flow('Place Order', 4)

  /** How many lines the title has at each width */
  const measure = async (card: typeof tracking) => {
    const counts: number[] = []
    for (const width of frameWidths) {
      // oxlint-disable no-await-in-loop -- one after the other
      await chat.resizeFrames(width)
      await expectMarkAtEndOfTitle(card.locator('.card'))
      counts.push((await linesOf(card.locator('.card-title'))).length)
      // oxlint-enable no-await-in-loop
    }
    return counts
  }
  await expect(draft).toBeVisible()
  expect(await measure(tracking)).toEqual([1, 1, 1, 1])
  expect(await measure(order)).toEqual([2, 2, 2, 2])
  expect(await measure(draft)).toEqual([1, 1, 1, 1])
  await expect(asked).toBeVisible()
  expect(await measure(asked)).toEqual([2, 2, 1, 1])

  await cancel.click()
  await expect(question).toBeVisible()
  expect(await measure(question)).toEqual([2, 2, 2, 2])
  // The number does not stand alone
  expect(await linesOf(question.locator('.card-title'))).toEqual([
    'Cancel',
    expect.stringMatching(/^Order \d+\?$/),
  ])

  await draft.getByRole('button', { name: 'Add Item' }).click()
  const menu = chat.flow('Menu', 4)
  await expect(menu).toBeVisible()
  // Close leaves too little for one line in the narrowest
  expect(await measure(menu)).toEqual([2, 1, 1, 1])

  // With text at twice the size, no word breaks beside the mark and Close
  await chat.resizeFrames(320)
  await question.evaluate(({ ownerDocument }) => {
    ownerDocument.documentElement.style.fontSize = '200%'
  })
  expect((await linesOf(question.locator('.card-title'))).join(' ')).toMatch(/^Cancel Order \d+\?$/)
})

test('a strip keeps its lines beside the mark, and its sign stays in place as it opens', async ({
  chat,
}) => {
  await chat.open({ origin: 'shared' })
  const { tracking, question, cancel } = await trackOrder(chat)
  const strip = chat.card().locator('.flow-strip button')
  const titleLines = async () => (await linesOf(strip.locator('.flow-strip-title'))).length
  const place = () =>
    strip.evaluate((button) =>
      JSON.stringify([
        button.getBoundingClientRect(),
        button.querySelector('.plus-minus')!.getBoundingClientRect(),
      ]),
    )
  await expect(strip).toHaveAttribute('aria-expanded', 'false')
  for (const width of frameWidths) {
    // oxlint-disable no-await-in-loop -- one after the other
    await chat.resizeFrames(width)
    expect(await titleLines(), `${width}`).toBe(1)
    // oxlint-enable no-await-in-loop
  }

  await cancel.click()
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeVisible()
  await expect(strip).toHaveAccessibleName(/Was Cancelled \$5\.25 goes back to/)
  for (const width of [360, 390, 440, 560]) {
    // oxlint-disable no-await-in-loop -- one after the other
    await chat.resizeFrames(width)
    expect(await titleLines(), `${width}`).toBe(1)
    expect(await linesOf(strip.locator('.flow-strip-line')), `${width}`).toHaveLength(1)
    // oxlint-enable no-await-in-loop
  }
  await chat.resizeFrames(320)
  const before = await place()
  await strip.click()
  await expect(strip).toHaveAttribute('aria-expanded', 'true')
  expect(await place()).toBe(before)
})

test('the mark of a strip has the color of the text in the colors of the system', async ({
  chat,
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'Safari has no forced colors')
  await page.emulateMedia({ forcedColors: 'active', colorScheme: 'dark' })
  await chat.open({ origin: 'shared', theme: 'dark' })
  await trackOrder(chat)
  const strip = chat.card().locator('.flow-strip button')
  await expect(strip.locator('.shop-mark')).toBeVisible()
  const [text, cups, smile] = await strip.evaluate((button) => {
    const styleOf = (part: string) => getComputedStyle(button.querySelector(part)!)
    return [
      styleOf('.flow-strip-title').color,
      styleOf('.shop-mark-cups').fill,
      styleOf('.shop-mark-smile').stroke,
    ]
  })
  expect(cups).toBe(text)
  expect(smile).toBe(text)
})

test('the menu takes the place of the order until something is chosen', async ({ chat }) => {
  await chat.open()
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  const menu = chat.flow('Menu')
  const addItem = order.getByRole('button', { name: 'Add Item' })
  await addItem.click()
  await expect(menu).toBeFocused()
  await expect(chat.card().getByRole('article')).toHaveCount(1)
  await expect(chat.card().getByRole('button', { name: /^Place Order/ })).toHaveCount(0)
  await chat.expectFrameToFit()
  await chat.take('04-menu')

  await menu.getByRole('button', { name: 'Close' }).click()
  await expect(menu).toBeHidden()
  await expect(addItem).toBeFocused()
  await chat.expectFrameToFit()

  await addItem.click()
  await menu.getByRole('button', { name: 'Pastries' }).click()
  const choose = menu.getByRole('button', { name: 'Choose Butter Croissant' })
  await choose.click()
  await expect(menu.getByRole('heading', { name: 'Butter Croissant' })).toBeFocused()
  await menu.getByRole('button', { name: 'Back to Menu' }).click()
  await expect(choose).toBeFocused()
  await menu.getByRole('button', { name: 'Coffee' }).click()
  await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
  await menu.getByRole('button', { name: 'Large Cappuccino' }).click()
  await menu.getByRole('button', { name: 'Oat Milk, $0.75 more' }).click()
  await chat.take('05-item')
  await menu.getByRole('button', { name: 'Add Item: $5.75' }).click()
  await expect(menu).toBeHidden()
  await expect(order.getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(2)
  await expect(order.getByRole('button', { name: 'Place Order: $11.00' })).toBeEnabled()
  await expect(addItem).toBeFocused()
  await chat.expectFrameToFit()
})

test('an item of the menu that the model opened is ordered in the same view', async ({ chat }) => {
  await chat.open()
  await chat.callTool('menu_browse')
  const menu = chat.flow('Menu')
  await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
  await menu.getByRole('button', { name: 'One More Cappuccino' }).click()
  await menu.getByRole('button', { name: 'Order This: $9.00' }).click()
  await expect(
    chat.flow('Place Order').getByRole('button', { name: 'Place Order: $9.00' }),
  ).toBeVisible()
})

test('an order is tracked and cancelled in the view it was placed in', async ({ chat, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await chat.open({ theme: 'dark' })
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  await order.getByRole('button', { name: /^Place Order/ }).click()
  await order.getByRole('button', { name: 'Track Order' }).click()
  const tracking = chat.flow('Track Order')
  await expect(tracking.getByText('Received', { exact: true }).last()).toBeVisible()
  // As on the web page, so that everything has the same size
  await expect(tracking.getByRole('listitem').first()).toHaveCSS('box-sizing', 'border-box')
  await expect(chat.card().getByRole('button', { name: /^Order \d+ Was Placed/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(order.getByRole('button', { name: 'Track Order' })).toBeHidden()
  await chat.take('06-tracking')

  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  const question = chat.flow('Cancel Order')
  await expect(question).toBeFocused()
  await expect(tracking).toBeHidden()
  await chat.expectFrameToFit()
  await chat.take('07-cancel')
  await question.getByRole('button', { name: 'Keep Order' }).click()
  await expect(question).toBeHidden()
  await expect(tracking.getByText('Received', { exact: true }).last()).toBeVisible()
  await expect(tracking.getByRole('button', { name: 'Cancel Order' })).toBeFocused()
  await chat.expectFrameToFit()

  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await expect(question).toBeHidden()
  await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeFocused()
  await expect(
    chat.card().getByRole('button', { name: /^Order \d+ Was Cancelled \$5\.25 goes back to/ }),
  ).toBeVisible()
  await chat.take('07-cancelled')
})

/** Places an order and opens its tracker in a second card */
async function trackOrder(chat: Conversation) {
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  await order.getByRole('button', { name: /^Place Order/ }).click()
  const receipt = order.getByRole('heading', { name: isPlaced })
  const [orderId] = /\d+/.exec((await receipt.textContent())!)!
  await chat.callTool('order_track', { orderId })
  return {
    tracking: chat.flow('Track Order', 1),
    question: chat.flow('Cancel Order', 1),
    cancel: chat.flow('Track Order', 1).getByRole('button', { name: 'Cancel Order' }),
  }
}

/** Whether the shop was asked to do what a Flow asks about, such as to cancel an order */
const isConfirmed = async (chat: Conversation, intentId: string) =>
  (await chat.calls()).some(
    ({ arguments: call }) =>
      call['intentId'] === intentId && JSON.stringify(call).includes('"type":"CONFIRM"'),
  )

/** Stops the time of the page, so that the presses are 150 milliseconds apart however slow the test is */
const stopTime = async ({ clock }: Page) => clock.pauseAt(Date.now() + 5000)

test.describe('a double press does not go on into what takes the place of the card', () => {
  test.beforeEach(async ({ chat, page }) => {
    await page.clock.install()
    await chat.open()
  })

  test('on Cancel Order', async ({ chat, page }) => {
    const { tracking, question, cancel } = await trackOrder(chat)
    await cancel.dblclick()
    await expect(question).toBeVisible()
    await question.getByRole('button', { name: 'Keep Order' }).click()
    await expect(cancel).toBeFocused()

    await stopTime(page)
    await page.clock.runFor(1000)
    await cancel.click()
    await expect(question).toBeFocused()
    await page.clock.runFor(150)
    // Its button stands under the pointer when the conversation is scrolled to its end
    const confirm = question.getByRole('button', { name: 'Cancel Order' })
    await confirm.click({ force: true })
    await page.clock.runFor(150)
    await confirm.click({ force: true })
    await expect(question.getByRole('heading', { name: /^Cancel Order \d+\?$/ })).toBeVisible()
    await expect(question).toBeFocused()
    expect(await isConfirmed(chat, 'order.cancel')).toBe(false)

    await page.clock.runFor(500)
    await confirm.click()
    await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
    expect(await isConfirmed(chat, 'order.cancel')).toBe(true)
  })

  test('on Cancel Order, when the question is slow to come or the first press is long', async ({
    chat,
    page,
  }) => {
    const { question, cancel } = await trackOrder(chat)
    const confirm = question.getByRole('button', { name: 'Cancel Order' })
    await expect(cancel).toBeVisible()
    await stopTime(page)
    const letGo = await chat.holdCalls('order.cancel')
    await cancel.click()
    await page.clock.runFor(900)
    letGo()
    await expect(question).toBeFocused()
    await page.clock.runFor(50)
    await confirm.click({ force: true })
    await expect(question).toBeFocused()

    await page.clock.runFor(500)
    await question.getByRole('button', { name: 'Keep Order' }).click()
    await expect(cancel).toBeFocused()
    await page.clock.runFor(1000)
    // Told only while the button is held, the tracker's height would move the button away from under the pointer
    await chat.expectFrameToFit(1, () => page.clock.runFor(50))
    await cancel.hover()
    await page.mouse.down()
    await page.clock.runFor(600)
    await page.mouse.up()
    await expect(question).toBeFocused()
    await page.clock.runFor(150)
    await confirm.click({ force: true })
    await expect(question).toBeFocused()
    expect(await isConfirmed(chat, 'order.cancel')).toBe(false)
  })

  test('on Add Item, in the order and in the menu', async ({ chat, page }) => {
    await chat.callTool('order_place', latte)
    const order = chat.flow('Place Order')
    const menu = chat.flow('Menu')
    await expect(order).toBeVisible()
    await stopTime(page)
    await order.getByRole('button', { name: 'Add Item' }).click()
    await expect(menu).toBeFocused()
    await page.clock.runFor(150)
    const choose = menu.getByRole('button', { name: 'Choose Mocha' })
    await choose.click({ force: true })
    await expect(menu).toBeFocused()
    await expect(choose).toBeVisible()

    await page.clock.runFor(500)
    await choose.click()
    await menu.getByRole('button', { name: /^Add Item/ }).click()
    await expect(menu).toBeHidden()
    await page.clock.runFor(150)
    await order.getByRole('button', { name: /^Place Order/ }).click({ force: true })
    await expect(order.getByRole('button', { name: 'Add Item' })).toBeFocused()
    await expect(order.getByRole('button', { name: 'Place Order: $10.50' })).toBeEnabled()
    expect(await isConfirmed(chat, 'order.place')).toBe(false)
  })
})

test('the keyboard stays in the question, and goes back to the tracker with it', async ({
  chat,
  page,
}) => {
  await page.clock.install()
  await chat.open()
  const { question, cancel } = await trackOrder(chat)
  await cancel.focus()
  await stopTime(page)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(question).toBeFocused()
  // Close stands beside the title, in a wide card too, and beside the mark and the name of the shop
  const isTitleClear = await question.evaluate((article) => {
    const text = document.createRange()
    text.selectNodeContents(article.querySelector('.card-title')!)
    const close = article.querySelector('.close-button')!.getBoundingClientRect()
    return [...text.getClientRects()].every(
      ({ right, top, bottom }) => right <= close.left || bottom <= close.top || top >= close.bottom,
    )
  })
  expect(isTitleClear).toBe(true)
  const signBox = (await question.locator('.shop-sign').boundingBox())!
  const closeBox = (await question.getByRole('button', { name: 'Close' }).boundingBox())!
  expect(signBox.x + signBox.width).toBeLessThanOrEqual(closeBox.x)
  for (const name of ['Close', 'Keep Order', 'Cancel Order']) {
    await page.keyboard.press('Tab')
    await expect(question.getByRole('button', { name })).toBeFocused()
  }
  await page.keyboard.press('Shift+Tab')
  // Longer than a double press of a key
  await page.clock.runFor(1000)
  await page.keyboard.press('Enter')
  await expect(question).toBeHidden()
  await expect(cancel).toBeFocused()
  expect(await isConfirmed(chat, 'order.cancel')).toBe(false)
})

test('the question stays until the tracker can say that the order is cancelled', async ({
  chat,
}) => {
  await chat.open()
  const { tracking, question, cancel } = await trackOrder(chat)
  await cancel.click()
  await expect(question).toBeVisible()
  // In the card itself, as the host's page scrolls
  const places = () =>
    question.evaluate((article) =>
      ['.card', '.shop-sign', '.card-title'].map((part) =>
        JSON.stringify(article.querySelector(part)!.getBoundingClientRect()),
      ),
    )
  const before = await places()
  const seenStatuses = await chat.watchStatus(1)
  const letGo = await chat.holdCalls('order.track')
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await chat.expectLastCallOf('order.track')
  await expect(question.getByRole('button', { name: 'Cancelling' })).toBeVisible()
  await expect(question.getByRole('heading', { name: /^Cancel Order \d+\?$/ })).toBeVisible()
  await expect(question.getByRole('button', { name: 'Close' })).toHaveCount(0)
  // Nothing moves into the place of Close
  expect(await places()).toEqual(before)
  await expect(tracking).toBeHidden()
  await chat.expectFrameToFit(1)

  letGo()
  await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(question).toHaveCount(0)
  expect(await seenStatuses()).toEqual(['Cancelled'])
  await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeFocused()
  await chat.expectFrameToFit(1)
})

test('the question stays in the same way when the order is kept, and goes at once when it is closed', async ({
  chat,
}) => {
  await chat.open()
  const { tracking, question, cancel } = await trackOrder(chat)
  await cancel.click()
  await expect(question).toBeVisible()
  const letGo = await chat.holdCalls('order.track')
  const keep = question.getByRole('button', { name: 'Keep Order' })
  await keep.click()
  await chat.expectLastCallOf('order.track')
  await expect(keep).toHaveAttribute('aria-busy', 'true')
  await expect(keep).toBeFocused()
  await expect(question.getByRole('button', { name: 'Cancel Order' })).toBeDisabled()
  await expect(tracking).toBeHidden()
  letGo()
  await expect(question).toHaveCount(0)
  await expect(tracking.getByText('Received', { exact: true }).last()).toBeVisible()
  await expect(cancel).toBeFocused()

  await cancel.click()
  // What opens it names the tracker too
  await expect(question).toBeVisible()
  const letGoAgain = await chat.holdCalls('order.track')
  await question.getByRole('button', { name: 'Close' }).click()
  await chat.expectLastCallOf('order.track')
  await expect(question).toHaveCount(0)
  await expect(tracking.getByText('Received', { exact: true }).last()).toBeVisible()
  letGoAgain()
})

test('the menu stays with the chosen item at work until the order has it', async ({ chat }) => {
  await chat.open()
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  const menu = chat.flow('Menu')
  await order.getByRole('button', { name: 'Add Item' }).click()
  await menu.getByRole('button', { name: 'Choose Mocha' }).click()
  const letGo = await chat.holdCalls('order.place')
  const addItem = menu.getByRole('button', { name: 'Add Item: $5.25' })
  await addItem.click()
  await chat.expectLastCallOf('order.place')
  await expect(addItem).toHaveAttribute('aria-busy', 'true')
  await expect(menu.getByRole('heading', { name: 'Mocha' })).toBeVisible()
  await expect(menu.getByRole('button', { name: 'Close' })).toHaveCount(0)
  await expect(order).toBeHidden()
  await chat.expectFrameToFit()

  letGo()
  await expect(menu).toHaveCount(0)
  await expect(order.getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(2)
  await expect(order.getByRole('button', { name: 'Add Item' })).toBeFocused()
})

test('a card that is drawn again while a question is open shows the question', async ({ chat }) => {
  await chat.open({ keepsState: true })
  const { tracking, question, cancel } = await trackOrder(chat)
  await cancel.click()
  await expect(question).toBeVisible()
  await chat.drawAgain(1)
  await expect(question.getByRole('button', { name: 'Keep Order' })).toBeVisible()
  await expect(tracking).toBeHidden()
  await chat.expectFrameToFit(1)
  await question.getByRole('button', { name: 'Keep Order' }).click()
  await expect(tracking).toBeFocused()
})

test('a card with the menu in it collapses to one strip, and opens to the menu', async ({
  chat,
}) => {
  await chat.open({ origin: 'shared' })
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  const menu = chat.flow('Menu')
  await order.getByRole('button', { name: 'Add Item' }).click()
  await expect(menu).toBeVisible()
  await chat.callTool('order_place', mocha)
  const strip = chat.card().getByRole('button', { name: /^Your Order 1 × Latte, large/ })
  await expect(strip).toHaveAttribute('aria-expanded', 'false')
  await expect(menu).toBeHidden()
  await chat.expectFrameToFit()

  await strip.click()
  await expect(menu).toBeVisible()
  await expect(order.getByRole('button', { name: 'Add Item' })).toBeHidden()
  await chat.take('12-strip-above-the-menu')
  await menu.getByRole('button', { name: 'Close' }).click()
  await expect(strip).toHaveAttribute('aria-expanded', 'true')
  await expect(order.getByRole('button', { name: 'Add Item' })).toBeFocused()
})

test('a card with the menu in it closes when it is replaced', async ({ chat }) => {
  await chat.open({ origin: 'shared' })
  const { instanceId: replaces } = await chat.callTool('order_place', latte)
  await chat.flow('Place Order').getByRole('button', { name: 'Add Item' }).click()
  await expect(chat.flow('Menu')).toBeVisible()
  await chat.callTool('order_place', { ...mocha, replaces })
  await expect(chat.card().getByText('There is a newer one below.')).toBeVisible()
  await expect(chat.card().getByRole('article')).toHaveCount(0)
  await chat.expectFrameToFit()
})

test('an order that is tracked or cancelled in another card collapses, and says what became of it', async ({
  chat,
}) => {
  await chat.open({ origin: 'shared' })
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  await order.getByRole('button', { name: /^Place Order/ }).click()
  const receipt = order.getByRole('heading', { name: isPlaced })
  await expect(receipt).toBeVisible()
  const [orderId] = /\d+/.exec((await receipt.textContent())!)!

  await chat.callTool('order_track', { orderId })
  await expect(chat.flow('Track Order', 1)).toBeVisible()
  const strip = chat.card(0).getByRole('button', { name: `Order ${orderId} Was` })
  await expect(strip).toHaveAttribute('aria-expanded', 'false')
  await expect(strip).toHaveAccessibleName(/Was Placed/)

  await chat.callTool('order_cancel', { orderId })
  const question = chat.flow('Cancel Order', 2)
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await expect(question.getByRole('heading', { name: 'Is Cancelled' })).toBeVisible()
  await expect(strip).toHaveAccessibleName(/Was Cancelled \$5\.25 goes back to/)
  await expect(
    chat.flow('Track Order', 1).getByRole('heading', { name: 'Cancelled' }),
  ).toBeVisible()
  await chat.take('10-cancelled-in-another-card')
})

test('the card of a cancellation says what became of the order, also when it is closed and drawn again', async ({
  chat,
}) => {
  await chat.open({ keepsState: true })
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  await order.getByRole('button', { name: /^Place Order/ }).click()
  const [orderId] = /\d+/.exec(
    (await order.getByRole('heading', { name: isPlaced }).textContent())!,
  )!
  await chat.callTool('order_cancel', { orderId })
  const question = chat.flow('Cancel Order', 1)
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await question.getByRole('button', { name: 'Done' }).click()
  const ended = chat.card(1).getByRole('status')
  const text = `Order ${orderId} Is Cancelled $5.25 goes back to Visa ending 4242.`
  await expect(ended).toHaveText(text)
  await chat.take('11-closed-after-cancelling')
  await chat.drawAgain(1)
  await expect(ended).toHaveText(text)
})

test('a question that is drawn again without its state finds the order cancelled', async ({
  chat,
}) => {
  await chat.open()
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  await order.getByRole('button', { name: /^Place Order/ }).click()
  const [orderId] = /\d+/.exec(
    (await order.getByRole('heading', { name: isPlaced }).textContent())!,
  )!
  await chat.callTool('order_cancel', { orderId })
  const question = chat.flow('Cancel Order', 1)
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await expect(question.getByRole('heading', { name: 'Is Cancelled' })).toBeVisible()
  await chat.drawAgain(1)
  await expect(
    question.getByRole('heading', { name: `Order ${orderId} Is Cancelled` }),
  ).toBeVisible()
})

test('a card that is replaced closes', async ({ chat }) => {
  await chat.open({ origin: 'shared' })
  const { instanceId: replaces } = await chat.callTool('order_place', latte)
  await expect(chat.flow('Place Order')).toBeVisible()
  await chat.callTool('order_place', { ...mocha, replaces })
  await expect(chat.card(0).getByText('There is a newer one below.')).toBeVisible()
  await expect(chat.flow('Place Order', 0)).toHaveCount(0)
  await expect(
    chat.flow('Place Order', 1).getByRole('button', { name: 'Place Order: $5.25' }),
  ).toBeVisible()
  await chat.take('08-replaced')
})

test('a separate one collapses', async ({ chat }) => {
  await chat.open({ origin: 'shared' })
  await chat.callTool('order_place', latte)
  await chat
    .flow('Place Order')
    .getByRole('button', { name: /^Place Order/ })
    .click()
  await expect(chat.flow('Place Order').getByRole('heading', { name: isPlaced })).toBeVisible()
  await chat.callTool('order_place', mocha)
  const strip = chat.card(0).getByRole('button', { name: /^Order \d+ Was Placed 1 × Latte, large/ })
  await expect(strip).toHaveAttribute('aria-expanded', 'false')
  await expect(
    chat.flow('Place Order', 0).getByRole('button', { name: 'Track Order' }),
  ).toBeHidden()
  await chat.take('09-strip')

  // The menu is another kind of thing, and leaves the order as it is
  await chat.callTool('menu_browse')
  await expect(chat.flow('Menu', 2)).toBeVisible()
  await expect(
    chat.flow('Place Order', 1).getByRole('button', { name: /^Place Order/ }),
  ).toBeVisible()
  await strip.click()
  await expect(
    chat.flow('Place Order', 0).getByRole('button', { name: 'Track Order' }),
  ).toBeVisible()
})

test('cards of different origins do not disturb each other', async ({ chat }) => {
  await chat.open()
  const { instanceId: replaces } = await chat.callTool('order_place', latte)
  await chat.callTool('order_place', { ...mocha, replaces })
  const [first, second] = [chat.flow('Place Order', 0), chat.flow('Place Order', 1)]
  await expect(second.getByRole('button', { name: /^Place Order/ })).toBeVisible()
  await expect(first.getByRole('button', { name: 'Place Order: $5.25' })).toBeVisible()
  await first.getByRole('button', { name: 'Small Latte' }).click()
  await expect(first.getByRole('button', { name: 'Place Order: $4.25' })).toBeVisible()
  await expect(second.getByRole('button', { name: 'Place Order: $5.25' })).toBeVisible()
})

test.describe('a card that is drawn again after the order shows the receipt', () => {
  const places: { name: string; settings: HostSettings }[] = [
    { name: 'with view state', settings: { keepsState: true } },
    { name: 'with localStorage', settings: { origin: 'shared' } },
  ]
  for (const { name, settings } of places) {
    test(name, async ({ chat }) => {
      await chat.open(settings)
      await chat.callTool('order_place', latte)
      const order = chat.flow('Place Order')
      await order.getByRole('button', { name: /^Place Order/ }).click()
      const receipt = order.getByRole('heading', { name: isPlaced })
      await expect(receipt).toBeVisible()
      const text = (await receipt.textContent())!
      await chat.drawAgain(0)
      await expect(order.getByRole('heading', { name: text })).toBeVisible()
      // It asked for the order again, and placed it once
      await expect
        .poll(async () => (await chat.calls()).map(({ arguments: { type } }) => type))
        .toEqual(['handle', 'read', 'read'])
    })
  }

  test('with neither, after a press', async ({ chat }) => {
    await chat.open()
    await chat.callTool('order_place', latte)
    const order = chat.flow('Place Order')
    const placeOrder = order.getByRole('button', { name: /^Place Order/ })
    await placeOrder.click()
    const receipt = order.getByRole('heading', { name: isPlaced })
    await expect(receipt).toBeVisible()
    const text = (await receipt.textContent())!
    await chat.drawAgain(0)
    // The host kept nothing, so the card is as the model opened it. Its key is the same, and so is the order
    await placeOrder.click()
    await expect(order.getByRole('heading', { name: text })).toBeVisible()
  })

  test('with neither, after two presses when the first payment was declined', async ({ chat }) => {
    await chat.open()
    await chat.callTool('order_place', { ...latte, paymentMethod: 'mastercard-0002' })
    const order = chat.flow('Place Order')
    const receipt = order.getByRole('heading', { name: isPlaced })
    const payTwice = async () => {
      await order.getByRole('button', { name: /^Place Order/ }).click()
      await expect(order.getByRole('alert')).toContainText('was declined')
      await order.getByRole('button', { name: /^Visa/ }).click()
      await order.getByRole('button', { name: /^Try Again/ }).click()
      await expect(receipt).toBeVisible()
      return receipt.textContent()
    }
    const placed = await payTwice()
    await chat.drawAgain(0)
    expect(await payTwice()).toBe(placed)
  })
})
