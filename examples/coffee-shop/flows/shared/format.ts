import type { Size } from '../../shop/menu.ts'
import { formatMoney } from '../../shop/money.ts'
import type { Order } from '../../shop/order.ts'

export const sizeNames: Record<Size, string> = {
  small: 'Small',
  medium: 'Medium',
  large: 'Large',
  regular: 'One Size',
}

/** "Latte, large" */
export function itemText({ name, size }: { name: string; size: Size }): string {
  return size === 'regular' ? name : `${name}, ${size}`
}

/** "2 × Latte, large" */
export function lineText(line: { name: string; size: Size; quantity: number }): string {
  return `${line.quantity} × ${itemText(line)}`
}

/** Where the money of a cancelled order goes */
export function refundText({ total, paidWith }: Order): string {
  return `${formatMoney(total)} goes back to ${paidWith}.`
}

/** The time of day where the customer is */
export function timeText(isoDate: string): string {
  const text = new Date(isoDate).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  // The half of the day never starts a line of its own
  return text.replace(' ', '\u00a0')
}
