import type { Locator } from '@playwright/test'
import { doublePress, expect, test } from './coffee-shop.ts'

test(
  'orders in words, adds an item, pays, tracks and cancels',
  { tag: ['@mobile', '@dev-server'] },
  async ({ shop }) => {
    await shop.say('Order a large latte')
    const order = shop.flow('Place Order')
    await expect(order.getByRole('button', { name: 'Large Latte' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await order.getByRole('button', { name: 'Add Item' }).click()
    const menu = shop.overlay('Menu')
    await menu.getByRole('button', { name: 'Pastries' }).click()
    await menu.getByRole('button', { name: 'Choose Butter Croissant' }).click()
    await menu.getByRole('button', { name: 'Add Item: $3.75' }).click()
    await expect(menu).toBeHidden()
    await expect(order.getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(2)

    await order.getByRole('button', { name: 'Gift Card' }).click()
    const release = await shop.holdRequests()
    await order.getByRole('button', { name: 'Place Order: $9.00' }).click()
    await expect(order.getByRole('button', { name: 'Placing Order' })).toBeVisible()
    release()
    await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
    await expect(order.getByText(/Paid with Gift Card/)).toBeVisible()

    const tracking = await shop.track(order)
    await tracking.getByRole('button', { name: 'Cancel Order' }).click()
    const question = shop.overlay('Cancel Order')
    await question.getByRole('button', { name: 'Cancel Order' }).click()
    await expect(question).toBeHidden()
    await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
    await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeVisible()
  },
)

test('an order in words can be changed in words', async ({ shop }) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  await expect(order.getByRole('button', { name: 'Place Order: $5.25' })).toBeVisible()
  await shop.say('make it small')
  await expect(order.getByRole('button', { name: 'Small Latte' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
})

test('a declined payment is explained and can be tried again', async ({ shop }) => {
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  await order.getByRole('button', { name: /^Mastercard/ }).click()
  await order.getByRole('button', { name: /^Place Order/ }).click()
  await expect(order.getByRole('alert')).toContainText(/declined/i)
  await shop.expectProblem(/\/api\/orders: 402$/)

  await order.getByRole('button', { name: /^Visa/ }).click()
  await order.getByRole('button', { name: /^Try Again/ }).click()
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
  await expect(order.getByText(/Paid with Visa/)).toBeVisible()
})

test('an order that is kept can still be cancelled', async ({ shop }) => {
  const tracking = await shop.track(await shop.order())
  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  await shop.overlay('Cancel Order').getByRole('button', { name: 'Keep Order' }).click()
  await expect(shop.overlay('Cancel Order')).toBeHidden()
  await expect(tracking.getByRole('button', { name: 'Cancel Order' })).toBeVisible()
})

test(
  'an item gets its size and quantity in the menu, and more of the same counts up its line',
  { tag: '@mobile' },
  async ({ shop }) => {
    await shop.say('Order a latte')
    const order = shop.flow('Place Order')
    const menu = shop.overlay('Menu')
    const lines = order.getByRole('list', { name: 'Items' }).getByRole('listitem')
    const addCappuccino = async (quantity: number, total: string) => {
      await order.getByRole('button', { name: 'Add Item' }).click()
      await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
      await expect(menu.getByRole('button', { name: 'Add Item: $4.50' })).toBeVisible()
      await menu.getByRole('button', { name: 'Large Cappuccino' }).click()
      for (let more = 1; more < quantity; more += 1) {
        await menu.getByRole('button', { name: 'One More Cappuccino' }).click()
      }
      await menu.getByRole('button', { name: `Add Item: ${total}` }).click()
      await expect(menu).toBeHidden()
      await expect(lines).toHaveCount(2)
    }
    await addCappuccino(2, '$10.00')
    await expect(order.getByRole('button', { name: 'Place Order: $14.75' })).toBeVisible()
    await addCappuccino(1, '$5.00')
    await expect(order.getByRole('button', { name: 'Large Cappuccino' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(lines.last()).toContainText('3 of Cappuccino')
    await expect(order.getByRole('button', { name: 'Place Order: $19.75' })).toBeVisible()
  },
)

test(
  'an item of the menu by itself is ordered with one press',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await shop.say('Show me the menu')
    const menu = shop.flow('Menu')
    await menu.getByRole('button', { name: 'Choose Mocha' }).click()
    await menu.getByRole('button', { name: 'Back to Menu' }).click()
    await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
    await menu.getByRole('button', { name: 'Large Cappuccino' }).click()
    await menu.getByRole('button', { name: 'One More Cappuccino' }).click()
    await menu.getByRole('button', { name: 'Order This: $10.00' }).dblclick()
    const order = shop.flow('Place Order')
    await expect(order.getByRole('button', { name: 'Place Order: $10.00' })).toBeVisible()
    await expect(order.getByText('2 of Cappuccino')).toBeAttached()
    await expect(menu.getByText('Cappuccino, large')).toBeVisible()
    await page.waitForTimeout(doublePress)
    await expect(shop.conversation.getByRole('article', { name: 'Place Order' })).toHaveCount(1)
  },
)

test('"order it" in the chat orders the item of the menu, as its button does', async ({ shop }) => {
  await shop.say('Show me the menu')
  await shop.flow('Menu').getByRole('button', { name: 'Choose Mocha' }).click()
  await shop.say('make it large')
  await expect(shop.flow('Menu').getByRole('button', { name: 'Order This: $5.75' })).toBeVisible()
  await shop.say('order it')
  const order = shop.flow('Place Order')
  await expect(order.getByRole('button', { name: 'Place Order: $5.75' })).toBeVisible()
  await shop.page.waitForTimeout(doublePress)
  await expect(shop.conversation.getByRole('article', { name: 'Place Order' })).toHaveCount(1)
})

test(
  'an item chosen in the menu by itself is in view with its button, and so is the list after it',
  { tag: '@mobile' },
  async ({ shop }) => {
    await shop.say('Show me the menu')
    const menu = shop.flow('Menu')
    for (const name of ['Espresso', 'Cappuccino', 'Cold Brew']) {
      const choose = menu.getByRole('button', { name: `Choose ${name}` })
      await choose.click()
      await expect(menu.getByRole('heading', { name })).toBeInViewport({ ratio: 1 })
      await expect(menu.getByRole('button', { name: /^Order This/ })).toBeInViewport({ ratio: 1 })
      await menu.getByRole('button', { name: 'Back to Menu' }).click()
      // Not all of it, as positions are rounded to pixels
      await expect(choose).toBeInViewport({ ratio: 0.95 })
    }
  },
)

test(
  'a double click on Choose shows the item, and does nothing in it',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await shop.say('Order a latte')
    await shop.flow('Place Order').getByRole('button', { name: 'Add Item' }).click()
    const menu = shop.overlay('Menu')
    await page.waitForTimeout(doublePress)
    for (const name of ['Espresso', 'Latte', 'Cappuccino', 'Mocha', 'Cold Brew']) {
      await menu.getByRole('button', { name: `Choose ${name}` }).dblclick()
      await expect(menu.getByRole('heading', { name })).toBeVisible()
      await page.waitForTimeout(doublePress)
      await expect(menu.getByRole('button', { name: `Medium ${name}` })).toHaveAttribute(
        'aria-pressed',
        'true',
      )
      await expect(menu.getByText(`1 of ${name}`)).toBeAttached()
      await menu.getByRole('button', { name: 'Back to Menu' }).click()
    }
  },
)

test('a double click opens the menu, and does not close it again', async ({ shop }) => {
  await shop.say('Order a large latte')
  await shop.flow('Place Order').getByRole('button', { name: 'Add Item' }).dblclick()
  const menu = shop.overlay('Menu')
  await expect(menu).toBeVisible()
  await shop.page.waitForTimeout(700)
  await expect(menu).toBeVisible()
})

const boxOf = async (locator: Locator) => (await locator.boundingBox())!

test('the card of an overlay fills it, with Close on the line of its title', async ({ shop }) => {
  const tracking = await shop.track(await shop.order())
  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  const question = shop.overlay('Cancel Order')
  await expect(question).toHaveClass(/(^| )if-dialog-modal( |$)/)
  await expect(question).toHaveCSS('border-radius', '4px')
  const closeButton = question.locator('.if-dialog-close').getByRole('button', { name: 'Close' })
  await expect(closeButton).toHaveClass('close-button')
  await expect(closeButton).toHaveText('')
  // An overlay without a card is white, and so is the mark
  await expect(closeButton).toHaveCSS('background-color', 'rgb(35, 55, 198)')
  const [dialog, card, title, close] = await Promise.all([
    boxOf(question),
    boxOf(question.locator('.if-dialog-panel > .card')),
    boxOf(question.getByRole('heading')),
    boxOf(closeButton),
  ])
  expect(card).toEqual(dialog)
  expect(close.y).toBeLessThan(title.y)
  expect(close.y + close.height).toBeGreaterThan(title.y + 40)
})

test.describe('an order cancelled in words', () => {
  // "My order" is the latest one, and the tests beside these order as Alex
  test.describe.configure({ mode: 'serial' })
  test.beforeEach(async ({ shop, page }) => {
    await page.setExtraHTTPHeaders({ 'x-demo-user': 'sam' })
    await shop.order()
    await shop.say('cancel my order')
  })

  test('says so, with the keyboard alone', async ({ shop, page }) => {
    // Both halves of the double press at one moment, however long the server takes in between. React has the
    // clock in place of a 0
    const setTimeOfPresses = (milliseconds: number) =>
      page.evaluate((time) => {
        Object.defineProperty(Event.prototype, 'timeStamp', { configurable: true, get: () => time })
      }, milliseconds)
    await setTimeOfPresses(1000)
    const question = shop.overlay('Cancel Order')
    await question.getByRole('button', { name: 'Cancel Order' }).press('Enter')
    const done = question.getByRole('button', { name: 'Done' })
    await expect(done).toBeFocused()
    await page.keyboard.press('Enter')
    await page.waitForTimeout(doublePress)
    await expect(question.getByRole('heading', { name: /Is Cancelled$/ })).toBeVisible()
    await setTimeOfPresses(1000 + doublePress)
    await page.keyboard.press('Enter')
    await expect(question).toBeHidden()
    await expect(
      shop.conversation.getByText(/Order \d+ is cancelled\. \$5\.25 goes back to Amex/),
    ).toBeInViewport()
    await expect(shop.flow('Place Order').getByRole('heading')).toHaveText(/^Order \d+ Was Placed$/)
  })

  test('still says so after a double click', async ({ shop, page }) => {
    const question = shop.overlay('Cancel Order')
    await question.getByRole('button', { name: 'Cancel Order' }).dblclick({ delay: 100 })
    await page.waitForTimeout(doublePress)
    await expect(question.getByRole('heading', { name: /Is Cancelled$/ })).toBeVisible()
  })
})

test('a double click on Remove takes one line off', async ({ shop, page }) => {
  await shop.say('a large latte and a mocha')
  const order = shop.flow('Place Order')
  await order.getByRole('button', { name: 'Remove Latte' }).dblclick()
  await page.waitForTimeout(doublePress)
  await expect(order.getByRole('button', { name: 'Remove Mocha' })).toBeVisible()
})

test('one prompt can hold a whole order, and nothing opens before a question is answered', async ({
  shop,
}) => {
  await shop.say('a large latte, two croissants and a frappe')
  const choices = shop.conversation.getByRole('list', { name: 'Choices' })
  await expect(choices).toBeVisible()
  await expect(shop.conversation.getByText(/“frappe”|"frappe"/).last()).toBeVisible()
  await expect(shop.conversation.getByRole('article')).toHaveCount(0)
  await choices.getByRole('button').first().click()
  const order = shop.flow('Place Order')
  await expect(order.getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(2)
  await shop.say('add a mocha')
  await expect(order.getByRole('list', { name: 'Items' }).getByRole('listitem')).toHaveCount(3)
  await expect(shop.conversation.getByRole('article')).toHaveCount(1)
})

test('a double click on Order Again opens one order', async ({ shop, page }) => {
  const tracking = await shop.track(await shop.order())
  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  await shop.overlay('Cancel Order').getByRole('button', { name: 'Cancel Order' }).click()
  await tracking.getByRole('button', { name: 'Order Again' }).dblclick()
  await expect(shop.flow('Place Order').getByRole('heading')).toHaveText('Your Order')
  await page.waitForTimeout(500)
  await expect(shop.conversation.getByRole('heading', { name: 'Your Order' })).toHaveCount(1)
})
