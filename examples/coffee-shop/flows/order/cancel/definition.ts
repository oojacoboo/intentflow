import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { orderSchema } from '../../../shop/order.ts'

const events = { CONFIRM: null, KEEP: null }
const internalEvents = { CANCELLED: null, REFUSED: z.object({ reason: z.string() }) }

/** Asks before it cancels an order */
export const cancelOrderFlow = defineFlow({
  intentId: 'order.cancel',
  meta: {
    title: 'Cancel Order',
    description: 'Cancel an order that is not ready yet, after asking for confirmation',
    category: 'orders',
    displayMode: 'modal',
  },
  entities: z.object({
    orderId: z.string().optional().describe('Order number; the latest order without one'),
  }),
  schema: z.object({ order: orderSchema }),
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  machine: setup({
    types: {} as {
      /** Why the order can no longer be cancelled */
      context: { refusal: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { refusal: null },
    initial: 'confirming',
    states: {
      confirming: { on: { CONFIRM: 'cancelling', KEEP: 'kept' } },
      cancelling: {
        tags: 'busy',
        on: {
          CANCELLED: 'cancelled',
          REFUSED: {
            target: 'refused',
            actions: assign({ refusal: ({ event }) => event.reason }),
          },
        },
      },
      // Not final, as the Flow that opened this one would close it before the reason is read
      refused: { on: { KEEP: 'kept' } },
      cancelled: { type: 'final' },
      kept: { type: 'final' },
    },
  }),
})

export type CancelOrderFlow = typeof cancelOrderFlow
