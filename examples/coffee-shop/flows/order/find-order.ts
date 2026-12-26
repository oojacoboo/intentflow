import type { Session } from '@intentflow/core'
import { HydrationError } from '@intentflow/server'
import type { Order } from '../../shop/order.ts'
import type { Shop } from '../../shop/shop.ts'
import { customerIdOf } from '../session.ts'

/** The order a Flow is about: the named one, or else the customer's latest */
export function findOrder(shop: Shop, session: Session, orderId?: string): Order {
  const order = shop.findOrder(customerIdOf(session), orderId)
  if (order) return order
  throw new HydrationError(
    orderId === undefined ? 'You have not ordered anything yet.' : `You have no order ${orderId}.`,
    { suggest: 'order.place' },
  )
}
