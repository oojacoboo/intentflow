import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '@intentflow/server'
import type { Session } from '@intentflow/core'
import type { Order } from '../../../shop/order.ts'
import type { Shop } from '../../../shop/shop.ts'
import { findOrder } from '../find-order.ts'
import { trackOrderFlow } from './definition.ts'

export function trackOrder(shop: Shop): FlowRegistration {
  const refresh = ({ props, session }: { props: { order: Order }; session: Session }) => {
    const order = findOrder(shop, session, props.order.id)
    return { props: { order }, event: { type: 'STATUS_CHANGED', status: order.status } as const }
  }

  return {
    flow: trackOrderFlow,
    intent: defineIntent({
      flow: trackOrderFlow,
      examples: [
        'Where is my order?',
        'Is my order ready?',
        'Track my order',
        'What is the status of my order?',
        'When can I pick up my coffee?',
        'How long until my order is done?',
      ],
      keywords: ['track', 'where', 'status', 'ready', 'pick up', 'how long', 'when'],
      disambiguateFrom: ['order.place', 'order.cancel'],
      capabilities: ['Gives amounts in cents: 525 is $5.25'],
    }),
    hydrator: defineHydrator({
      flow: trackOrderFlow,
      hydrate: ({ entities, session }) => ({ order: findOrder(shop, session, entities.orderId) }),
      // Two cards of one order would soon disagree about it
      instanceKey: ({ order }) => order.id,
    }),
    handlers: defineEventHandlers({
      flow: trackOrderFlow,
      // They only look the order up; cancelling is a Flow of its own
      readOnly: true,
      // However the cancellation ended, the order may have moved on in the meantime
      handlers: { REFRESH: refresh, 'done.*': refresh },
    }),
  }
}
