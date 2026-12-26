import { expect, test } from 'vitest'
import { menuText } from './menu-text.ts'

test('it lists all that the shop sells, with prices', () => {
  expect(menuText).toBe(
    'Sells, in cents: small/medium/large espresso 275/325/375, latte 425/475/525, cappuccino 400/450/500, mocha 475/525/575, cold-brew 400/450/500 (over ice), earl-grey 300/350/400, chai 400/450/500 (ginger and cardamom), matcha 475/525/575; croissant 375, muffin 350 (blueberry), cinnamon-roll 425. Into a drink, not a pastry: honey, sugar, vanilla, caramel free; oat-milk 75, extra-shot 100. Nothing else is sold.',
  )
})
