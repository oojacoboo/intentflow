import type { ItemId, Size } from './menu.ts'
import {
  amountOf,
  draftLine,
  isCancellable,
  PICKUP_PLACE,
  type Order,
  type OrderStatus,
} from './order.ts'

export interface PaymentMethod {
  id: string
  label: string
  note?: string
}

export interface OrderedItem {
  itemId: ItemId
  size: Size
  quantity: number
}

export interface Customer {
  id: string
  firstName: string
  lastName: string
  paymentMethods: PaymentMethod[]
  /** What they order most often; empty for somebody who has no habit yet */
  usualOrder: OrderedItem[]
}

const declinedCard = 'mastercard-0002'

const customers: readonly Customer[] = [
  {
    id: 'alex',
    firstName: 'Alex',
    lastName: 'Rivera',
    paymentMethods: [
      { id: 'visa-4242', label: 'Visa ending 4242' },
      { id: 'gift-card', label: 'Gift Card' },
      {
        id: declinedCard,
        label: 'Mastercard ending 0002',
        note: 'This demo card is always declined, so you can see a payment fail.',
      },
    ],
    usualOrder: [
      { itemId: 'cappuccino', size: 'medium', quantity: 1 },
      { itemId: 'croissant', size: 'regular', quantity: 1 },
    ],
  },
  {
    id: 'sam',
    firstName: 'Sam',
    lastName: 'Okafor',
    paymentMethods: [{ id: 'amex-1005', label: 'Amex ending 1005' }],
    usualOrder: [],
  },
]

export function findCustomer(customerId: string): Customer | undefined {
  return customers.find(({ id }) => id === customerId)
}

/** Seconds after an order is placed until it reaches the status */
const preparingAfter = 30
const readyAfter = 90
const pickedUpAfter = 5 * 60

/** A refusal in words for the customer */
export class ShopError extends Error {
  override readonly name = 'ShopError'
}

export interface PlaceOrderInput {
  customerId: string
  lines: readonly OrderedItem[]
  paymentMethodId: string
  /** The same key never charges twice; it gets the first answer again */
  idempotencyKey: string
}

type StoredOrder = Omit<Order, 'status' | 'pickupPlace'> & {
  customerId: string
  placedAt: number
  isCancelled: boolean
}

export interface ShopOptions {
  /** Milliseconds since the epoch */
  now?: () => number
  /** How long the payment provider takes, in milliseconds */
  paymentDelay?: number
}

export type Shop = ReturnType<typeof createShop>

/** The coffee shop's orders and its payment provider, kept in memory */
export function createShop({ now = Date.now, paymentDelay = 900 }: ShopOptions = {}) {
  const orders: StoredOrder[] = []
  const answers = new Map<string, Promise<Order>>()

  async function charge(customer: Customer, paymentMethodId: string): Promise<PaymentMethod> {
    const paymentMethod = customer.paymentMethods.find(({ id }) => id === paymentMethodId)
    if (!paymentMethod) throw new ShopError('Please choose how to pay.')
    await new Promise((resolve) => {
      setTimeout(resolve, paymentDelay)
    })
    if (paymentMethod.id === declinedCard) {
      throw new ShopError(
        `${paymentMethod.label} was declined, and nothing was charged. Choose another way to pay and try again.`,
      )
    }
    return paymentMethod
  }

  async function place(input: PlaceOrderInput): Promise<Order> {
    const customer = findCustomer(input.customerId)
    if (!customer) throw new ShopError('Please sign in to order.')
    if (input.lines.length === 0) throw new ShopError('There is nothing in this order.')
    // The price comes from the menu, whatever the order says
    const lines = input.lines.map(({ itemId, size, quantity }) => {
      const { name, ...line } = draftLine(itemId, size, quantity)
      return { itemId, name, size: line.size, quantity, amount: amountOf(line) }
    })
    const { label } = await charge(customer, input.paymentMethodId)
    const placedAt = now()
    const stored: StoredOrder = {
      id: String(1001 + orders.length),
      customerId: customer.id,
      customerFirstName: customer.firstName,
      lines,
      total: lines.reduce((total, { amount }) => total + amount, 0),
      paidWith: label,
      placedAt,
      readyAt: new Date(placedAt + readyAfter * 1000).toISOString(),
      isCancelled: false,
    }
    orders.push(stored)
    return toOrder(stored)
  }

  function statusOf({ isCancelled, placedAt }: StoredOrder): OrderStatus {
    if (isCancelled) return 'cancelled'
    const seconds = (now() - placedAt) / 1000
    if (seconds < preparingAfter) return 'received'
    if (seconds < readyAfter) return 'preparing'
    return seconds < pickedUpAfter ? 'ready' : 'picked_up'
  }

  function toOrder(stored: StoredOrder): Order {
    const { id, customerFirstName, lines, total, paidWith, readyAt } = stored
    const status = statusOf(stored)
    const pickupPlace = PICKUP_PLACE
    return { id, status, customerFirstName, lines, total, paidWith, readyAt, pickupPlace }
  }

  function find(customerId: string, orderId?: string): StoredOrder | undefined {
    return orders.findLast(
      (order) => order.customerId === customerId && (orderId === undefined || order.id === orderId),
    )
  }

  return {
    placeOrder(input: PlaceOrderInput): Promise<Order> {
      const answer = answers.get(input.idempotencyKey) ?? place(input)
      answers.set(input.idempotencyKey, answer)
      return answer
    },

    /** One of the customer's own orders, the latest without an id */
    findOrder(customerId: string, orderId?: string): Order | undefined {
      const order = find(customerId, orderId)
      return order && toOrder(order)
    },

    cancelOrder(customerId: string, orderId: string): Order {
      const order = find(customerId, orderId)
      if (!order) throw new ShopError(`You have no order ${orderId}.`)
      const refusal = cancellationRefusal(toOrder(order))
      if (refusal) throw new ShopError(refusal)
      order.isCancelled = true
      return toOrder(order)
    },
  }
}

/** Why an order cannot be cancelled; undefined when it can */
export function cancellationRefusal({ id, status }: Order): string | undefined {
  if (isCancellable(status)) return undefined
  if (status === 'cancelled') return `Order ${id} is already cancelled.`
  return status === 'ready'
    ? `Order ${id} is ready for pickup, so it can no longer be cancelled.`
    : `Order ${id} was already picked up, so it can no longer be cancelled.`
}
