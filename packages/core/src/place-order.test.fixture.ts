/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type EventUnion, type FlowStateMeta } from './index.ts'

export const orderProps = z.object({
  lines: z.array(z.object({ id: z.string(), price: z.number() })),
  paymentMethods: z.array(z.object({ id: z.string() })),
})
type OrderProps = z.infer<typeof orderProps>

export const orderEvents = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  REMOVE_LINE: z.object({ index: z.number().int() }),
  ADD_LINE: null,
  CONFIRM: null,
  RETRY: null,
  CANCEL: null,
}

export const orderInternalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

interface OrderContext {
  paymentId: string | null
  lineCount: number
  orderId: string | null
}

export const orderMachine = setup({
  types: {} as {
    input: OrderProps
    context: OrderContext
    events:
      | EventUnion<typeof orderEvents>
      | EventUnion<typeof orderInternalEvents>
      | { type: 'done.selected'; output: { id: string } }
      | { type: 'done.dismissed' }
    output: { orderId: string | null }
    tags: 'busy'
    meta: FlowStateMeta<OrderContext, OrderProps>
  },
  guards: { hasPayment: ({ context }) => context.paymentId !== null },
}).createMachine({
  context: ({ input }) => ({
    paymentId: input.paymentMethods[0]?.id ?? null,
    lineCount: input.lines.length,
    orderId: null,
  }),
  output: ({ context }) => ({ orderId: context.orderId }),
  initial: 'review',
  states: {
    review: {
      on: {
        SELECT_PAYMENT: { actions: assign({ paymentId: ({ event }) => event.id }) },
        REMOVE_LINE: {
          guard: ({ context, event }) => event.index >= 0 && event.index < context.lineCount,
          actions: assign({ lineCount: ({ context }) => context.lineCount - 1 }),
        },
        ADD_LINE: { target: 'adding' },
        CONFIRM: { target: 'processing', guard: 'hasPayment' },
        CANCEL: { target: 'cancelled' },
      },
    },
    adding: {
      meta: {
        child: {
          intentId: 'menu.browse',
          displayMode: 'modal',
          entities: ({ context, props }) => ({
            lineCount: context.lineCount,
            firstLine: props.lines[0]?.id,
          }),
        },
      },
      on: {
        'done.selected': {
          target: 'review',
          actions: assign({ lineCount: ({ context }) => context.lineCount + 1 }),
        },
        'done.dismissed': { target: 'review' },
      },
    },
    processing: {
      tags: 'busy',
      on: {
        SUCCESS: {
          target: 'confirmed',
          actions: assign({ orderId: ({ event }) => event.orderId }),
        },
        FAILURE: { target: 'failed' },
      },
    },
    failed: { on: { RETRY: { target: 'processing' }, CANCEL: { target: 'cancelled' } } },
    confirmed: {
      type: 'final',
      meta: {
        followUp: {
          intentId: 'order.track',
          label: 'Track Order',
          entities: ({ context, props }) => ({
            orderId: context.orderId,
            lines: props.lines.length,
          }),
        },
      },
    },
    cancelled: { type: 'final', meta: { followUp: 'menu.browse' } },
  },
})

export const orderFlow = defineFlow({
  intentId: 'order.place',
  version: '1.0.0',
  meta: { title: 'Place Order', description: 'Build and submit an order' },
  entities: z.object({ drink: z.string().optional(), quantity: z.number().default(1) }),
  schema: orderProps,
  events: orderEvents,
  internalEvents: orderInternalEvents,
  machine: orderMachine,
})

export const latteOrder: OrderProps = {
  lines: [{ id: 'latte', price: 5 }],
  paymentMethods: [{ id: 'visa' }, { id: 'cash' }],
}
