import { defineFlow } from '@intentflow/core'
import {
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/server'
import { setup } from 'xstate'
import * as z from 'zod'

// Stands in for your own database
const tables = { book: async (_booking: { guests: number; key: string }) => {} }

export const bookingFlow = defineFlow({
  intentId: 'table.book',
  meta: { title: 'Book a Table', description: 'Book a table at the coffee shop for tonight' },
  entities: z.object({ guests: z.int().min(1).max(8) }),
  schema: z.object({ guests: z.int(), table: z.string() }),
  events: { CONFIRM: null },
  machine: setup({ types: {} as { events: { type: 'CONFIRM' } } }).createMachine({
    initial: 'review',
    states: { review: { on: { CONFIRM: 'booked' } }, booked: { type: 'final' } },
  }),
})

export const flows = createFlowServer({
  registry: createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: bookingFlow,
        intent: defineIntent({ flow: bookingFlow, examples: ['Book a table for four'] }),
        hydrator: defineHydrator({
          flow: bookingFlow,
          hydrate: ({ entities: { guests } }) => ({ guests, table: 'By the window' }),
        }),
        handlers: defineEventHandlers({
          flow: bookingFlow,
          handlers: {
            CONFIRM: ({ props, idempotencyKey }) =>
              tables.book({ guests: props.guests, key: idempotencyKey }),
          },
        }),
      },
    ],
  }),
})
