import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import * as mini from 'zod/mini'
import {
  applyPatch,
  assertPropsSchema,
  dropNullOptionals,
  FlowDefinitionError,
  toIssues,
  toPayloadSchema,
  toToolInputSchema,
} from './index.ts'

test('assertPropsSchema accepts what survives JSON and a second parse', () => {
  const schema = z.object({
    id: z.uuid(),
    at: z.iso.datetime(),
    size: z.enum(['small', 'large']).default('small'),
    notes: z.record(z.string(), z.string()).optional(),
    choice: z.discriminatedUnion('type', [z.object({ type: z.literal('a') })]).nullable(),
  })
  expect(() => assertPropsSchema(schema, 'order.place')).not.toThrow()
  expect(() => assertPropsSchema(z.object({ at: z.date() }), 'order.place')).toThrow(
    FlowDefinitionError,
  )
})

test('assertPropsSchema names the Flow when Zod cannot convert the schema', () => {
  const schema = z.object({
    first: z.object({ a: z.string() }).meta({ id: 'Dup' }),
    second: z.object({ b: z.string() }).meta({ id: 'Dup' }),
  })
  const assertion = () => assertPropsSchema(schema, 'order.place', 'entities')
  expect(assertion).toThrow(FlowDefinitionError)
  expect(assertion).toThrow('Flow "order.place": entities: Duplicate schema id "Dup"')
})

describe('toPayloadSchema', () => {
  const title = 'Send this money'

  test('has no title of the event, whatever else it says, and keeps those of its fields', () => {
    const fields = z.object({ memo: z.string().meta({ title: 'Memo' }) })
    const payload = {
      type: 'object',
      properties: { memo: { type: 'string', title: 'Memo' } },
      required: ['memo'],
    }
    expect(toPayloadSchema(fields.meta({ title }))).toEqual(payload)
    const description = 'Sends it now'
    const described = fields.meta({ title }).describe(description)
    expect(toPayloadSchema(described)).toEqual({ ...payload, description })
    const named = toPayloadSchema(fields.meta({ title, id: 'money-to-send' }))
    expect(JSON.stringify(named)).not.toContain(title)
    expect(named).toMatchObject(payload)
  })

  test.each<[string, (schema: z.ZodObject) => z.ZodObject]>([
    ['described', (schema) => schema.describe('Sends it now')],
    ['refined', (schema) => schema.superRefine(() => {})],
    ['refined and described', (schema) => schema.superRefine(() => {}).describe('Sends it now')],
  ])('has no title of an event with an id that is %s after it', (way, change) => {
    const memo = z.string().meta({ title: 'Memo' })
    const filled = z.object({ memo }).meta({ title, id: `money that is ${way}` })
    const payload = toPayloadSchema(change(filled))
    expect(JSON.stringify(payload)).not.toContain(title)
    expect(payload?.properties['memo']).toHaveProperty('title', 'Memo')
    const empty = z.object({}).meta({ title, id: `nothing that is ${way}` })
    expect(JSON.stringify([toPayloadSchema(change(empty))])).not.toContain(title)
  })

  test('is nothing for an event that is sent by its name alone, unless a model is told what it does', () => {
    for (const schema of [null, undefined, z.object({}), z.object({}).meta({ title })]) {
      expect(toPayloadSchema(schema)).toBeUndefined()
    }
    expect(toPayloadSchema(z.object({}).meta({ title }).describe('Sends it'))).toEqual({
      type: 'object',
      properties: {},
      description: 'Sends it',
    })
    expect(toPayloadSchema(z.looseObject({}))).toMatchObject({ type: 'object' })
  })
})

describe('toToolInputSchema', () => {
  test('describes the input side, without noise', () => {
    const schema = z.object({
      drink: z.string().describe('Menu item name').optional(),
      quantity: z.number().int().positive().default(1),
    })
    expect(toToolInputSchema(schema)).toEqual({
      type: 'object',
      properties: {
        drink: { type: 'string', description: 'Menu item name' },
        quantity: { type: 'integer', exclusiveMinimum: 0, default: 1 },
      },
    })
  })

  test.each(['draft-2020-12', 'draft-07'] as const)('unwraps a root with an id on %s', (target) => {
    const schema = z.object({ drink: z.string() }).meta({ id: `Order-${target}` })
    expect(toToolInputSchema(schema, target)).toMatchObject({
      type: 'object',
      properties: { drink: { type: 'string' } },
      required: ['drink'],
    })
  })

  test.each(['coffee/Order', 'coffee/v1/Order', 'coffee~Order', '~1'])(
    'unwraps a root with the id %j',
    (id) => {
      for (const target of ['draft-2020-12', 'draft-07'] as const) {
        const schema = z.object({ drink: z.string() }).meta({ id })
        expect(toToolInputSchema(schema, target)).toMatchObject({
          type: 'object',
          properties: { drink: { type: 'string' } },
        })
      }
    },
  )

  test('takes mini schemas', () => {
    expect(toToolInputSchema(mini.object({ drink: mini.string() }))).toEqual({
      type: 'object',
      properties: { drink: { type: 'string' } },
      required: ['drink'],
    })
  })
})

