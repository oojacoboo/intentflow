import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import type { ShopApi } from '../../../shop/client.ts'
import { cancellationRefusal } from '../../../shop/order.ts'
import { ShopError } from '../../../shop/shop-error.ts'
import { requireOrder } from '../track/registration.ts'
import { cancelOrderFlow } from './definition.ts'

export const cancelOrder = (api: ShopApi): FlowRegistration => ({
  flow: cancelOrderFlow,
  intent: defineIntent({
    flow: cancelOrderFlow,
    examples: [
      'Cancel my order',
      'I do not want my coffee any more',
      'Please stop the order I just placed',
      'I changed my mind about the order',
      'Can I still cancel my order?',
    ],
    keywords: ['cancel', 'changed my mind', 'do not want'],
    disambiguateFrom: ['order.track'],
    capabilities: ['Gives amounts in cents: 525 is $5.25'],
    limitations: ['Cannot cancel an order that is ready or picked up'],
  }),
  hydrator: defineHydrator({
    flow: cancelOrderFlow,
    async hydrate({ entities, signal }) {
      const order = await requireOrder(api, entities.orderId, signal)
      const refusal = cancellationRefusal(order)
      if (refusal) throw new HydrationError(refusal, { suggest: 'order.track' })
      return { order }
    },
  }),
  handlers: defineEventHandlers({
    flow: cancelOrderFlow,
    handlers: {
      async CONFIRM({ props, signal }) {
        try {
          await api.cancelOrder(props.order.id, { signal })
        } catch (error) {
          if (!(error instanceof ShopError)) throw error
          return { event: { type: 'REFUSED', reason: error.message } }
        }
        return { event: { type: 'CANCELLED' } }
      },
    },
  }),
})
