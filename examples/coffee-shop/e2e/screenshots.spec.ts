import { expect, picture, test } from './coffee-shop.ts'

const sizes = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
  { name: 'narrow', width: 320, height: 640 },
]

for (const { name, ...viewport } of sizes) {
  test.describe(name, () => {
    // The inspector is open or closed by the width the page loads at
    test.use({ viewport })

    test(`pictures of the main states, ${name}`, async ({ shop, page }, { project }) => {
      // Some twenty pictures of the whole page take WebKit most of the usual limit
      test.slow()
      const take = async (state: string) => {
        await page.waitForTimeout(400)
        await page.screenshot({ path: picture(`${project.name}/${name}-${state}`), fullPage: true })
      }
      await take('01-start')

      await shop.say('Show me the menu')
      await expect(shop.flow('Menu')).toBeVisible()
      await take('02-menu')

      await shop.flow('Menu').getByRole('button', { name: 'Choose Cappuccino' }).click()
      await expect(shop.flow('Menu').getByRole('button', { name: /^Order This/ })).toBeVisible()
      await take('02-menu-item')
      await shop.flow('Menu').getByRole('button', { name: 'Back to Menu' }).click()

      await shop.say('Order a large latte')
      const order = shop.flow('Place Order')
      await expect(order).toBeVisible()
      await take('03-order')
      const latteExtras = order.getByRole('button', { name: /^Latte Extras/ })
      await latteExtras.click()
      await order.getByRole('button', { name: 'Honey, free' }).click()
      await order.getByRole('button', { name: 'Oat Milk, $0.75 more' }).click()
      await take('03-order-extras')
      await latteExtras.click()
      await take('03-order-extras-closed')

      await order.getByRole('button', { name: 'Add Item' }).click()
      await expect(shop.overlay('Menu')).toBeVisible()
      await take('04-add-item')
      const menu = shop.overlay('Menu')
      await menu.getByRole('button', { name: 'Choose Cappuccino' }).click()
      await expect(menu.getByRole('button', { name: 'Add Item: $4.50' })).toBeVisible()
      await take('04-add-item-choice')
      await menu.getByRole('button', { name: 'Add Item: $4.50' }).click()
      await expect(menu).toBeHidden()
      await order.getByRole('button', { name: 'Add Item' }).click()
      await menu.getByRole('button', { name: 'Pastries' }).click()
      await menu.getByRole('button', { name: 'Choose Butter Croissant' }).click()
      await take('04-add-item-one-size')
      await menu.getByRole('button', { name: 'Add Item: $3.75' }).click()
      await expect(menu).toBeHidden()
      await take('04-item-added')

      await order.getByRole('button', { name: /^Mastercard/ }).click()
      const release = await shop.holdRequests()
      await order.getByRole('button', { name: /^Place Order/ }).click()
      await expect(order.getByRole('button', { name: 'Placing Order' })).toBeVisible()
      await take('05-processing')
      release()
      await expect(order.getByRole('alert')).toBeVisible()
      await take('06-declined')
      await shop.expectProblem(/\/api\/orders: 402$/)

      await order.getByRole('button', { name: /^Visa/ }).click()
      await order.getByRole('button', { name: /^Try Again/ }).click()
      await expect(order.getByRole('button', { name: 'Track Order' })).toBeVisible()
      await take('07-confirmed')

      const tracking = await shop.track(order)
      await take('08-tracking')
      await tracking.getByRole('button', { name: 'Cancel Order' }).click()
      await expect(shop.overlay('Cancel Order')).toBeVisible()
      await take('09-cancel')
      await shop.overlay('Cancel Order').getByRole('button', { name: 'Cancel Order' }).click()
      await expect(shop.overlay('Cancel Order')).toBeHidden()
      await take('10-cancelled')

      await shop.say('Order a mocha')
      await expect(shop.strip(/Was Cancelled/)).toBeVisible()
      await shop.strip(/Was Cancelled/).scrollIntoViewIfNeeded()
      await take('11-strip')
      await shop.strip(/Was Cancelled/).click()
      await take('11-strip-opened')

      await shop.say('a chai with cinnamon')
      const choices = shop.conversation.getByRole('list', { name: 'Choices' })
      await expect(choices).toBeVisible()
      await take('12-question')
      await choices.getByRole('button').first().click()
      await expect(choices).toBeHidden()
      await take('12-question-answered')
      if (name !== 'desktop') {
        await shop.inspectorToggle.click()
        await take('13-inspector')
      }
    })
  })
}
