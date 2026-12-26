import { expect, test } from 'vitest'
import { createSlugger, slugOf } from './slug.ts'

test.each([
  ['Lists, and What Was Not Understood', 'lists-and-what-was-not-understood'],
  ['Questions & Answers', 'questions--answers'],
  ["The Flow's `done.*` Events", 'the-flows-done-events'],
  ['5.1 Definitions', '51-definitions'],
  ['Naïve Café_au lait', 'naïve-café_au-lait'],
])('gives %s the anchor GitHub gives it', (heading, anchor) => {
  // Backticks are not part of a heading's text
  expect(slugOf(heading.replaceAll('`', ''))).toBe(anchor)
})

test('numbers what would be the same, also when a heading has that number already', () => {
  const slug = createSlugger()
  expect(['Errors', 'Errors 1', 'Errors', 'Errors'].map(slug)).toEqual([
    'errors',
    'errors-1',
    'errors-2',
    'errors-3',
  ])
})
