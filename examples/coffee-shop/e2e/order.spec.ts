import type { Locator } from '@playwright/test'
import {
  doublePress,
  expect,
  expectMarkAtEndOfTitle,
  linesOf,
  picture,
  test,
} from './coffee-shop.ts'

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
    await expect(
      shop.strip(/^Order \d+ Was Cancelled \$9\.00 goes back to Gift Card\.$/),
    ).toBeVisible()
    expect(await shop.feed()).toEqual(['Order a large latte', '[Place Order]', '[Track Order]'])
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

for (const [answer, atWork, status] of [
  ['Keep Order', 'Keep Order', 'Received'],
  ['Cancel Order', 'Cancelling', 'Cancelled'],
] as const) {
  const name = `after ${answer} the question stays as it is until the tracker has heard`
  test(name, { tag: '@mobile' }, async ({ shop, page }) => {
    const tracking = await shop.track(await shop.order())
    const cancel = tracking.getByRole('button', { name: 'Cancel Order' })
    await cancel.click()
    const question = shop.overlay('Cancel Order')
    const heading = question.getByRole('heading', { name: /^Cancel Order \d+\?$/ })
    const sizes = async () => Promise.all([boxOf(question), boxOf(heading)])
    const before = await sizes()
    const release = await shop.holdRequests('**/api/orders/*')
    const asked = page.waitForRequest('**/api/orders/*')
    await question.getByRole('button', { name: answer }).click()
    await asked
    await expect(question.getByRole('button', { name: atWork })).toHaveAttribute(
      'aria-busy',
      'true',
    )
    await expect(question.getByRole('button', { name: 'Close' })).toHaveCount(0)
    expect(await sizes()).toEqual(before)
    await page.keyboard.press('Escape')
    await expect(heading).toBeVisible()

    release()
    await expect(question).toBeHidden()
    await expect(tracking.getByText(status, { exact: true }).last()).toBeVisible()
    if (status === 'Received') await expect(cancel).toBeFocused()
    // The page keeps no second tracker of it
    await expect(shop.conversation.getByRole('article', { name: 'Track Order' })).toHaveCount(1)
  })
}

test('a reload before the tracker has heard of the yes loses nothing of it', async ({
  shop,
  page,
}) => {
  const tracking = await shop.track(await shop.order())
  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  const question = shop.overlay('Cancel Order')
  await expect(question).toBeVisible()
  const release = await shop.holdRequests('**/api/orders/*')
  const asked = page.waitForRequest('**/api/orders/*')
  await question.getByRole('button', { name: 'Cancel Order' }).click()
  await asked
  // The browser ends the request that the tracker waits for
  await page.reload()
  await expect(question.getByRole('button', { name: 'Cancelling' })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)

  release()
  await expect(question).toBeHidden()
  await expect(tracking.getByText('Cancelled', { exact: true })).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  // Safari and Firefox let the page say so too before it is gone. In Firefox, what it logged can be gone with the page
  // before the test has read it. The page that comes back can ask for the order twice at once and give up its first
  // request, which Safari reports only once that request is let go
  await shop.expectProblem(
    /orders\/\d+: (net::ERR_ABORTED|NS_BINDING_ABORTED|Load request cancelled)$|^"?IntentFlow \w+ failed.*( The shop cannot be reached| JSHandle@object Error$)/,
  )
})

