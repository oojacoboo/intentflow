import type { Page } from '@playwright/test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { FlowSnapshot } from '@intentflow/core'
import { base, expect, picture, watchForProblems } from './coffee-shop.ts'

/** The view of a Flow in an MCP host, after the model called the tool that opens it */
class FlowView {
  readonly page: Page

  constructor(page: Page) {
    this.page = page
  }

  async open(tool: string, input: object = {}, theme = 'light') {
    const query = new URLSearchParams({ tool, arguments: JSON.stringify(input), theme })
    await this.page.goto(`./?${query}`)
  }

  get frame() {
    return this.page.frameLocator('iframe')
  }

  flow(title: string) {
    return this.frame.getByRole('article', { name: title })
  }

  /** What the view asked the host to call, as the JSON of each call */
  get calls() {
    return this.page.getByRole('list', { name: 'Calls From the View' }).getByRole('listitem')
  }

  async take(state: string) {
    // The host follows the height of the view a moment later
    await this.page.waitForTimeout(400)
    await this.page.screenshot({
      path: picture(`mcp/${state}`),
      fullPage: true,
    })
  }

  get modelContext() {
    return this.page.getByRole('list', { name: 'What the Model Reads' }).getByRole('listitem')
  }
}

const test = base.extend<{ view: FlowView }>({
  view: async ({ page }, provide) => {
    // A script may catch what the policy forbids, and only Firefox logs that by itself
    await page.addInitScript(() => {
      addEventListener('securitypolicyviolation', ({ violatedDirective, blockedURI }) => {
        console.error(`The policy forbids ${blockedURI} for ${violatedDirective}`)
      })
    })
    const problems = watchForProblems(page)
    await provide(new FlowView(page))
    expect(problems).toEqual([])
  },
})

const latte = { lines: [{ item: 'latte', size: 'large' }] }

test('the user places the order that the model opened', async ({ view, baseURL }) => {
  await view.open('order_place', latte)
  const order = view.flow('Place Order')
  await expect(order.getByRole('button', { name: 'Large Latte' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await view.take('01-order')
  // A host blocks a font that is asked for by address
  const loaded = await order.evaluate(() =>
    [...document.fonts].filter(({ status }) => status === 'loaded').map(({ family }) => family),
  )
  expect(loaded.toSorted()).toEqual(['Covered By Your Grace', 'Libre Franklin'])

  await order.getByRole('button', { name: 'Place Order: $5.25' }).click()
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
  await view.take('02-confirmed')

  const calls = (await view.calls.allTextContents()).map((call) => JSON.parse(call))
  const click = calls.find(({ arguments: { message } }) => message.type === 'event')
  expect(click).toMatchObject({
    name: 'flow_ui_event',
    arguments: { viewTokens: [expect.any(String)], message: { event: { type: 'CONFIRM' } } },
  })
  await expect(view.modelContext.last()).toContainText('Status: finished')

  // The model asks later, over a connection of its own
  const client = new Client(
    { name: 'model', version: '1.0.0' },
    { versionNegotiation: { mode: 'auto' } },
  )
  await client.connect(new StreamableHTTPClientTransport(new URL('mcp', baseURL)))
  const { instanceId } = click.arguments.message
  const read = await client.callTool({ name: 'flow_get', arguments: { instanceId } })
  expect(read.structuredContent as unknown as FlowSnapshot).toMatchObject({ state: 'confirmed' })

  // Without the token, which only the view got, the same call does nothing
  const { viewTokens: _tokens, ...forged } = click.arguments
  const refused = await client.callTool({ name: 'flow_ui_event', arguments: forged })
  expect(refused).toMatchObject({
    isError: true,
    structuredContent: { errors: [{ code: 'PERMISSION_DENIED' }] },
  })
  await client.close()
})

test('the menu takes the place of the order until something is chosen', async ({ view }) => {
  await view.open('order_place', latte)
  const order = view.flow('Place Order')
  const menu = view.flow('Menu')
  const addItem = order.getByRole('button', { name: 'Add Item' })
  await addItem.click()
  await expect(menu).toBeVisible()
  await expect(menu).toBeFocused()
  await expect(order).toBeHidden()
  await view.take('03-menu')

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
  await view.take('06-item')
  await menu.getByRole('button', { name: 'Add Item: $5.00' }).click()
  await expect(menu).toBeHidden()
  await expect(order.getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(2)
  await expect(order.getByRole('button', { name: 'Place Order: $10.25' })).toBeVisible()
})

test('an item of the menu that the model opened is ordered in the same view', async ({ view }) => {
  await view.open('menu_browse')
  const menu = view.flow('Menu')
  await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
  await menu.getByRole('button', { name: 'One More Cappuccino' }).click()
  await menu.getByRole('button', { name: 'Order This: $9.00' }).click()
  await expect(
    view.flow('Place Order').getByRole('button', { name: 'Place Order: $9.00' }),
  ).toBeVisible()
})

test('an order is tracked and cancelled in the view it was placed in', async ({ view, page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await view.open('order_place', latte, 'dark')
  const order = view.flow('Place Order')
  await order.getByRole('button', { name: /^Place Order/ }).click()
  await order.getByRole('button', { name: 'Track Order' }).click()
  const tracking = view.flow('Track Order')
  await expect(tracking.getByText('Received', { exact: true }).last()).toBeVisible()
  // As on the web page, so that everything has the same size
  await expect(tracking.getByRole('listitem').first()).toHaveCSS('box-sizing', 'border-box')
  await view.take('04-tracking')

  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  const question = view.flow('Cancel Order')
  await expect(question).toBeVisible()
  await expect(tracking).toBeHidden()
  await view.take('05-cancel')
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeFocused()
})
