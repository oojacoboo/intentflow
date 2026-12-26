import type { Session } from '@intentflow/core'
import { customerIdOf } from '../flows/session.ts'
import type { DRINK_SIZES } from '../shop/menu.ts'
import type { RequestedLine } from '../shop/order.ts'
import { findCustomer } from '../shop/shop.ts'

/** A tool that is not a Flow: it only looks something up, so there is nothing to show or to confirm */
export const usualOrderTool = {
  name: 'find_usual_order',
  title: 'Find Usual Order',
  description:
    'Looks up what the customer usually orders. It orders nothing: give the lines to order_place to do that.',
}

export interface UsualOrder {
  /** In the form that `order_place` takes. Empty when the customer has no usual order */
  lines: RequestedLine[]
}

export function findUsualOrder(session: Session): UsualOrder {
  const usualOrder = findCustomer(customerIdOf(session))?.usualOrder ?? []
  return {
    lines: usualOrder.map(({ itemId, size, quantity }) => ({
      item: itemId,
      quantity,
      ...(isDrinkSize(size) && { size }),
    })),
  }
}

const isDrinkSize = (size: string): size is (typeof DRINK_SIZES)[number] => size !== 'regular'
