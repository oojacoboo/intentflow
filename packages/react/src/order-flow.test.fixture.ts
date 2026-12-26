import {
  defineFlow,
  type EventUnion,
  type FlowSnapshot,
  type FlowStateMeta,
} from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const orderProps = z.object({
  drink: z.string(),
  paymentMethods: z.array(z.object({ id: z.string(), label: z.string() })),
})
type OrderProps = z.infer<typeof orderProps>

const orderEvents = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  SET_QUANTITY: z.object({ quantity: z.number() }),
  CHANGE_DRINK: null,
  CONFIRM: null,
  RETRY: null,
  CANCEL: null,
}

const orderInternalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

interface OrderContext {
  paymentId: string | null
  quantity: number
  orderId: string | null
  errorMessage: string | null
}

const orderMachine = setup({
  types: {} as {
    input: OrderProps
    context: OrderContext
    events:
      | EventUnion<typeof orderEvents>
      | EventUnion<typeof orderInternalEvents>
      | { type: 'done.selected'; output: { drink: string } }
      | { type: 'done.dismissed' }
    output: { orderId: string | null }
    tags: 'busy'
    meta: FlowStateMeta<OrderContext, OrderProps>
  },
}).createMachine({
  context: ({ input }) => ({
    paymentId: input.paymentMethods[0]?.id ?? null,
    quantity: 1,
    orderId: null,
    errorMessage: null,
  }),
  output: ({ context }) => ({ orderId: context.orderId }),
  initial: 'review',
  states: {
    review: {
      on: {
        SELECT_PAYMENT: { actions: assign({ paymentId: ({ event }) => event.id }) },
        SET_QUANTITY: {
          guard: ({ event }) => event.quantity > 0,
          actions: assign({ quantity: ({ event }) => event.quantity }),
        },
        CHANGE_DRINK: { target: 'choosing' },
        CONFIRM: { target: 'processing', guard: ({ context }) => context.paymentId !== null },
        CANCEL: { target: 'cancelled' },
      },
    },
    choosing: {
      meta: { child: { intentId: 'menu.browse' } },
      on: { 'done.selected': { target: 'review' }, 'done.dismissed': { target: 'review' } },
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
    confirmed: {
      type: 'final',
      meta: {
        followUp: {
          intentId: 'order.track',
          label: 'Track Order',
          entities: ({ context }) => ({ orderId: context.orderId }),
        },
      },
    },
    cancelled: { type: 'final' },
  },
})

export const orderFlow = defineFlow({
  intentId: 'order.place',
  version: '1.0.0',
  meta: { title: 'Place Order', description: 'Order one drink for pickup' },
  schema: orderProps,
  events: orderEvents,
  internalEvents: orderInternalEvents,
  machine: orderMachine,
})
export type OrderFlow = typeof orderFlow

/** The order as a server has it that needs no hydrator: whoever opens it supplies the props */
export const openOrderFlow = { ...orderFlow, entities: orderFlow.schema }

const menuProps = z.object({ drinks: z.array(z.string()) })
const menuEvents = { SELECT: z.object({ drink: z.string() }) }

/** The child that an order opens to change its drink */
export const menuFlow = defineFlow({
  intentId: 'menu.browse',
  meta: { title: 'Browse Menu', description: 'See the drinks', displayMode: 'modal' },
  schema: menuProps,
  events: menuEvents,
  machine: setup({
    types: {} as {
      input: z.infer<typeof menuProps>
      context: { drink: string | null }
      events: EventUnion<typeof menuEvents>
      output: { drink: string | null }
    },
  }).createMachine({
    context: { drink: null },
    output: ({ context }) => ({ drink: context.drink }),
    initial: 'browsing',
    states: {
      browsing: {
        on: {
          SELECT: { target: 'selected', actions: assign({ drink: ({ event }) => event.drink }) },
        },
      },
      selected: { type: 'final' },
    },
  }),
})
export type MenuFlow = typeof menuFlow

/** What a placed order suggests next */
export const trackFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is' },
  entities: z.object({ orderId: z.string() }),
  schema: z.object({ orderId: z.string(), status: z.string() }),
  machine: setup({}).createMachine({ initial: 'viewing', states: { viewing: {} } }),
})
export type TrackFlow = typeof trackFlow

export const latte: OrderProps = {
  drink: 'Latte',
  paymentMethods: [
    { id: 'visa', label: 'Visa' },
    { id: 'cash', label: 'Cash' },
  ],
}

/** What a server sends for an order that was just started */
export function orderSnapshot(changes: Partial<FlowSnapshot> = {}): FlowSnapshot {
  return {
    v: 1,
    instanceId: 'order-1',
    intentId: 'order.place',
    title: 'Place Order',
    revision: 1,
    status: 'active',
    state: 'review',
    context: { paymentId: 'visa', quantity: 1, orderId: null, errorMessage: null },
    tags: [],
    events: ['SELECT_PAYMENT', 'SET_QUANTITY', 'CHANGE_DRINK', 'CONFIRM', 'CANCEL'],
    props: latte,
    displayMode: 'inline',
    dismissable: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...changes,
  }
}

export const processingOrder = {
  state: 'processing',
  tags: ['busy'],
  events: [],
} satisfies Partial<FlowSnapshot>

export const confirmedOrder = {
  state: 'confirmed',
  status: 'done',
  events: [],
  context: { paymentId: 'visa', quantity: 1, orderId: 'A7', errorMessage: null },
  output: { orderId: 'A7' },
  followUp: { intentId: 'order.track', label: 'Track Order', entities: { orderId: 'A7' } },
} satisfies Partial<FlowSnapshot>
