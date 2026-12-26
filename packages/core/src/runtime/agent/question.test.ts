import { describe, expect, test } from 'vitest'
import { createMachine } from 'xstate'
import * as z from 'zod'
import { defineFlow } from '../../index.ts'
import { defineEventHandlers, defineIntent, type FlowRegistration } from '../../runtime.ts'
import { createShopRegistry, customer } from '../testing/registry.ts'
import { readQuestion } from './question.ts'

const ask = (option: object, registry = createShopRegistry().registry) =>
  readQuestion(registry, customer, { message: 'Which one?', options: [option] }).options?.[0]

describe('an answer that leads to a Flow', () => {
  test('keeps its input, without what the model says about it', () => {
    const input = { drink: 'latte', size: null, unmatched: ['honey'], confidence: 0.4 }
    expect(ask({ label: 'A Latte', tool: 'order_place', input })).toEqual({
      label: 'A Latte',
      intentId: 'order.place',
      entities: { drink: 'latte' },
    })
  })

  test('says which open Flow it takes the place of', () => {
    const input = { quantity: 2, replaces: 'flow-1' }
    expect(ask({ label: 'Two', tool: 'order_place', input })).toEqual({
      label: 'Two',
      intentId: 'order.place',
      entities: { quantity: 2 },
      replaces: 'flow-1',
    })
    expect(ask({ label: 'Two', tool: 'order_place', input: { replaces: 1 } })).toEqual({
      label: 'Two',
      intentId: 'order.place',
      entities: {},
    })
  })

  test('is only text when this user is not offered the Flow', () => {
    const { registry } = createShopRegistry()
    const options = [{ label: 'A Latte', tool: 'order_place', input: { replaces: 'flow-1' } }]
    expect(readQuestion(registry, {}, { message: 'Which one?', options }).options).toEqual([
      { label: 'A Latte', text: 'A Latte' },
    ])
  })

  test('is named by the framework when the press can set something off, and still replaces', () => {
    const flow = defineFlow({
      intentId: 'table.book',
      meta: { title: 'Book Table', description: 'Book a table' },
      entities: z.object({ seats: z.int().optional() }),
      schema: z.object({}),
      machine: createMachine({
        initial: 'choosing',
        states: {
          choosing: { meta: { child: { intentId: 'menu.browse' } }, on: { 'done.*': 'booked' } },
          booked: { type: 'final' },
        },
      }),
    })
    const booking: FlowRegistration = {
      flow,
      intent: defineIntent({ flow, examples: ['Book a table'] }),
      handlers: defineEventHandlers({ flow, handlers: { 'done.*': () => {} } }),
    }
    const { registry } = createShopRegistry(booking)
    const input = { seats: 2, replaces: 'flow-1' }
    expect(ask({ label: 'Just look', tool: 'table_book', input }, registry)).toEqual({
      label: 'Book Table, with seats 2',
      description: 'This can change something as soon as it opens.',
      intentId: 'table.book',
      entities: { seats: 2 },
      replaces: 'flow-1',
    })
  })
})
