import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRegistration,
} from '@intentflow/server'
import { cancellationRefusal, ShopError, type Shop } from '../../../shop/shop.ts'
import { customerIdOf } from '../../session.ts'
import { findOrder } from '../find-order.ts'
import { cancelOrderFlow } from './definition.ts'

export const cancelOrder = (shop: Shop): FlowRegistration => ({
  flow: cancelOrderFlow,
  intent: defineIntent({
    flow: cancelOrderFlow,
    examples: [
      'Cancel my order',
      'I do not want my coffee any more',
      'Please stop the order I just placed',
      'I changed my mind about the order',
    ],
    keywords: ['cancel', 'changed my mind', 'do not want'],
    disambiguateFrom: ['order.track'],
    capabilities: ['Gives amounts in cents: 525 is $5.25'],
    limitations: ['Cannot cancel an order that is ready or picked up'],
  }),
  hydrator: defineHydrator({
    flow: cancelOrderFlow,
    hydrate({ entities, session }) {
      const order = findOrder(shop, session, entities.orderId)
      const refusal = cancellationRefusal(order)
      if (refusal) throw new HydrationError(refusal, { suggest: 'order.track' })
      return { order }
    },
  }),
  handlers: defineEventHandlers({
    flow: cancelOrderFlow,
    handlers: {
      CONFIRM({ props, session }) {
        try {
          shop.cancelOrder(customerIdOf(session), props.order.id)
        } catch (error) {
          if (!(error instanceof ShopError)) throw error
          return { event: { type: 'REFUSED', reason: error.message } }
        }
        return { event: { type: 'CANCELLED' } }
      },
    },
  }),
})
