import { createRegistry, type FlowRegistry } from '@intentflow/core/runtime'
import type { ShopApi } from '../shop/client.ts'
import { browseMenu } from './menu/browse/registration.ts'
import { cancelOrder } from './order/cancel/registration.ts'
import { placeOrder } from './order/place/registration.ts'
import { trackOrder } from './order/track/registration.ts'

/** The Flows of the shop, for one customer's connection to its API */
export const createShopFlows = (api: ShopApi): FlowRegistry =>
  createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    readers: { order: (id, { signal }) => api.findOrder(id, { signal }) },
    flows: [browseMenu, placeOrder(api), trackOrder(api), cancelOrder(api)],
  })
