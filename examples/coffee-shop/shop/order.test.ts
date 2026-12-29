import { expect, test } from 'vitest'
import { EXTRA_IDS, extraNames, MENU } from './menu.ts'
import {
  addLine,
  addToOrder,
  amountOf,
  draftLine,
  itemChoiceSchema,
  requestedItem,
  requestedLineSchema,
  requestFor,
  roomFor,
  totalOf,
} from './order.ts'

const messagesOf = (line: unknown) =>
  requestedLineSchema.safeParse(line).error?.issues.map(({ path, message }) => ({
    path: path.join('.'),
    message,
  }))

test('a size the item does not come in becomes one it does', () => {
  expect(draftLine('croissant', 'large').size).toBe('regular')
  expect(draftLine('latte').size).toBe('medium')
})

test('every drink takes all six extras, and no pastry takes any', () => {
  for (const { category, extras } of MENU) {
    expect(extras.map(({ id }) => id)).toEqual(category === 'pastries' ? [] : EXTRA_IDS)
  }
})

test('a line has its extras in the order of the menu, each with its price', () => {
  expect(draftLine('latte', 'large', 1, ['extra-shot', 'honey']).extras).toEqual([
    { id: 'honey', price: 0 },
    { id: 'extra-shot', price: 100 },
  ])
})

test('an amount is the size and the extras of the line, for each cup', () => {
  expect(amountOf(draftLine('cappuccino', 'medium', 1, ['honey', 'extra-shot']))).toBe(550)
  expect(amountOf(draftLine('latte', 'large', 2, ['oat-milk', 'extra-shot']))).toBe(1400)
  expect(totalOf([draftLine('latte'), draftLine('latte', 'medium', 1, ['oat-milk'])])).toBe(1025)
  // The prices are those of the line, which can be other ones than those of the menu
  const line = draftLine('latte', 'medium', 2, ['oat-milk'])
  const sizes = [{ size: 'medium' as const, price: 100 }]
  expect(amountOf({ ...line, sizes, extras: [{ id: 'oat-milk', price: 1 }] })).toBe(202)
})

test('a double honey is refused', () => {
  expect(messagesOf({ item: 'latte', extras: ['honey', 'honey'] })).toEqual([
    { path: 'extras', message: 'Each extra goes into a drink at most once.' },
  ])
})

test('a pastry with extras is refused, and says so in words for the customer', () => {
  expect(messagesOf({ item: 'croissant', extras: ['honey'] })).toEqual([
    {
      path: 'extras',
      message: 'Extras go into drinks, so a Butter Croissant comes without honey.',
    },
  ])
  expect(messagesOf({ item: 'croissant', extras: [] })).toBeUndefined()
  expect(messagesOf({ item: 'latte', extras: ['honey'] })).toBeUndefined()
})

test('names of extras are joined as in a sentence', () => {
  expect(extraNames([])).toBe('')
  expect(extraNames(['vanilla'])).toBe('vanilla syrup')
  expect(extraNames(['honey', 'sugar', 'oat-milk'])).toBe('honey, sugar and oat milk')
})

test('the same item, size and extras count up one line, and other extras make another', () => {
  const lines = [draftLine('latte', 'medium', 1, ['honey'])]
  expect(addLine(lines, draftLine('latte', 'medium', 2, ['honey'])).lines).toMatchObject([
    { quantity: 3 },
  ])
  expect(addLine(lines, draftLine('latte')).lines).toMatchObject([
    { quantity: 1, extras: [{ id: 'honey' }] },
    { quantity: 1, extras: [] },
  ])
  expect(addLine(lines, draftLine('latte', 'medium', 1, ['sugar'])).lines).toHaveLength(2)
})

test('the limit of ten is one of a line', () => {
  const full = [draftLine('latte', 'medium', 10, ['honey'])]
  const ordered = full.map(requestedItem)
  expect(roomFor(ordered, { itemId: 'latte', size: 'medium', extras: ['honey'] })).toBe(0)
  expect(roomFor(ordered, { itemId: 'latte', size: 'medium', extras: [] })).toBe(10)
  expect(addLine(full, draftLine('latte', 'medium', 1, ['honey']))).toMatchObject({
    lines: [{ quantity: 10 }],
    notice: 'We make at most 10 of one item at a time, so we stopped at 10.',
  })
})

test('another latte takes the size of the one there, and not its extras', () => {
  const { lines } = addToOrder([draftLine('latte', 'large', 1, ['honey'])], [{ item: 'latte' }])
  expect(lines).toMatchObject([
    { size: 'large', extras: [{ id: 'honey' }] },
    { size: 'large', extras: [] },
  ])
})

test('asking for the same again names the extras, and leaves out what a pastry has not', () => {
  const choice = requestedItem(draftLine('mocha', 'small', 2, ['sugar']))
  expect(itemChoiceSchema.parse(choice)).toEqual(choice)
  expect(requestFor(choice)).toEqual({
    item: 'mocha',
    size: 'small',
    quantity: 2,
    extras: ['sugar'],
  })
  expect(requestFor(requestedItem(draftLine('muffin')))).toEqual({ item: 'muffin', quantity: 1 })
})
