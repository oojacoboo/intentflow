import * as z from 'zod'
import {
  DRINK_SIZES,
  EXTRA_IDS,
  extraNames,
  extraSchema,
  findMenuItem,
  isDrink,
  ITEM_IDS,
  itemSizeSchema,
  SIZES,
  type ExtraId,
  type ItemId,
  type Size,
} from './menu.ts'

export const MAXIMUM_QUANTITY = 10
export const PICKUP_PLACE = 'Friendly Face, 12 Market Street'

/** One line of an order that is still being put together */
export const draftLineSchema = z.object({
  itemId: z.enum(ITEM_IDS),
  name: z.string(),
  size: z.enum(SIZES),
  quantity: z.int().min(1).max(MAXIMUM_QUANTITY),
  /** What is in the drink, in the order of `EXTRAS`, with the price of each in cents */
  extras: z.array(extraSchema.pick({ id: true, price: true })),
  /** What the item can be changed to, with the price of each size in cents */
  sizes: z.array(itemSizeSchema).min(1),
})
export type DraftLine = z.infer<typeof draftLineSchema>

/** What a customer picks from the menu */
export const itemChoiceSchema = draftLineSchema
  .pick({ itemId: true, size: true, quantity: true })
  .extend({ extras: z.array(z.enum(EXTRA_IDS)) })
export type ItemChoice = z.infer<typeof itemChoiceSchema>

/** What the shop is asked to make */
export interface OrderInput {
  lines: readonly ItemChoice[]
  paymentMethodId: string
  /** What the customer has seen, in cents. The shop refuses an order that costs something else */
  total: number
}

/** A line for a menu item, in the size asked for when the item comes in it */
export function draftLine(
  itemId: ItemId,
  size: Size = 'medium',
  quantity = 1,
  extras: readonly ExtraId[] = [],
): DraftLine {
  const { name, sizes } = findMenuItem(itemId)
  const offered = sizes.find((option) => option.size === size) ?? sizes[0]!
  return { itemId, name, size: offered.size, quantity, extras: pricedExtras(itemId, extras), sizes }
}

/** Those of the extras that can go into the item, in the order of the menu */
export function pricedExtras(itemId: ItemId, extras: readonly ExtraId[]): DraftLine['extras'] {
  return findMenuItem(itemId)
    .extras.filter(({ id }) => extras.includes(id))
    .map(({ id, price }) => ({ id, price }))
}

/** The line without what the shop knows by itself */
export function requestedItem({ itemId, size, quantity, extras }: DraftLine): ItemChoice {
  return { itemId, size, quantity, extras: extras.map(({ id }) => id) }
}

/** In cents. Nothing else adds prices */
export function amountOf({
  sizes,
  size,
  extras,
  quantity,
}: Pick<DraftLine, 'sizes' | 'size' | 'extras' | 'quantity'>): number {
  const price = sizes.find((option) => option.size === size)?.price ?? 0
  return extras.reduce((sum, extra) => sum + extra.price, price) * quantity
}

export function totalOf(lines: readonly DraftLine[]): number {
  return lines.reduce((total, line) => total + amountOf(line), 0)
}

/** Why the shop does not make an item with these extras; undefined when it does */
export function extrasRefusal(itemId: ItemId, extras: readonly ExtraId[]): string | undefined {
  if (new Set(extras).size < extras.length) return 'Each extra goes into a drink at most once.'
  if (extras.length === 0 || isDrink(itemId)) return undefined
  return `Extras go into drinks, so a ${findMenuItem(itemId).name} comes without ${extraNames(extras)}.`
}

/** For `superRefine`: refuses what `extrasRefusal` does, in the field that it is about */
export const refuseExtras =
  <Input>(
    path: 'extras' | 'extra',
    read: (input: Input) => {
      itemId?: ItemId | undefined
      extras?: readonly ExtraId[] | undefined
    },
  ) =>
  (input: Input, context: z.RefinementCtx): void => {
    const { itemId, extras = [] } = read(input)
    const message = itemId && extrasRefusal(itemId, extras)
    if (message) context.addIssue({ code: 'custom', path: [path], message })
  }

/** The extras of a request */
export const requestedExtrasSchema = z.array(z.enum(EXTRA_IDS)).optional().meta({
  title: 'Extras',
  description:
    'What goes into a drink, each at most once. Honey, sugar, vanilla syrup and caramel syrup are free, oat milk is 75 cents more, an extra shot 100. Only what was asked for',
})

/** What the customer asks for, before the shop has looked at it */
export const requestedLineSchema = z
  .object({
    quantity: z.int().min(1).optional().meta({ title: 'Quantity' }),
    size: z.enum(DRINK_SIZES).optional().meta({
      title: 'Size',
      description:
        'Size of a drink; pastries have one size. Leave it out when none was named: the order then takes the size of the same drink in it, or a medium, and shows the other sizes to choose from',
    }),
    item: z.enum(ITEM_IDS).meta({ title: 'Item', description: 'Item from the menu' }),
    extras: requestedExtrasSchema,
  })
  .superRefine(refuseExtras('extras', ({ item, extras }) => ({ itemId: item, extras })))
