import type { JsonObjectSchema } from '@intentflow/core'
import { expect, test } from 'vitest'
import { forModel } from './input-schema.ts'

test('a model gets a schema without the keyword that is meant for the keyword matcher', () => {
  const schema: JsonObjectSchema = {
    type: 'object',
    properties: {
      drinks: {
        type: 'array',
        items: {
          type: 'object',
          properties: { note: { type: 'string', 'x-unread': true, description: 'A wish' } },
        },
      },
      leftOut: { type: 'string', 'x-unread': true },
    },
    required: ['drinks'],
  }
  expect(forModel(schema)).toEqual({
    type: 'object',
    properties: {
      drinks: {
        type: 'array',
        items: {
          type: 'object',
          properties: { note: { type: 'string', description: 'A wish' } },
        },
      },
      leftOut: { type: 'string' },
    },
    required: ['drinks'],
  })
})
