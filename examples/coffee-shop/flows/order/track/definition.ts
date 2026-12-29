import { defineFlow, type EventUnion, type FlowStateMeta } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import {
  isCancellable,
  isFinished,
  ORDER_STATUSES,
  orderSchema,
  requestFor,
  type OrderStatus,
} from '../../../shop/order.ts'

const props = z.object({ order: orderSchema })
type Props = z.infer<typeof props>

const events = { REFRESH: null, CANCEL_ORDER: null }

const internalEvents = {
  STATUS_CHANGED: z.object({ status: z.enum(ORDER_STATUSES) }),
  'done.cancelled': null,
  'done.kept': null,
  'done.dismissed': null,
}

interface Context {
  status: OrderStatus
}

/** Shows how far an order is, for as long as something can still happen to it */
export const trackOrderFlow = defineFlow({
  intentId: 'order.track',
  meta: {
    title: 'Track Order',
    description: 'Show the status of an order and when it is ready for pickup',
    category: 'orders',
    // "Cancel" must mean the order here, never this card
    dismissable: false,
    // A customer keeps looking at it
    collapseOn: 'never',
  },
  entities: z.object({
    orderId: z.string().optional().describe('Order number; the latest order without one'),
  }),
  schema: props,
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  about: {
    record: 'order',
    id: ({ props: { order } }) => order.id,
    // The machine has the status too, and ends with the order
    event: ({ props: { order } }) => ({ type: 'STATUS_CHANGED', status: order.status }),
  },
  machine: setup({
    types: {} as {
      input: Props
      context: Context
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
      output: Context
      meta: FlowStateMeta<Context, Props>
    },
  }).createMachine({
    context: ({ input }) => ({ status: input.order.status }),
    output: ({ context }) => context,
    initial: 'following',
    states: {
      following: {
        always: { target: 'finished', guard: ({ context }) => isFinished(context.status) },
        on: {
          // Only the shop knows the status; the handler answers with STATUS_CHANGED
          REFRESH: { actions: assign({}) },
          STATUS_CHANGED: { actions: assign({ status: ({ event }) => event.status }) },
          CANCEL_ORDER: {
            target: 'cancelling',
            guard: ({ context }) => isCancellable(context.status),
          },
        },
      },
      cancelling: {
        meta: {
          child: {
            intentId: 'order.cancel',
            entities: ({ props: { order } }) => ({ orderId: order.id }),
          },
        },
        on: {
          'done.cancelled': 'following',
          'done.kept': 'following',
          'done.dismissed': 'following',
        },
      },
      finished: {
        type: 'final',
        meta: {
          followUp: {
            intentId: 'order.place',
            label: 'Order Again',
            entities: ({ props: { order } }) => ({
              lines: order.lines.map(requestFor),
            }),
          },
        },
      },
    },
  }),
})

export type TrackOrderFlow = typeof trackOrderFlow
