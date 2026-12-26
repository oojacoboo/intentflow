import { describe, expect, test } from 'vitest'
import { FlowError } from '../index.ts'
import { takeReading, withReading } from '../runtime.ts'

const textD =
  'Nothing was done, because the call does not say how well it fits. Give "unmatched": what the user asked for that this input does not hold, or an empty list when it holds everything. Give "confidence": a number from 0 to 1.'

describe('withReading', () => {
  test('puts the two fields around the own ones, all of them asked for', () => {
    const schema = {
      type: 'object' as const,
      properties: { drink: { type: 'string' } },
      required: ['drink'],
      $defs: {},
    }
    const extended = withReading(schema)
    expect(Object.keys(extended.properties)).toEqual(['unmatched', 'drink', 'confidence'])
    expect(extended).toEqual({
      type: 'object',
      properties: {
        unmatched: {
          type: 'array',
          items: { type: 'string' },
          description:
            'What the user asked for that no field of this input holds, in their own words. Compare their message with the fields, part by part: every thing, wish and condition is either in a field or in this list. An empty list when nothing is left over. Leave out small talk, what another call of yours takes care of, a question you answer in words, what the user has agreed to go without, and what is so anyway by the description of this tool.',
        },
        drink: { type: 'string' },
        confidence: {
          type: 'number',
          minimum: 0,
          maximum: 1,
          description:
            'How sure you are that this call is what the user wants, from 0 to 1. 1: they named exactly this. 0.7: it is the likeliest meaning, and you filled in no gap that matters. 0.4: it is one of several. Judge it by their words, not by how much you would like to help.',
        },
      },
      required: ['unmatched', 'drink', 'confidence'],
      $defs: {},
    })
    expect(Object.keys(schema.properties)).toEqual(['drink'])
  })
})

describe('takeReading', () => {
  test('leaves the input of the Flow', () => {
    expect(takeReading({ drink: 'latte', unmatched: ['honey'], confidence: 0.7 })).toEqual({
      input: { drink: 'latte' },
      reading: { unmatched: ['honey'], confidence: 0.7 },
    })
  })

  test.each<[unknown, string[]]>([
    [[' honey ', '', '  '], ['honey']],
    ['honey', ['honey']],
    ['', []],
    [['x'.repeat(300)], ['x'.repeat(200)]],
    [Array.from({ length: 30 }, () => 'x'), Array.from({ length: 20 }, () => 'x')],
  ])('reads what a model makes of a list (%#)', (unmatched, expected) => {
    expect(takeReading({ unmatched, confidence: 1 }).reading.unmatched).toEqual(expected)
  })

  test.each<[string, Record<string, unknown>, string[]]>([
    ['both are missing', {}, ['unmatched', 'confidence']],
    ['the list is missing', { confidence: 1 }, ['unmatched']],
    ['the number is missing', { unmatched: [] }, ['confidence']],
    ['the list is null', { unmatched: null, confidence: 1 }, ['unmatched']],
    ['an entry is no text', { unmatched: ['honey', 2], confidence: 1 }, ['unmatched']],
    ['the number is a text', { unmatched: [], confidence: '1' }, ['confidence']],
    ['the number is above 1', { unmatched: [], confidence: 80 }, ['confidence']],
    ['the number is below 0', { unmatched: [], confidence: -0.1 }, ['confidence']],
    ['the number is none', { unmatched: [], confidence: NaN }, ['confidence']],
  ])('refuses when %s', (_, given, paths) => {
    let error: FlowError | undefined
    try {
      takeReading({ drink: 'latte', ...given })
    } catch (thrown) {
      error = thrown as FlowError
    }
    expect(error).toBeInstanceOf(FlowError)
    expect(error).toMatchObject({ code: 'INVALID_PAYLOAD', message: textD })
    const issues = error!.details?.issues as { path: string }[]
    expect(issues.map(({ path }) => path)).toEqual(paths)
  })
})
