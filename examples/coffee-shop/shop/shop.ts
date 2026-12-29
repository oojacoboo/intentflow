import type { Customer, PaymentMethod } from './customer.ts'
import {
  amountOf,
  cancellationRefusal,
  draftLine,
  extrasRefusal,
  MAXIMUM_QUANTITY,
  overLimitNotice,
  PICKUP_PLACE,
  requestedItem,
  totalOf,
  type DraftLine,
  type Order,
  type OrderInput,
  type OrderStatus,
} from './order.ts'
import { formatMoney } from './money.ts'
import { ShopError } from './shop-error.ts'

const declinedCard = 'mastercard-0002'

const customers: readonly Customer[] = [
  {
    id: 'alex',
    firstName: 'Alex',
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
      { itemId: 'cappuccino', size: 'medium', quantity: 1, extras: ['honey'] },
      { itemId: 'croissant', size: 'regular', quantity: 1, extras: [] },
    ],
  },
  {
    id: 'sam',
    firstName: 'Sam',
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

export interface PlaceOrderInput extends OrderInput {
  customerId: string
  /** The same key of the same customer never charges twice; it gets the first answer again */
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
  /** The number of the first order */
  firstNumber?: number
}

export type Shop = ReturnType<typeof createShop>

/** Two customers can have the same key */
const answerKey = ({
  customerId,
  idempotencyKey,
}: Pick<PlaceOrderInput, 'customerId' | 'idempotencyKey'>) =>
  JSON.stringify([customerId, idempotencyKey])

/** The coffee shop's orders and its payment provider, kept in memory */
export function createShop({
  now = Date.now,
  paymentDelay = 900,
  firstNumber = 1001,
}: ShopOptions = {}) {
  const orders: StoredOrder[] = []
  /** What was answered to each key, an order or a refusal, by customer and key */
  const answers = new Map<string, Promise<Order>>()

  async function charge({ id, label }: PaymentMethod): Promise<void> {
    await new Promise((resolve) => {
      setTimeout(resolve, paymentDelay)
    })
    if (id === declinedCard) {
      throw new ShopError(
        'declined',
        `${label} was declined, and nothing was charged. Choose another way to pay and try again.`,
        { paymentMethodId: id },
      )
    }
  }

  async function place(customer: Customer, input: PlaceOrderInput): Promise<Order> {
    const drafts = draftsOf(input)
    const paymentMethod = customer.paymentMethods.find(({ id }) => id === input.paymentMethodId)
    if (!paymentMethod) throw new ShopError('invalid_order', 'Please choose how to pay.')
    const total = totalOf(drafts)
    if (input.total !== total) {
      throw new ShopError(
        'total_changed',
        `The prices have changed, and the order now costs ${formatMoney(total)}. Please look at it again.`,
        { lines: drafts },
      )
    }
    await charge(paymentMethod)
    const placedAt = now()
    const stored: StoredOrder = {
      id: String(firstNumber + orders.length),
      customerId: customer.id,
      customerFirstName: customer.firstName,
      lines: drafts.map((line) => ({
        ...requestedItem(line),
        name: line.name,
        amount: amountOf(line),
      })),
      total,
      paidWith: paymentMethod.label,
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
    /** What this key was answered before, whatever is asked with it now */
    findAnswer: (key: Pick<PlaceOrderInput, 'customerId' | 'idempotencyKey'>) =>
      answers.get(answerKey(key)),

    async placeOrder(input: PlaceOrderInput): Promise<Order> {
      const customer = findCustomer(input.customerId)
      if (!customer) throw new ShopError('unknown_customer', 'Please sign in to order.')
      const key = answerKey(input)
      const kept = answers.get(key)
      if (kept) return kept
      const answer = place(customer, input)
      answers.set(key, answer)
      try {
        return await answer
      } catch (error) {
        // A fault is no answer: the next try with the key may go through
        if (!(error instanceof ShopError)) answers.delete(key)
        throw error
      }
    },

    /** One of the customer's own orders, the latest without an id */
    findOrder(customerId: string, orderId?: string): Order | undefined {
      const order = find(customerId, orderId)
      return order && toOrder(order)
    },

    /** An order that is cancelled already comes back as it is */
    cancelOrder(customerId: string, orderId: string): Order {
      const order = find(customerId, orderId)
      if (!order) throw new ShopError('not_found', `You have no order ${orderId}.`)
      if (order.isCancelled) return toOrder(order)
      const refusal = cancellationRefusal(toOrder(order))
      if (refusal) throw new ShopError('not_cancellable', refusal)
      order.isCancelled = true
      return toOrder(order)
    },
  }
}

/** The lines with the prices of the menu, whatever the order says */
function draftsOf({ lines }: OrderInput): DraftLine[] {
  if (lines.length === 0) throw new ShopError('invalid_order', 'There is nothing in this order.')
  return lines.map(({ itemId, size, quantity, extras }) => {
    if (quantity > MAXIMUM_QUANTITY) throw new ShopError('invalid_order', overLimitNotice)
    const refusal = extrasRefusal(itemId, extras)
    if (refusal) throw new ShopError('invalid_order', refusal)
    return draftLine(itemId, size, quantity, extras)
  })
}