export type RequestedLine = z.infer<typeof requestedLineSchema>

/** Asks for the same again. What a pastry has not is not something to ask for */
export function requestFor({ itemId, size, quantity, extras }: ItemChoice): RequestedLine {
  return {
    item: itemId,
    quantity,
    ...(size !== 'regular' && { size }),
    ...(extras.length > 0 && { extras }),
  }
}

export interface Addition {
  lines: DraftLine[]
  /** What the customer should know about it: too much of something was asked for */
  notice: string | null
}

export const overLimitNotice = `We make at most ${MAXIMUM_QUANTITY} of one item at a time.`
/** For whoever asked for more, and has as many as there can be */
export const atLimitNotice = `We make at most ${MAXIMUM_QUANTITY} of one item at a time, so we stopped at ${MAXIMUM_QUANTITY}.`

/** Whether both are the same thing to make, however many */
export function isSameItem(
  first: Omit<ItemChoice, 'quantity'>,
  second: Omit<ItemChoice, 'quantity'>,
): boolean {
  return (
    first.itemId === second.itemId &&
    first.size === second.size &&
    first.extras.length === second.extras.length &&
    first.extras.every((extra) => second.extras.includes(extra))
  )
}

/** How many more of an item in one size with these extras fit into an order that has these lines */
export function roomFor(
  lines: readonly ItemChoice[],
  choice: Omit<ItemChoice, 'quantity'>,
): number {
  const line = lines.findLast((other) => isSameItem(other, choice))
  return MAXIMUM_QUANTITY - (line?.quantity ?? 0)
}

/** Adds a line to an order. More of the same item, size and extras counts up the line that is there */
export function addLine(lines: readonly DraftLine[], line: DraftLine): Addition {
  const added = requestedItem(line)
  const position = lines.findLastIndex((other) => isSameItem(requestedItem(other), added))
  const total = (lines[position]?.quantity ?? 0) + line.quantity
  const changed = { ...line, quantity: Math.min(total, MAXIMUM_QUANTITY) }
  return {
    lines: position < 0 ? [...lines, changed] : lines.with(position, changed),
    notice: total > MAXIMUM_QUANTITY ? atLimitNotice : null,
  }
}

/** Adds what was asked for to an order. Without a size, it is more of the size that is there already */
export function addToOrder(
  lines: readonly DraftLine[],
  requested: readonly RequestedLine[],
): Addition {
  let added = [...lines]
  let isOverLimit = false
  for (const { item, size, quantity, extras } of requested) {
    const sizeThere = added.findLast(({ itemId }) => itemId === item)?.size
    const addition = addLine(added, draftLine(item, size ?? sizeThere, quantity, extras))
    added = addition.lines
    isOverLimit ||= addition.notice !== null
  }
  return { lines: added, notice: isOverLimit ? atLimitNotice : null }
}

/** The first four follow each other as time passes */
export const ORDER_STATUSES = ['received', 'preparing', 'ready', 'picked_up', 'cancelled'] as const
export type OrderStatus = (typeof ORDER_STATUSES)[number]

export const statusNames: Record<OrderStatus, string> = {
  received: 'Received',
  preparing: 'Preparing',
  ready: 'Ready',
  picked_up: 'Picked Up',
  cancelled: 'Cancelled',
}

export function isCancellable(status: OrderStatus): boolean {
  return status === 'received' || status === 'preparing'
}

/** Why an order cannot be cancelled; undefined when it can */
export function cancellationRefusal({ id, status }: Order): string | undefined {
  if (isCancellable(status)) return undefined
  if (status === 'cancelled') return `Order ${id} is already cancelled.`
  return status === 'ready'
    ? `Order ${id} is ready for pickup, so it can no longer be cancelled.`
    : `Order ${id} was already picked up, so it can no longer be cancelled.`
}

/** Whether nothing can happen to the order any more */
export function isFinished(status: OrderStatus): boolean {
  return status === 'picked_up' || status === 'cancelled'
}

export const orderSchema = z.object({
  id: z.string(),
  status: z.enum(ORDER_STATUSES),
  /** The name on the cup, by which the order is called out */
  customerFirstName: z.string(),
  lines: z.array(
    z.object({
      itemId: z.enum(ITEM_IDS),
      name: z.string(),
      size: z.enum(SIZES),
      quantity: z.int(),
      extras: z.array(z.enum(EXTRA_IDS)),
      /** In cents, for all of them */
      amount: z.int(),
    }),
  ),
  /** In cents */
  total: z.int(),
  paidWith: z.string(),
  readyAt: z.iso.datetime(),
  pickupPlace: z.string(),
})
export type Order = z.infer<typeof orderSchema>
