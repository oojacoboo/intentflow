import type { ShopApi } from '../shop/client.ts'
import { requestFor, type RequestedLine } from '../shop/order.ts'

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

export async function findUsualOrder(
  api: ShopApi,
  options?: { signal?: AbortSignal },
): Promise<UsualOrder> {
  const { usualOrder } = await api.getCustomer(options)
  return { lines: usualOrder.map(requestFor) }
}