test('Enter that is held on an answer does nothing to the tracker after it', async ({
  shop,
  page,
}) => {
  const tracking = await shop.track(await shop.order())
  const cancel = tracking.getByRole('button', { name: 'Cancel Order' })
  await cancel.click()
  const question = shop.overlay('Cancel Order')
  const release = await shop.holdRequests('**/api/orders/*')
  await question.getByRole('button', { name: 'Keep Order' }).focus()
  // Each `down` after the first is a repeat, as of a key that is held. It is held for longer than a double press takes
  const releasesAt = performance.now() + 700
  const isBack = () => cancel.evaluate((button) => button === document.activeElement)
  // oxlint-disable no-await-in-loop -- one after the other
  while (!(await isBack())) {
    await page.keyboard.down('Enter')
    if (performance.now() > releasesAt) release()
  }
  for (let repeat = 0; repeat < 5; repeat += 1) await page.keyboard.down('Enter')
  // oxlint-enable no-await-in-loop
  await page.keyboard.up('Enter')
  await expect(cancel).toBeFocused()
  await expect(question).toBeHidden()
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

test("each card has the shop's mark at the end of its title, and only the masthead has the name", async ({
  shop,
  page,
}) => {
  await shop.say('Show me the menu')
  await expect(shop.flow('Menu')).toBeVisible()
  const tracking = await shop.track(await shop.order())
  for (const card of [shop.flow('Menu').locator('.card'), tracking.locator('.card')]) {
    // oxlint-disable no-await-in-loop -- one after the other
    await expect(card.locator('.shop-mark')).toHaveCount(1)
    await expect(card.locator('.shop-mark')).toBeVisible()
    await expect(card.locator('.shop-sign-name')).toBeHidden()
    await expectMarkAtEndOfTitle(card)
    // oxlint-enable no-await-in-loop
  }
  const strip = shop.strip(/^Order \d+ Was Placed/)
  await expect(strip).toBeVisible()
  await expect(strip.locator('.shop-mark')).toBeHidden()
  await expect(page.getByRole('banner').locator('.shop-mark')).toBeVisible()

  // Close stays at the edge, with the mark inside of it
  await tracking.getByRole('button', { name: 'Cancel Order' }).click()
  const question = shop.overlay('Cancel Order')
  const [mark, close] = await Promise.all([
    boxOf(question.locator('.shop-mark')),
    boxOf(question.getByRole('button', { name: 'Close' })),
  ])
  expect(mark.x + mark.width).toBeLessThanOrEqual(close.x)
  expect(mark.y).toBeGreaterThan(close.y)
  expect(mark.y + mark.height).toBeLessThan(close.y + close.height)
  await expectMarkAtEndOfTitle(question.locator('.card'))
  // A modal is just as wide as the widest number takes
  const title = question.locator('.card-title')
  await title.evaluate((heading) => (heading.firstChild!.textContent = 'Cancel Order 4000?'))
  expect(await linesOf(title)).toEqual(['Cancel Order 4000?'])
})

test('the number of an order stays beside the mark on the smallest phones', async ({
  shop,
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  // Opened as wide as before, it has "Under the Hood" in the place of the conversation
  await page.reload()
  const card = (await shop.track(await shop.order())).locator('.card')
  for (const width of [320, 326, 332, 340]) {
    // oxlint-disable no-await-in-loop -- one after the other
    await page.setViewportSize({ width, height: 640 })
    expect(await linesOf(card.locator('.card-title')), `${width}`).toHaveLength(1)
    await expectMarkAtEndOfTitle(card)
    // oxlint-enable no-await-in-loop
  }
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
      shop.flow('Track Order').getByRole('heading', { name: 'Cancelled' }),
    ).toBeInViewport()
    await expect(
      shop.strip(/^Order \d+ Was Cancelled \$5\.25 goes back to Amex ending 1005\.$/),
    ).toBeVisible()
    // Where "cancel my order" was written
    await expect(shop.message).toBeFocused()
  })

  test('still says so after a double click', async ({ shop, page }) => {
    const question = shop.overlay('Cancel Order')
    await question.getByRole('button', { name: 'Cancel Order' }).dblclick({ delay: 100 })
    await page.waitForTimeout(doublePress)
    await expect(question.getByRole('heading', { name: /Is Cancelled$/ })).toBeVisible()
  })
})

test(
  'Track Order collapses the order, and the tracker is what is seen',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    const order = await shop.order()
    const tracking = await shop.track(order)
    await expect(shop.strip(/^Order \d+ Was Placed 1 × Latte, large\. \$5\.25\.$/)).toBeVisible()
    await expect(order.getByRole('button', { name: 'Track Order' })).toBeHidden()
    await expect(tracking.getByRole('heading', { name: /^Order \d+$/ })).toBeInViewport()
    const before = await shop.feed()
    expect(before).toEqual(['Order a large latte', '[Place Order]', '[Track Order]'])
    await page.reload()
    await expect(shop.strip(/^Order \d+ Was Placed/)).toBeVisible()
    expect(await shop.feed()).toEqual(before)
  },
)

