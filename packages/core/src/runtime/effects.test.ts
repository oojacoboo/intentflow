import { describe, expect, test } from 'vitest'
import { setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type FlowDefinition, type FlowSnapshot } from '../index.ts'
import { defineIntent, hasConsequences, openingHasConsequences } from '../runtime.ts'
import { dependsOnPayload } from './effects.ts'
import { createShopRegistry } from './testing/registry.ts'

const { registry } = createShopRegistry()

const snapshotOf = (more: Partial<FlowSnapshot>): FlowSnapshot => ({
  v: 1,
  instanceId: 'order',
  intentId: 'order.place',
  title: 'Place Order',
  revision: 1,
  status: 'active',
  state: 'review',
  context: { paymentId: 'visa', size: 'medium', orderId: null, errorMessage: null },
  tags: [],
  events: [],
  props: { drinks: [], quantity: 1, paymentMethods: [{ id: 'visa' }] },
  displayMode: 'inline',
  dismissable: true,
  updatedAt: '2026-01-01T09:00:00.000Z',
  ...more,
})

const order = snapshotOf({})
const menu = snapshotOf({
  instanceId: 'menu',
  intentId: 'menu.browse',
  state: 'browsing',
  context: { drinkId: null },
  props: { drinks: [] },
})
const childMenu = { ...menu, parentInstanceId: 'order' }
const select = { type: 'SELECT', drinkId: 'latte' }

/** Asks about one Flow, with these others beside it */
const asks = (
  snapshot: FlowSnapshot,
  event?: { type: string },
  { others = [] as FlowSnapshot[], isReadOnly = (): boolean => false } = {},
) =>
  hasConsequences(
    { registry, get: (id) => others.find(({ instanceId }) => instanceId === id) },
    { snapshot, event, isReadOnly },
  )

describe('hasConsequences', () => {
  test('answers at once whether the event has a handler', () => {
    expect(asks(order, { type: 'CONFIRM' })).toBe(true)
    expect(asks(order, { type: 'SET_SIZE', size: 'large' } as { type: string })).toBe(false)
    expect(asks(order, { type: 'CANCEL' })).toBe(false)
    expect(asks(order)).toBe(false)
  })

  test('does not count a handler that only reads', () => {
    expect(asks(order, { type: 'CONFIRM' }, { isReadOnly: () => true })).toBe(false)
  })

  test('counts the end of a Flow when the one above has a handler for it', () => {
    const others = [{ ...order, state: 'adding' }]
    expect(asks(menu, select, { others })).toBe(false)
    expect(asks(childMenu, select, { others })).toBe(true)
    expect(asks(childMenu, undefined, { others })).toBe(true)
  })

  test('is yes in doubt: a Flow above that is not found, and one that is not registered', () => {
    expect(asks(childMenu, select)).toBe(true)
    expect(asks({ ...order, intentId: 'order.unknown' }, { type: 'CANCEL' })).toBe(true)
  })
})

test('openingHasConsequences is yes only for a Flow that may start a child, or is not known', () => {
  expect(openingHasConsequences({ registry }, { intentId: 'order.place' })).toBe(false)
  expect(openingHasConsequences({ registry }, { intentId: 'order.unknown' })).toBe(true)
})

/** Whether an event that this schema is for does another thing with another payload, by a machine that looks at all of it */
function dependsBy(CONFIRM: FlowDefinition['events'][string]) {
  const flow = defineFlow({
    intentId: 'money.send',
    meta: { title: 'Transfer', description: 'Send money' },
    schema: z.object({}),
    events: { CONFIRM },
    machine: setup({ types: {} as { events: { type: 'CONFIRM' } } }).createMachine({
      initial: 'review',
      states: {
        review: { on: { CONFIRM: { target: 'sent', guard: ({ event }) => !('memo' in event) } } },
        sent: { type: 'final' },
      },
    }),
  })
  const registration = { flow, intent: defineIntent({ flow, examples: ['Send money'] }) }
  const registered = createShopRegistry(registration).registry.getRegistration('money.send')!
  const snapshot = snapshotOf({ intentId: 'money.send', state: 'review' })
  return dependsOnPayload(registered, snapshot, 'CONFIRM')
}

test('dependsOnPayload is no for an event without fields, with a title or not', () => {
  expect(dependsBy(null)).toBe(false)
  expect(dependsBy(z.object({}).meta({ title: 'Send this money' }))).toBe(false)
  expect(dependsBy(z.object({ memo: z.string().optional() }))).toBe(true)
})
