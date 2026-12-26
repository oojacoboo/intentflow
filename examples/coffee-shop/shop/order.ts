import * as z from 'zod'
import {
  DRINK_SIZES,
  findMenuItem,
  ITEM_IDS,
  itemSizeSchema,
  SIZES,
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
  /** What the item can be changed to, with the price of each size in cents */
  sizes: z.array(itemSizeSchema).min(1),
})
export type DraftLine = z.infer<typeof draftLineSchema>

/** What a customer picks from the menu */
export const itemChoiceSchema = draftLineSchema.pick({ itemId: true, size: true, quantity: true })
export type ItemChoice = z.infer<typeof itemChoiceSchema>

/** A line for a menu item, in the size asked for when the item comes in it */
export function draftLine(itemId: ItemId, size: Size = 'medium', quantity = 1): DraftLine {
  const { name, sizes } = findMenuItem(itemId)
  const offered = sizes.find((option) => option.size === size) ?? sizes[0]!
  return { itemId, name, size: offered.size, quantity, sizes }
}

export function amountOf({
  sizes,
  size,
  quantity,
}: Pick<DraftLine, 'sizes' | 'size' | 'quantity'>): number {
  return (sizes.find((option) => option.size === size)?.price ?? 0) * quantity
}

export function totalOf(lines: readonly DraftLine[]): number {
  return lines.reduce((total, line) => total + amountOf(line), 0)
}

/** What the customer asks for, before the shop has looked at it */
export const requestedLineSchema = z.object({
  quantity: z.int().min(1).optional(),
  size: z.enum(DRINK_SIZES).optional().describe('Size of a drink; pastries have one size'),
  item: z.enum(ITEM_IDS).describe('Item from the menu'),
})
export type RequestedLine = z.infer<typeof requestedLineSchema>

/** Asks for the same again. The one size of a pastry is not something to ask for */
export function requestFor({ itemId, size, quantity }: ItemChoice): RequestedLine {
  return { item: itemId, quantity, ...(size !== 'regular' && { size }) }
}

export interface Addition {
  lines: DraftLine[]
  /** What the customer should know about it: something is not on the menu, or too much was asked for */
  notice: string | null
}

const overLimitNotice = `We make at most ${MAXIMUM_QUANTITY} of one item at a time.`

/** How many more of an item in one size fit into an order that has these lines */
export function roomFor(
  lines: readonly ItemChoice[],
  { itemId, size }: Pick<ItemChoice, 'itemId' | 'size'>,
): number {
  const line = lines.findLast((other) => other.itemId === itemId && other.size === size)
  return MAXIMUM_QUANTITY - (line?.quantity ?? 0)
}

/** Adds a line to an order. More of the same item in the same size counts up the line that is there */
export function addLine(lines: readonly DraftLine[], line: DraftLine): Addition {
  const position = lines.findLastIndex(
    ({ itemId, size }) => itemId === line.itemId && size === line.size,
  )
  const total = (lines[position]?.quantity ?? 0) + line.quantity
  const changed = { ...line, quantity: Math.min(total, MAXIMUM_QUANTITY) }
  return {
    lines: position < 0 ? [...lines, changed] : lines.with(position, changed),
    notice: total > MAXIMUM_QUANTITY ? overLimitNotice : null,
  }
}

/** Adds what was asked for to an order. Without a size, it is more of the size that is there already */
export function addToOrder(
  lines: readonly DraftLine[],
  requested: readonly RequestedLine[],
  leftOut?: string,
): Addition {
  let added = [...lines]
  let isOverLimit = false
  for (const { item, size, quantity } of requested) {
    const sizeThere = added.findLast(({ itemId }) => itemId === item)?.size
    const addition = addLine(added, draftLine(item, size ?? sizeThere, quantity))
    added = addition.lines
    isOverLimit ||= addition.notice !== null
  }
  const unknown = leftOut && withoutNamesOf(requested, leftOut)
  const notices = [
    unknown && `I could not find “${unknown}” on the menu.`,
    isOverLimit && overLimitNotice,
  ].filter(Boolean)
  return { lines: added, notice: notices.length > 0 ? notices.join(' ') : null }
}

/** "Blueberry" is no news about a muffin that is called a Blueberry Muffin */
function withoutNamesOf(requested: readonly RequestedLine[], leftOut: string): string {
  const names = requested.flatMap(({ item }) => findMenuItem(item).name.toLowerCase().split(' '))
  return leftOut
    .split(', ')
    .map((part) =>
      part
        .split(' ')
        .filter((word) => !names.includes(word.toLowerCase()))
        .join(' '),
    )
    .filter(Boolean)
    .join(', ')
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
