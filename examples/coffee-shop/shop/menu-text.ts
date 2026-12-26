import { EXTRAS, MENU, type ItemId, type MenuItem } from './menu.ts'

/** What people ask for by, and an id does not say */
const notes: Partial<Record<ItemId, string>> = {
  'cold-brew': 'over ice',
  chai: 'ginger and cardamom',
  muffin: 'blueberry',
}

const isPastry = ({ category }: MenuItem) => category === 'pastries'

function itemText({ id, sizes }: MenuItem): string {
  const note = notes[id]
  return `${id} ${sizes.map(({ price }) => price).join('/')}${note ? ` (${note})` : ''}`
}

const listOf = (entries: readonly string[]) => entries.join(', ')

const drinks = MENU.filter((item) => !isPastry(item)).map(itemText)
const pastries = MENU.filter(isPastry).map(itemText)
const freeExtras = EXTRAS.filter(({ price }) => price === 0).map(({ id }) => id)
const otherExtras = EXTRAS.filter(({ price }) => price > 0).map(({ id, price }) => `${id} ${price}`)

/** Everything the shop sells, for a model, which takes what is not in it for something the shop has not */
export const menuText = `Sells, in cents: small/medium/large ${listOf(drinks)}; ${listOf(pastries)}. Into a drink, not a pastry: ${listOf(freeExtras)} free; ${listOf(otherExtras)}. Nothing else is sold.`
