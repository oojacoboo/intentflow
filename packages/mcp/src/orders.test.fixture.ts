import { defineFlow, type EventUnion, type FlowDefinition } from '@intentflow/core'
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const orderSchema = z.object({ id: z.string(), status: z.string() })
type Order = z.infer<typeof orderSchema>

const about = {
  record: 'order',
  id: ({ props }: { props: { order: Order } }) => props.order.id,
} as const
const entities = z.object({ orderId: z.string() })
const metaOf = (title: string) => ({ title, description: title })

const buyInternalEvents = { SUCCESS: z.object({ orderId: z.string() }) }

/** About a record once the order is placed */
const buyFlow = defineFlow({
  intentId: 'order.buy',
  meta: metaOf('Buy'),
  schema: z.object({ order: orderSchema.optional() }),
  events: { BUY: null },
  internalEvents: buyInternalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null }
      events: { type: 'BUY' } | EventUnion<typeof buyInternalEvents>
    },
  }).createMachine({
    context: { orderId: null },
    initial: 'review',
    states: {
      review: { on: { BUY: 'paying' } },
      paying: {
        on: {
          SUCCESS: { target: 'placed', actions: assign({ orderId: ({ event }) => event.orderId }) },
        },
      },
      placed: { type: 'final' },
    },
  }),
  about: { record: 'order', id: ({ context }) => context.orderId ?? undefined },
})

/** Asks in a Flow of its own before it cancels the order */
const showFlow = defineFlow({
  intentId: 'order.show',
  meta: metaOf('Show Order'),
  entities,
  schema: z.object({ order: orderSchema }),
  events: { ASK: null, HURRY: null },
  internalEvents: { 'done.cancelled': null, 'done.dismissed': null },
  machine: setup({
    types: {} as {
      events: { type: 'ASK' | 'HURRY' | 'done.cancelled' | 'done.dismissed' }
    },
  }).createMachine({
    initial: 'open',
    states: {
      open: { on: { ASK: 'asking', HURRY: { target: 'open', reenter: true } } },
      asking: {
        meta: {
          child: {
            intentId: 'order.cancel',
            entities: ({ props }: { props: { order: Order } }) => ({ orderId: props.order.id }),
          },
        },
        on: { 'done.cancelled': 'open', 'done.dismissed': 'open' },
      },
    },
  }),
  about,
})

const cancelFlow = defineFlow({
  intentId: 'order.cancel',
  meta: metaOf('Cancel Order'),
  entities,
  schema: z.object({ order: orderSchema }),
  events: { CANCEL: null },
  internalEvents: { CANCELLED: null },
  machine: setup({
    types: {} as { events: { type: 'CANCEL' } | { type: 'CANCELLED' } },
  }).createMachine({
    initial: 'asking',
    states: {
      asking: { on: { CANCEL: 'cancelling' } },
      cancelling: { on: { CANCELLED: 'cancelled' } },
      cancelled: { type: 'final' },
    },
  }),
  about,
})

/** Its handler only looks */
const followFlow = defineFlow({
  intentId: 'order.follow',
  meta: { ...metaOf('Follow Order'), collapseOn: 'never' },
  entities,
  schema: z.object({ order: orderSchema }),
  events: { LOOK: null },
  machine: setup({ types: {} as { events: { type: 'LOOK' } } }).createMachine({
    initial: 'open',
    states: { open: { on: { LOOK: { target: 'open', reenter: true } } } },
  }),
  about,
})

export const orderFlows: FlowDefinition[] = [buyFlow, showFlow, cancelFlow, followFlow]

/** An API with orders, and the Flows about them */
export function createOrders() {
  const orders = new Map<string, Order>([['1001', { id: '1001', status: 'received' }]])
  /** The ids that the reader was asked for */
  const readings: string[] = []
  const hydrate = ({ entities: { orderId } }: { entities: { orderId: string } }) => ({
    order: orders.get(orderId)!,
  })
  const change = ({ id }: Order, status: string) => orders.set(id, { id, status })

  const flows: FlowRegistration[] = [
    {
      flow: buyFlow,
      intent: defineIntent({ flow: buyFlow, examples: ['Buy a latte'] }),
      handlers: defineEventHandlers({
        flow: buyFlow,
        handlers: {
          BUY() {
            const orderId = String(1001 + orders.size)
            orders.set(orderId, { id: orderId, status: 'received' })
            return { event: { type: 'SUCCESS', orderId } }
          },
        },
      }),
    },
    {
      flow: showFlow,
      intent: defineIntent({ flow: showFlow, examples: ['Show my order'] }),
      hydrator: defineHydrator({ flow: showFlow, hydrate }),
      handlers: defineEventHandlers({
        flow: showFlow,
        handlers: { HURRY: ({ props }) => void change(props.order, 'preparing') },
      }),
    },
    {
      flow: cancelFlow,
      intent: defineIntent({ flow: cancelFlow, examples: ['Cancel my order'] }),
      hydrator: defineHydrator({ flow: cancelFlow, hydrate }),
      handlers: defineEventHandlers({
        flow: cancelFlow,
        handlers: {
          CANCEL({ props }) {
            change(props.order, 'cancelled')
            return { event: 'CANCELLED' }
          },
        },
      }),
    },
    {
      flow: followFlow,
      intent: defineIntent({ flow: followFlow, examples: ['Follow my order'] }),
      hydrator: defineHydrator({ flow: followFlow, hydrate }),
      handlers: defineEventHandlers({
        flow: followFlow,
        readOnly: true,
        handlers: { LOOK: ({ props }) => ({ props: { order: orders.get(props.order.id)! } }) },
      }),
    },
  ]
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows,
    readers: {
      order(id) {
        readings.push(id)
        return orders.get(id)
      },
    },
  })
  return { orders, readings, registry }
}
