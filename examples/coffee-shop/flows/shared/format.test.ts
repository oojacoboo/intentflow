import { afterEach, expect, test, vi } from 'vitest'
import { findMenuItem } from '../../shop/menu.ts'
import { orderWith } from '../order/order.test.fixture.ts'
import {
  explainStatus,
  extrasText,
  itemText,
  lineText,
  priceRange,
  stepsUntil,
  timeText,
  toExtraOptions,
} from './format.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

test('extras are told after the drink', () => {
  expect(extrasText(['honey', 'oat-milk'])).toBe('with honey and oat milk')
  expect(extrasText([])).toBe('')
  const line = { name: 'Latte', size: 'large', quantity: 2 } as const
  expect(lineText({ ...line, extras: ['honey', 'oat-milk'] })).toBe(
    '2 × Latte, large, with honey and oat milk',
  )
  expect(lineText({ ...line, extras: [] })).toBe('2 × Latte, large')
  expect(itemText(line)).toBe('Latte, large')
  expect(lineText({ name: 'Butter Croissant', size: 'regular', quantity: 1, extras: [] })).toBe(
    '1 × Butter Croissant',
  )
})

test('a price says from what to what, and once where there is one', () => {
  expect(priceRange(findMenuItem('latte'))).toBe('$4.25 to $5.25')
  expect(priceRange(findMenuItem('croissant'))).toBe('$3.75')
})

test('an extra says what it costs, or that it is free', () => {
  expect(
    toExtraOptions([
      { id: 'honey', name: 'Honey', price: 0 },
      { id: 'oat-milk', name: 'Oat Milk', price: 75 },
    ]),
  ).toEqual([
    { id: 'honey', label: 'Honey', accessibilityLabel: 'Honey, free' },
    {
      id: 'oat-milk',
      label: 'Oat Milk',
      note: '+$0.75',
      accessibilityLabel: 'Oat Milk, $0.75 more',
    },
  ])
})

const told = (status: Parameters<typeof stepsUntil>[0]) =>
  stepsUntil(status).map(({ progress, isCurrent }) => (isCurrent ? `(${progress})` : progress))

test('the steps of an order are done up to where it is, and only making it takes a while', () => {
  expect(told('received')).toEqual(['(done)', 'later', 'later', 'later'])
  expect(told('preparing')).toEqual(['done', '(now)', 'later', 'later'])
  expect(told('picked_up')).toEqual(['done', 'done', 'done', '(done)'])
})

test('a status says what it means for the customer', () => {
  const due = `It should be ready at ${timeText('2026-05-04T08:01:30.000Z')}. Pickup at 12 Market Street.`
  expect(explainStatus(orderWith('received'))).toBe(`We start on it in a moment. ${due}`)
  expect(explainStatus(orderWith('preparing'))).toBe(`We are making it now. ${due}`)
  expect(explainStatus(orderWith('ready'))).toBe('It is waiting for you at 12 Market Street.')
  expect(explainStatus(orderWith('cancelled'))).toBe('$10.50 goes back to Visa ending 4242.')
})

test('a time has no narrow space', () => {
  expect(timeText('2026-05-04T08:01:30.000Z')).toMatch(/^\d{1,2}:01\u00a0[AP]M$/)
})

// The version of the runtime decides which space its formatter writes
test.each([' ', '\u202f', '\u202f '])('one no-break space takes the place of %j', (space) => {
  vi.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue(`10:48${space}PM`)
  expect(timeText('2026-05-04T22:48:00.000Z')).toBe('10:48\u00a0PM')
})
