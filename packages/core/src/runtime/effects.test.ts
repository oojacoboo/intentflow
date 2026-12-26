import { describe, expect, test } from 'vitest'
import type { FlowSnapshot } from '../index.ts'
import { hasConsequences, openingHasConsequences } from '../runtime.ts'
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
