import { toToolInputSchema } from '@intentflow/core'
import { expect, test } from 'vitest'
import * as z from 'zod'
import { describeValues } from './wording.ts'

const describeAs = (schema: z.ZodObject, values: object) =>
  describeValues(values, toToolInputSchema(schema))

const amount = (title: string) => z.number().meta({ title })

test('a field that the shapes of a union name differently has its key for a name', () => {
  const target = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('refund'), amount: amount('Amount to refund'), to: z.string() }),
    z.object({ kind: z.literal('charge'), amount: amount('Amount to charge') }),
    z.object({ kind: z.literal('hold'), to: z.string().meta({ title: 'Held for' }) }),
  ])
  const schema = z.object({ target, more: z.array(target).optional() })
  expect(describeAs(schema, { target: { kind: 'charge', amount: 500 } })).toBe(
    'target (kind "charge", amount 500)',
  )
  // Also when only one of the shapes has a name for it
  expect(describeAs(schema, { target: { kind: 'refund', amount: 1, to: 'Ada' } })).toBe(
    'target (kind "refund", amount 1, to "Ada")',
  )
  expect(describeAs(schema, { more: [{ kind: 'charge', amount: 500 }] })).toBe(
    'more (kind "charge", amount 500)',
  )
})

test('a field whose own alternatives have different names has its key for a name', () => {
  const contact = z.union([
    z.email().meta({ title: 'Email' }),
    z.string().meta({ title: 'Phone number' }),
  ])
  expect(describeAs(z.object({ contact }), { contact: '555' })).toBe('contact "555"')
  const named = contact.meta({ title: 'Reach me at' })
  expect(describeAs(z.object({ contact: named }), { contact: '555' })).toBe('reach me at "555"')
})

test('a name that every shape of a union agrees on is kept, and null has none', () => {
  const target = z.union([
    z.object({ amount: amount('Amount to pay'), card: z.string() }),
    z.object({ amount: amount('Amount to pay').nullable(), account: z.string() }),
  ])
  expect(describeAs(z.object({ target }), { target: { amount: 5, account: 'A' } })).toBe(
    'target (amount to pay 5, account "A")',
  )
})

test.each([
  ['Order Number', 'order number'],
  ['Move-Out Date', 'move-out date'],
  ['Card PIN', 'card PIN'],
  ['PayPal Account', 'PayPal account'],
  ['Vitamin C', 'vitamin C'],
  ['A Reason', 'a reason'],
  ['Größe Ändern', 'größe ändern'],
])('the title "%s" reads "%s" in a sentence', (title, name) => {
  const schema = z.object({ field: z.string().meta({ title }) })
  expect(describeAs(schema, { field: 'A1' })).toBe(`${name} "A1"`)
})

test('a description is a sentence already, so a name in it keeps its capital', () => {
  const schema = z.object({ note: z.string().describe('Words for Ada; she reads them') })
  expect(describeAs(schema, { note: 'hi' })).toBe('words for Ada "hi"')
})
