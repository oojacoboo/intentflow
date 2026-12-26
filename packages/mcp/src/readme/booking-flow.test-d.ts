import { defineFlow } from '@intentflow/core'
import { setup } from 'xstate'
import * as z from 'zod'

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
