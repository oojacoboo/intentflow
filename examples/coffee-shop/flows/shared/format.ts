import {
  extraNames,
  type Category,
  type Extra,
  type ExtraId,
  type MenuItem,
  type Size,
} from '../../shop/menu.ts'
import { formatMoney } from '../../shop/money.ts'
import { ORDER_STATUSES, statusNames, type Order, type OrderStatus } from '../../shop/order.ts'

export const sizeNames: Record<Size, string> = {
  small: 'Small',
  medium: 'Medium',
  large: 'Large',
  regular: 'One Size',
}

export const categoryNames: Record<Category, string> = {
  coffee: 'Coffee',
  tea: 'Tea',
  pastries: 'Pastries',
}

/** "$4.75 to $5.25", or one price where every size costs the same */
export function priceRange({ sizes }: MenuItem): string {
  const prices = sizes.map(({ price }) => price)
  const [lowest, highest] = [Math.min(...prices), Math.max(...prices)]
  return lowest === highest
    ? formatMoney(lowest)
    : `${formatMoney(lowest)} to ${formatMoney(highest)}`
}

/** "Latte, large" */
export function itemText({ name, size }: { name: string; size: Size }): string {
  return size === 'regular' ? name : `${name}, ${size}`
}

/** "with honey and oat milk"; empty without any */
export function extrasText(extras: readonly ExtraId[]): string {
  return extras.length > 0 ? `with ${extraNames(extras)}` : ''
}

/** "2 × Latte, large, with honey and oat milk" */
export function lineText({
  quantity,
  extras,
  ...item
}: {
  name: string
  size: Size
  quantity: number
  extras: readonly ExtraId[]
}): string {
  return [`${quantity} × ${itemText(item)}`, extrasText(extras)].filter(Boolean).join(', ')
}

/** What became of an order that was placed. How far the kitchen is with it, only the tracker says */
export function placedTitle(orderId: string, order: Order | undefined): string {
  return `Order ${orderId} Was ${order?.status === 'cancelled' ? 'Cancelled' : 'Placed'}`
}

/** Where the money of a cancelled order goes */
export function refundText({ total, paidWith }: Order): string {
  return `${formatMoney(total)} goes back to ${paidWith}.`
}

/** The time of day where the customer is */
export function timeText(isoDate: string): string {
  const text = new Date(isoDate).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  // One no-break space: the half of the day never starts a line of its own. The formatter puts a narrow one
  // there, which the font of the app draws wide
  return text.replaceAll(/\s+/g, '\u00a0')
}

/** The extras of the menu as options, with what each costs */
export const toExtraOptions = (extras: readonly Extra[]) =>
  extras.map(({ id, name, price }) => ({
    id,
    label: name,
    ...(price > 0 && { note: `+${formatMoney(price)}` }),
    accessibilityLabel: `${name}, ${price > 0 ? `${formatMoney(price)} more` : 'free'}`,
  }))

interface StatusStep {
  name: string
  progress: 'done' | 'now' | 'later'
  isCurrent?: boolean
}

const steps = ORDER_STATUSES.filter((status) => status !== 'cancelled')

/** Every step of an order, with how far it has come */
export function stepsUntil(status: Exclude<OrderStatus, 'cancelled'>): StatusStep[] {
  const current = steps.indexOf(status)
  return steps.map((step, position) => {
    const name = statusNames[step]
    if (position > current) return { name, progress: 'later' }
    if (position < current) return { name, progress: 'done' }
    // The only step that takes a while; the others are done once they are reached
    return { name, progress: step === 'preparing' ? 'now' : 'done', isCurrent: true }
  })
}

/** What the status of an order means for the customer */
export function explainStatus(order: Order): string {
  const { status, readyAt, pickupPlace } = order
  switch (status) {
    case 'received':
      return `We start on it in a moment. It should be ready at ${timeText(readyAt)}. Pickup at ${pickupPlace}.`
    case 'preparing':
      return `We are making it now. It should be ready at ${timeText(readyAt)}. Pickup at ${pickupPlace}.`
    case 'ready':
      return `It is waiting for you at ${pickupPlace}.`
    case 'picked_up':
      return 'You have it. Enjoy!'
    case 'cancelled':
      return refundText(order)
    default:
      return status satisfies never
  }
}
