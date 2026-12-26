import { lazy, memo, type ComponentType } from 'react'
import { expect, test } from 'vitest'
import { createClientRegistry } from './registry.ts'

const Order = () => null

test('finds the component of an intent', () => {
  const registry = createClientRegistry({ 'order.place': Order, 'order.track': memo(Order) })
  expect(registry.intentIds).toEqual(['order.place', 'order.track'])
  expect(registry.get('order.place')).toBe(Order)
  expect(registry.get('order.cancel')).toBeUndefined()
  expect(registry.get('constructor')).toBeUndefined()
})

test.each(['order', 'Order.place', 'order place', 'order.', ''])(
  'refuses "%s" as an intentId',
  (key) => {
    expect(() => createClientRegistry({ [key]: Order })).toThrow('the key must be an intentId')
  },
)

test.each([undefined, null, 'div', {}])('refuses %s as a component', (value) => {
  const component = value as unknown as ComponentType
  expect(() => createClientRegistry({ 'order.place': component })).toThrow(
    'must be a React component',
  )
})

test('reloading does not replace a component that has not failed', () => {
  const registry = createClientRegistry({
    'order.place': Order,
    'order.track': lazy(async () => ({ default: Order })),
  })
  const before = registry.get('order.track')
  registry.reload('order.place')
  registry.reload('order.track')
  registry.reload('order.cancel')
  expect(registry.get('order.track')).toBe(before)
})