test(
  "cancelled in words: the tracker is the last answer, and the order's strip says so",
  { tag: ['@mobile', '@dev-server'] },
  async ({ shop, page }) => {
    const order = await shop.order()
    const id = await shop.makeLatest(order)
    const dialog = await shop.cancelInWords()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()

    const tracking = shop.flow('Track Order')
    const strip = shop.strip(`Order ${id} Was Cancelled $5.25 goes back to Visa ending 4242.`)
    const isAsItShould = async () => {
      await expect(tracking.getByRole('heading', { name: 'Cancelled' })).toBeInViewport()
      await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeVisible()
      await expect(strip).toBeVisible()
      // No text beside them, and one tracker
      expect(await shop.feed()).toEqual([
        'Order a large latte',
        '[Place Order]',
        'cancel my order',
        '[Track Order]',
      ])
    }
    await isAsItShould()
    await page.reload()
    await isAsItShould()

    await strip.click()
    await expect(order.getByRole('heading')).toHaveText(`Order ${id} Was Cancelled`)
    await expect(order.locator('.card').getByRole('button')).toHaveCount(0)
    await expect(order.locator('.card').getByText('$5.25 goes back to')).toBeVisible()
  },
)

test('a reload while the dialog says that an order is cancelled: it ends in the same way', async ({
  shop,
  page,
}) => {
  await shop.makeLatest(await shop.order())
  const dialog = await shop.cancelInWords()
  await page.reload()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(
    shop.flow('Track Order').getByRole('heading', { name: 'Cancelled' }),
  ).toBeInViewport()
  await expect(shop.strip(/^Order \d+ Was Cancelled/)).toBeVisible()
})

test('an order that was cancelled somewhere else says so after a reload', async ({
  shop,
  page,
}) => {
  const order = await shop.order()
  const id = await shop.makeLatest(order)
  const cancelled = await page.request.post(`api/orders/${id}/cancellation`)
  expect(cancelled.ok()).toBe(true)
  await expect(order.getByRole('heading')).toHaveText(`Order ${id} Was Placed`)
  await page.reload()
  await expect(order.getByRole('heading')).toHaveText(`Order ${id} Was Cancelled`)
  await expect(order.getByRole('button')).toHaveCount(0)
})

for (const [width, height] of [
  [320, 640],
  [375, 553],
  [390, 844],
  [1280, 640],
] as const) {
  test(`what the customer waits for is in view, at ${width} by ${height}`, async ({
    shop,
    page,
  }) => {
    await page.setViewportSize({ width, height })
    // Under the Hood is open or not by the size it starts with
    await page.reload()
    const order = await shop.order()
    const tracking = await shop.track(order)
    // The strip above has the focus that was on Track Order
    const strip = shop.strip(/^Order \d+ Was Placed/)
    await expect(strip).toBeInViewport({ ratio: 1 })
    const masthead = (await page.getByRole('banner').boundingBox())!
    expect((await strip.boundingBox())!.y).toBeGreaterThanOrEqual(masthead.y + masthead.height)
    await expect(tracking.getByRole('heading', { name: /^Order \d+$/ })).toBeInViewport()

    await tracking.getByRole('button', { name: 'Cancel Order' }).click()
    await shop.overlay('Cancel Order').getByRole('button', { name: 'Cancel Order' }).click()
    await expect(tracking.getByRole('button', { name: 'Order Again' })).toBeAttached()
    await expect(tracking.getByRole('heading', { name: /^Order \d+$/ })).toBeInViewport({
      ratio: 1,
    })
    await expect(tracking.getByRole('heading', { name: 'Cancelled' })).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: picture(`cancelled-in-view-${width}`) })
  })
}

test('a question whose order was cancelled somewhere else answers itself', async ({
  shop,
  page,
}) => {
  const id = await shop.makeLatest(await shop.order())
  await shop.say('cancel my order')
  const dialog = shop.overlay('Cancel Order')
  await expect(dialog.getByRole('heading', { name: `Cancel Order ${id}?` })).toBeVisible()
  const cancelled = await page.request.post(`api/orders/${id}/cancellation`)
  expect(cancelled.ok()).toBe(true)
  await page.reload()
  await expect(dialog.getByRole('heading', { name: `Order ${id} Is Cancelled` })).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(
    shop.flow('Track Order').getByRole('heading', { name: 'Cancelled' }),
  ).toBeInViewport()
})

test('a tracker that cannot open after a cancellation can be tried again', async ({
  shop,
  page,
}) => {
  await shop.makeLatest(await shop.order())
  const dialog = await shop.cancelInWords()
  await page.route('**/api/orders/*', (route) => route.abort())
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(shop.conversation.getByText('The shop cannot be reached.')).toBeInViewport()
  await page.unroute('**/api/orders/*')
  await shop.conversation.getByRole('button', { name: 'Try Again' }).click()
  await expect(
    shop.flow('Track Order').getByRole('heading', { name: 'Cancelled' }),
  ).toBeInViewport()
  shop.problems.length = 0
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
