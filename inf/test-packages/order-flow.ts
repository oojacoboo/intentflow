import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const events = {
  SELECT_SIZE: z.object({ size: z.enum(['small', 'large']) }),
  CONFIRM: null,
}
const internalEvents = { SUCCESS: z.object({ orderId: z.string() }) }

export const orderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order a drink for pickup', displayMode: 'modal' },
  entities: z.object({ drink: z.enum(['latte', 'mocha']).optional() }),
  schema: z.object({ drink: z.string(), price: z.number() }),
  events,
  internalEvents,
  machine: setup({
    types: {} as {
      context: { size: 'small' | 'large'; orderId: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { size: 'small', orderId: null },
    initial: 'review',
    states: {
      review: {
        on: {
          SELECT_SIZE: { actions: assign({ size: ({ event }) => event.size }) },
          CONFIRM: 'processing',
        },
      },
      processing: {
        on: {
          SUCCESS: { target: 'done', actions: assign({ orderId: ({ event }) => event.orderId }) },
        },
      },
      done: { type: 'final' },
    },
  }),
})
