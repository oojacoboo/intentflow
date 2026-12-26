/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const props = z.object({
  drink: z.string(),
  price: z.number(),
  paymentMethods: z.array(z.object({ id: z.string(), label: z.string() })).min(1),
})

// Events the user may send; null means no payload
const events = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  CONFIRM: null,
  RETRY: null,
  CANCEL: null,
}

// Events that only the Flow's own handlers can raise
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

const machine = setup({
  types: {} as {
    input: z.infer<typeof props>
    context: { paymentId: string | null; orderId: string | null; errorMessage: string | null }
    events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    output: { orderId: string | null }
  },
}).createMachine({
  context: ({ input }) => ({
    paymentId: input.paymentMethods[0]?.id ?? null,
    orderId: null,
    errorMessage: null,
  }),
  output: ({ context }) => ({ orderId: context.orderId }),
  initial: 'review',
  states: {
    review: {
      on: {
        SELECT_PAYMENT: { actions: assign({ paymentId: ({ event }) => event.id }) },
        CONFIRM: { target: 'processing', guard: ({ context }) => context.paymentId !== null },
        CANCEL: { target: 'cancelled' },
      },
    },
    processing: {
      tags: 'busy',
      on: {
        SUCCESS: {
          target: 'confirmed',
          actions: assign({ orderId: ({ event }) => event.orderId }),
        },
        FAILURE: {
          target: 'failed',
          actions: assign({ errorMessage: ({ event }) => event.message }),
        },
      },
    },
    failed: { on: { RETRY: { target: 'processing' }, CANCEL: { target: 'cancelled' } } },
    confirmed: { type: 'final' },
    cancelled: { type: 'final' },
  },
})

export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: {
    title: 'Place Order',
    description: 'Order one drink for pickup',
    displayMode: 'fullscreen',
  },
  entities: z.object({ drink: z.enum(['latte', 'mocha']).optional().describe('What to make') }),
  schema: props,
  events,
  internalEvents,
  machine,
  permissions: { auth: 'authenticated' },
})
