import { defineFlow, restoreFromSnapshot } from '@intentflow/core'
import { expect, test } from 'vitest'
import { setup } from 'xstate'
import * as z from 'zod'
import { startsChild } from './starts-child.ts'

const child = { intentId: 'menu.browse' }
const flow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order drinks' },
  schema: z.object({}),
  events: { CHOOSE: null, HURRY: null, STOP: null },
  machine: setup({
    types: {} as { events: { type: 'CHOOSE' | 'HURRY' | 'STOP' } },
  }).createMachine({
    initial: 'review',
    states: {
      review: { on: { CHOOSE: 'choosing', HURRY: 'review' } },
      choosing: { meta: { child }, on: { HURRY: 'choosingFast', STOP: 'review' } },
      choosingFast: { meta: { child } },
    },
  }),
})

test.each([
  ['review', 'CHOOSE', true],
  ['review', 'HURRY', false],
  // The other Flow is there already
  ['choosing', 'HURRY', false],
  ['choosing', 'STOP', false],
])('in the state %s, %s opens another Flow: %s', (state, type, isOpened) => {
  const machine = restoreFromSnapshot(flow, { state, context: {} })
  expect(startsChild(flow, machine, {}, { type })).toBe(isOpened)
})
