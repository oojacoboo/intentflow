import * as z from 'zod'

export const CATEGORIES = ['coffee', 'tea', 'pastries'] as const
export type Category = (typeof CATEGORIES)[number]

export const DRINK_SIZES = ['small', 'medium', 'large'] as const
/** `regular` is the one size of everything that is not a drink */
export const SIZES = [...DRINK_SIZES, 'regular'] as const
export type Size = (typeof SIZES)[number]

/** What can go into a drink. Prices are in cents */
export const EXTRAS = [
  { id: 'honey', name: 'Honey', price: 0 },
  { id: 'sugar', name: 'Sugar', price: 0 },
  { id: 'vanilla', name: 'Vanilla Syrup', price: 0 },
  { id: 'caramel', name: 'Caramel Syrup', price: 0 },
  { id: 'oat-milk', name: 'Oat Milk', price: 75 },
  { id: 'extra-shot', name: 'Extra Shot', price: 100 },
] as const
export type ExtraId = (typeof EXTRAS)[number]['id']
export const EXTRA_IDS: readonly ExtraId[] = EXTRAS.map(({ id }) => id)

export const extraSchema = z.object({ id: z.enum(EXTRA_IDS), name: z.string(), price: z.int() })
export type Extra = z.infer<typeof extraSchema>

const drink = (small: number, medium: number, large: number) =>
  [
    { size: 'small', price: small },
    { size: 'medium', price: medium },
    { size: 'large', price: large },
  ] as const
const oneSize = (price: number) => [{ size: 'regular', price }] as const

/** Prices are in cents. The keyword matcher finds an item by its id, so an id is what people call it */
const items = [
  {
    id: 'espresso',
    name: 'Espresso',
    category: 'coffee',
    description: 'A short, sweet shot',
    sizes: drink(275, 325, 375),
  },
  {
    id: 'latte',
    name: 'Latte',
    category: 'coffee',
    description: 'Espresso with plenty of steamed milk',
    sizes: drink(425, 475, 525),
  },
  {
    id: 'cappuccino',
    name: 'Cappuccino',
    category: 'coffee',
    description: 'Equal parts espresso, milk and foam',
    sizes: drink(400, 450, 500),
  },
  {
    id: 'mocha',
    name: 'Mocha',
    category: 'coffee',
    description: 'A latte with dark chocolate',
    sizes: drink(475, 525, 575),
  },
  {
    id: 'cold-brew',
    name: 'Cold Brew',
    category: 'coffee',
    description: 'Steeped for eighteen hours, served over ice',
    sizes: drink(400, 450, 500),
  },
  {
    id: 'earl-grey',
    name: 'Earl Grey',
    category: 'tea',
    description: 'Black tea with bergamot',
    sizes: drink(300, 350, 400),
  },
  {
    id: 'chai',
    name: 'Masala Chai',
    category: 'tea',
    description: 'Simmered with milk, ginger and cardamom',
    sizes: drink(400, 450, 500),
  },
  {
    id: 'matcha',
    name: 'Matcha',
    category: 'tea',
    description: 'Whisked green tea with steamed milk',
    sizes: drink(475, 525, 575),
  },
  {
    id: 'croissant',
    name: 'Butter Croissant',
    category: 'pastries',
    description: 'Baked every morning',
    sizes: oneSize(375),
  },
  {
    id: 'muffin',
    name: 'Blueberry Muffin',
    category: 'pastries',
    description: 'With a sugar crust',
    sizes: oneSize(350),
  },
  {
    id: 'cinnamon-roll',
    name: 'Cinnamon Roll',
    category: 'pastries',
    description: 'Warm, with cream cheese icing',
    sizes: oneSize(425),
  },
] as const

export type ItemId = (typeof items)[number]['id']
export const ITEM_IDS: readonly ItemId[] = items.map(({ id }) => id)

export const itemSizeSchema = z.object({ size: z.enum(SIZES), price: z.int() })
export type ItemSize = z.infer<typeof itemSizeSchema>

export const menuItemSchema = z.object({
  id: z.enum(ITEM_IDS),
  name: z.string(),
  category: z.enum(CATEGORIES),
  description: z.string(),
  sizes: z.array(itemSizeSchema).min(1),
  /** What can go into it; none for a pastry */
  extras: z.array(extraSchema),
})
export type MenuItem = z.infer<typeof menuItemSchema>

export const MENU: readonly MenuItem[] = items.map((item) => ({
  ...item,
  sizes: [...item.sizes],
  extras: item.category === 'pastries' ? [] : [...EXTRAS],
}))

export function findMenuItem(itemId: ItemId): MenuItem {
  const item = MENU.find(({ id }) => id === itemId)
  if (!item) throw new Error(`"${itemId}" is not on the menu`)
  return item
}

/** Whether extras can go into it */
export const isDrink = (itemId: ItemId): boolean => findMenuItem(itemId).extras.length > 0

/** "honey, sugar and oat milk" */
export function extraNames(extras: readonly ExtraId[]): string {
  const names = extras.map((extra) => EXTRAS.find(({ id }) => id === extra)!.name.toLowerCase())
  const last = names.at(-1) ?? ''
  return names.length < 2 ? last : `${names.slice(0, -1).join(', ')} and ${last}`
}
