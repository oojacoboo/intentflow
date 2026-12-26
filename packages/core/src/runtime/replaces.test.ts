import { describe, expect, test } from 'vitest'
import { FlowError, type JsonObjectSchema } from '../index.ts'
import { takeReplaces, withReading, withReplaces } from '../runtime.ts'

const schema: JsonObjectSchema = {
  type: 'object',
  properties: { size: { type: 'string' } },
  required: ['size'],
}

describe('withReplaces', () => {
  test('adds an optional field, with the text it is given', () => {
    expect(withReplaces(schema, 'The Flow to replace')).toEqual({
      type: 'object',
      properties: {
        size: { type: 'string' },
        replaces: { type: 'string', description: 'The Flow to replace' },
      },
      required: ['size'],
    })
    expect(schema.properties).not.toHaveProperty('replaces')
  })

  test('leaves the reading its places, the first and the last', () => {
    const { properties, required } = withReading(withReplaces(schema))
    expect(Object.keys(properties)).toEqual(['unmatched', 'size', 'replaces', 'confidence'])
    expect(required).toEqual(['unmatched', 'size', 'confidence'])
  })
})

describe('takeReplaces', () => {
  test('takes it out of the input', () => {
    expect(takeReplaces({ size: 'large', replaces: ' flow-1 ' })).toEqual({
      input: { size: 'large' },
      replaces: 'flow-1',
    })
  })

  test.each([[{}], [{ replaces: undefined }], [{ replaces: null }], [{ replaces: ' ' }]])(
    '%j names no Flow',
    (more) => {
      expect(takeReplaces({ size: 'large', ...more })).toStrictEqual({ input: { size: 'large' } })
    },
  )

  test.each([[1], [true], [['flow-1']], [{ instanceId: 'flow-1' }]])('refuses %j', (replaces) => {
    let thrown: unknown
    try {
      takeReplaces({ replaces })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(FlowError)
    expect(thrown).toMatchObject({
      code: 'INVALID_PAYLOAD',
      details: { issues: [{ path: 'replaces', code: 'invalid_type' }] },
    })
  })
})
