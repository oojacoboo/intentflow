/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { defineFlow, type EventUnion } from '@intentflow/core'
import {
  createAgentHandler,
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
} from '@intentflow/server'
import { assign, setup } from 'xstate'
import * as z from 'zod'

// Stands in for your own database and payment provider
const drinks = new Map([
  ['latte', { name: 'Latte', price: 4.5 }],
  ['mocha', { name: 'Mocha', price: 5 }],
])
const payments = {
  charge: async (_payment: { amount: number; idempotencyKey: string }) => ({ id: 'order-1042' }),
}

const events = { CONFIRM: null, CANCEL: null }
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

const orderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order a drink for pickup', category: 'orders' },
  // What the user asked for, in words
  entities: z.object({
    drink: z.enum(['latte', 'mocha']).optional(),
    quantity: z.int().min(1).max(10).optional(),
  }),
  // What the component shows
  schema: z.object({ drink: z.string(), quantity: z.int(), total: z.number() }),
  events,
  internalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null; message: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { orderId: null, message: null },
    initial: 'review',
    states: {
      review: { on: { CONFIRM: 'processing', CANCEL: 'cancelled' } },
      processing: {
        tags: ['busy'],
        on: {
          SUCCESS: { target: 'done', actions: assign({ orderId: ({ event }) => event.orderId }) },
          FAILURE: { target: 'review', actions: assign({ message: ({ event }) => event.message }) },
        },
      },
      done: { type: 'final' },
      cancelled: { type: 'final' },
    },
  }),
})

const registry = createRegistry({
  name: 'coffee-shop',
  version: '1.0.0',
  flows: [
    {
      flow: orderFlow,
      intent: defineIntent({
        flow: orderFlow,
        examples: ['Order a latte', 'I would like two mochas'],
        keywords: ['order', 'coffee'],
      }),
      // Turns what was asked for into complete props, with data only the server has
      hydrator: defineHydrator({
        flow: orderFlow,
        hydrate: async ({ entities }) => {
          const drink = drinks.get(entities.drink ?? 'latte')
          if (!drink) throw new HydrationError('That drink is sold out')
          const quantity = entities.quantity ?? 1
          return { drink: drink.name, quantity, total: drink.price * quantity }
        },
      }),
      // Runs after the machine accepted the user's event
      handlers: defineEventHandlers({
        flow: orderFlow,
        handlers: {
          CONFIRM: async ({ props, idempotencyKey }) => {
            const order = await payments.charge({ amount: props.total, idempotencyKey })
            return { event: { type: 'SUCCESS', orderId: order.id } }
          },
        },
      }),
    },
  ],
})

export const flows = createFlowServer({ registry })

/** `(request: Request) => Promise<Response>`, for any runtime or framework with fetch-style handlers */
export const handler = createAgentHandler(flows, {
  resolveSession: (request) => {
    // Read your own cookie or token here
    const userId = request.headers.get('x-user-id')
    return userId ? { userId } : {}
  },
})
