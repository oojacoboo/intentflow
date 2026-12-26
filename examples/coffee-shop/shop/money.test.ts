import { expect, test } from 'vitest'
import { formatMoney } from './money.ts'

test.each([
  [0, '$0.00'],
  [5, '$0.05'],
  [450, '$4.50'],
  [123_456, '$1,234.56'],
  [-325, '-$3.25'],
])('%i cents is %s', (cents, text) => {
  expect(formatMoney(cents)).toBe(text)
})

test('part of a cent is refused', () => {
  expect(() => formatMoney(4.5)).toThrow('4.5 is not a whole number of cents')
})
