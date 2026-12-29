import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { cancellationRefusal, orderSchema } from '../../../shop/order.ts'

const events = { CONFIRM: z.object({}).meta({ title: 'Cancel this order' }), KEEP: null }
const internalEvents = { CANCELLED: null, REFUSED: z.object({ reason: z.string() }) }

/** Asks before it cancels an order */
export const cancelOrderFlow = defineFlow({
  intentId: 'order.cancel',
  meta: {
    title: 'Cancel Order',
    description: 'Cancel an order that is not ready yet. The screen asks to confirm it',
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
  about: {
    record: 'order',
    id: ({ props: { order } }) => order.id,
    // What became of the order while the question was open answers it
    event({ props: { order } }) {
      if (order.status === 'cancelled') return { type: 'CANCELLED' }
      const reason = cancellationRefusal(order)
      return reason === undefined ? undefined : { type: 'REFUSED', reason }
    },
  },
  machine: setup({
    types: {} as {
      /** Why the order can no longer be cancelled */
      context: { refusal: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
    actions: {
      noteRefusal: assign({
        refusal: ({ context, event }) =>
          event.type === 'REFUSED' ? event.reason : context.refusal,
      }),
    },
  }).createMachine({
    context: { refusal: null },
    initial: 'confirming',
    states: {
      confirming: {
        on: {
          CONFIRM: 'cancelling',
          KEEP: 'kept',
          CANCELLED: 'cancelled',
          REFUSED: { target: 'refused', actions: 'noteRefusal' },
        },
      },
      cancelling: {
        tags: 'busy',
        on: {
          CANCELLED: 'cancelled',
          REFUSED: { target: 'refused', actions: 'noteRefusal' },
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
