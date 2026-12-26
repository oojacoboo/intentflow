import { expect, test } from 'vitest'
import { eventLabel } from './event-label.ts'

test.each([
  ['ADD_TO_ORDER', 'Add to Order'],
  ['SELECT_PAYMENT', 'Select Payment'],
  ['selectPayment', 'Select Payment'],
  ['order.ADD_EXTRAS', 'Order Add Extras'],
  // The first and the last word have a capital, whatever they are
  ['OPT_IN', 'Opt In'],
  ['TO_DO', 'To Do'],
  ['CONFIRM', 'Confirm'],
])('%s is "%s"', (type, label) => {
  expect(eventLabel(type)).toBe(label)
})

test('each small word stays small inside a label', () => {
  const small = 'a an the and but or nor for so yet as at by in of off on per to up via vs'
  for (const word of small.split(' ')) {
    expect(eventLabel(`GO_${word.toUpperCase()}_THERE`)).toBe(`Go ${word} There`)
  }
})
