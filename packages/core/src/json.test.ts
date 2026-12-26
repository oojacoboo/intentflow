import { expect, test } from 'vitest'
import { isSameJson } from './json.ts'

test.each<[unknown, unknown, boolean]>([
  [{ a: 1, b: [1, { c: null }] }, { b: [1, { c: null }], a: 1 }, true],
  [[1, 2], [2, 1], false],
  [{ a: 1 }, { a: 1, b: 2 }, false],
  [{ a: undefined }, { b: undefined }, false],
  [[], {}, false],
  [null, {}, false],
  ['1', 1, false],
])('isSameJson of %j and %j is %s', (first, second, expected) => {
  expect(isSameJson(first, second)).toBe(expected)
  expect(isSameJson(second, first)).toBe(expected)
})
