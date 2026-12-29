import { FlowError } from '@intentflow/core'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import type { ShopApi } from '../../../shop/client.ts'
import type { Order } from '../../../shop/order.ts'
import { trackOrderFlow } from './definition.ts'

/** The order a Flow is about: the named one, or else the customer's latest */
export async function requireOrder(
  api: ShopApi,
  orderId: string | undefined,
  signal: AbortSignal,
): Promise<Order> {
  const order = await api.findOrder(orderId, { signal })
  if (order) return order
  throw new HydrationError(
    orderId === undefined ? 'You have not ordered anything yet.' : `You have no order ${orderId}.`,
    { suggest: 'order.place' },
  )
}

/** Nothing else in the feed asks again, such as after a cancellation in words */
function withTryAgain(thrown: unknown, entities: { orderId?: string | undefined }): unknown {
  if (!(thrown instanceof FlowError) || thrown.code !== 'SERVICE_UNAVAILABLE') return thrown
  const { code, message, cause } = thrown
  return new FlowError(code, message, {
    cause,
    recovery: [{ type: 'invoke', label: 'Try Again', intentId: 'order.track', entities }],
  })
}

export function trackOrder(api: ShopApi): FlowRegistration {
  const refresh = async ({ props, signal }: { props: { order: Order }; signal: AbortSignal }) => {
    const order = await requireOrder(api, props.order.id, signal)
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
      async hydrate({ entities, signal }) {
        try {
          return { order: await requireOrder(api, entities.orderId, signal) }
        } catch (error) {
          throw withTryAgain(error, entities)
        }
      },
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
