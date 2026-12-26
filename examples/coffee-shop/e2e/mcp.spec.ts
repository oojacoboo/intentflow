import type { FrameLocator, Page } from '@playwright/test'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { FlowSnapshot } from '@intentflow/core'
import { base, expect, picture, watchForProblems } from './coffee-shop.ts'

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
    const result = (await this.page.evaluate(
      ([tool, values]) => globalThis.testHost!.callTool(tool, values),
      [name, given] as const,
    )) as CallToolResult
    expect(result.isError).not.toBe(true)
    return result.structuredContent as unknown as FlowSnapshot
  }

  /** Takes a card away and shows it anew, as hosts do with one that was out of sight */
  drawAgain(position: number): Promise<void> {
    return this.page.evaluate((index) => globalThis.testHost!.drawAgain(index), position)
  }

  /** The view of the first call, or of a later one */
  card(position = 0): FrameLocator {
    return this.page.locator('#cards > section').nth(position).frameLocator('iframe')
  }

  flow(title: string, position = 0) {
    return this.card(position).getByRole('article', { name: title })
  }

  /** What the views asked the host to call, as the JSON of each call */
  async calls(): Promise<{ name: string; arguments: Record<string, unknown> }[]> {
    const list = this.page.getByRole('list', { name: 'Calls From the View' })
    return (await list.getByRole('listitem').allTextContents()).map((call) => JSON.parse(call))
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
  expect(await chat.calls()).toMatchObject([
    { name: 'flow_ui_run', arguments: { type: 'handle', intentId: 'order.place' } },
  ])
  await expect(chat.modelContext.last()).toContainText('Status: finished')
})

test('the menu stands below the order until something is chosen', async ({ chat }) => {
  await chat.open()
  await chat.callTool('order_place', latte)
  const order = chat.flow('Place Order')
  const menu = chat.flow('Menu')
  const addItem = order.getByRole('button', { name: 'Add Item' })
  await addItem.click()
  await expect(menu).toBeFocused()
  await expect(order).toBeVisible()
  await expect(order.getByRole('button', { name: /^Place Order/ })).toBeDisabled()
  const [above, below] = [await order.boundingBox(), await menu.boundingBox()]
  expect(below!.y).toBeGreaterThanOrEqual(above!.y + above!.height)
  await chat.take('04-menu')

  await menu.getByRole('button', { name: 'Close' }).click()
  await expect(menu).toBeHidden()
  await expect(addItem).toBeFocused()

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
  await chat.take('06-tracking')

  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  const question = chat.flow('Cancel Order')
  await expect(question).toBeVisible()
  await expect(tracking).toBeVisible()
  await chat.take('07-cancel')
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeFocused()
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
      expect(await chat.calls()).toHaveLength(1)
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
    await chat.callTool('order_place', { ...latte, paymentMethodId: 'mastercard-0002' })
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