test('toIssues keeps only what is safe to send', () => {
  const schema = z.object({ lines: z.array(z.object({ id: z.uuid() })) })
  const { error } = schema.safeParse({ lines: [{ id: 'secret' }] })
  expect(toIssues(error!)).toEqual([
    { path: 'lines[0].id', code: 'invalid_format', message: 'Invalid UUID' },
  ])
})

describe('applyPatch', () => {
  const schema = z.object({
    status: z.enum(['pending', 'ready']),
    limit: z.number().default(5),
    lines: z.array(z.object({ id: z.string() })),
  })
  const current = { status: 'pending' as const, limit: 9, lines: [{ id: 'latte' }] }

  test('changes only the patched keys', () => {
    const result = applyPatch(schema, current, { status: 'ready' })
    expect(result).toEqual({ ok: true, props: { ...current, status: 'ready' } })
    expect(result.ok && result.props.lines).toBe(current.lines)
    expect(current.status).toBe('pending')
  })

  test('refuses a misspelled key', () => {
    expect(applyPatch(schema, current, { statuss: 'ready' })).toEqual({
      ok: false,
      issues: [
        { path: 'statuss', code: 'unrecognized_keys', message: 'Unrecognized key: "statuss"' },
      ],
    })
  })

  test('takes extra keys when the schema is loose', () => {
    const loose = z.looseObject({ status: z.string() })
    expect(applyPatch(loose, { status: 'pending' }, { note: 'hi' })).toEqual({
      ok: true,
      props: { status: 'pending', note: 'hi' },
    })
  })

  test('takes undefined as not patched', () => {
    const withNote = z.object({ limit: z.number().default(5), note: z.string().optional() })
    const props = { limit: 9, note: 'no sugar' }
    expect(applyPatch(withNote, props, { limit: undefined, note: undefined })).toEqual({
      ok: true,
      props,
    })
    expect(applyPatch(withNote, props, { limit: undefined, note: 'hot' })).toEqual({
      ok: true,
      props: { limit: 9, note: 'hot' },
    })
    expect(applyPatch(schema, current, { statuss: undefined }).ok).toBe(false)
  })

  test('refuses a value that breaks the whole', () => {
    expect(applyPatch(schema, current, { status: 'lost' })).toMatchObject({
      ok: false,
      issues: [{ path: 'status', code: 'invalid_value' }],
    })
    const ordered = z.object({ from: z.number(), to: z.number() }).refine((v) => v.from <= v.to)
    expect(applyPatch(ordered, { from: 1, to: 2 }, { from: 3 }).ok).toBe(false)
  })
})

test('dropNullOptionals drops null only where the field is optional and not nullable', () => {
  const schema = z.object({
    optional: z.string().optional(),
    defaulted: z.number().default(1),
    nullable: z.string().nullable(),
    required: z.string(),
  })
  expect(
    dropNullOptionals(schema, {
      optional: null,
      defaulted: null,
      nullable: null,
      required: null,
      unknown: null,
    }),
  ).toEqual({ nullable: null, required: null, unknown: null })
})

test('dropNullOptionals reaches into lists and nested objects', () => {
  const line = z.object({ drink: z.string(), size: z.string().optional() })
  const schema = z.object({
    lines: z.array(line).optional(),
    pickup: z.object({ at: z.string().optional(), note: z.string().nullable() }).optional(),
  })
  expect(
    dropNullOptionals(schema, {
      lines: [{ drink: 'latte', size: null }, { drink: null, size: 'large' }, 'not a line'],
      pickup: { at: null, note: null },
    }),
  ).toEqual({
    lines: [{ drink: 'latte' }, { drink: null, size: 'large' }, 'not a line'],
    pickup: { note: null },
  })
})
