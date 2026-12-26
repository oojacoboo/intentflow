import {
  createFlowServer,
  createMemoryStore,
  createRegistry,
  type FlowAgent,
  type FlowServer,
} from '@intentflow/server'
import { browseMenu } from '../flows/menu/browse/server.ts'
import { cancelOrder } from '../flows/order/cancel/server.ts'
import { placeOrder } from '../flows/order/place/server.ts'
import { trackOrder } from '../flows/order/track/server.ts'
import { createShop, type Shop } from '../shop/shop.ts'

export interface CoffeeShopOptions {
  /** Answers what the customer writes. Defaults to matching it by keywords */
  agent?: FlowAgent
  /** Defaults to a shop without orders */
  shop?: Shop
  /** Milliseconds since the epoch */
  now?: () => number
}

const sevenDays = 7 * 24 * 60 * 60 * 1000

/** The Flow server of the coffee shop, for the server, MCP hosts and the tests alike */
export function createCoffeeShopFlows({
  agent,
  shop = createShop(),
  now = Date.now,
}: CoffeeShopOptions = {}): FlowServer {
  return createFlowServer({
    registry: createRegistry({
      name: 'coffee-shop',
      version: '1.0.0',
      flows: [browseMenu, placeOrder(shop), trackOrder(shop), cancelOrder(shop)],
    }),
    now,
    store: createMemoryStore({ now }),
    // A tab that was left open goes on where it was; the shop forgets its orders no sooner either
    instanceTtlMs: sevenDays,
    ...(agent && { agent }),
  })
}
