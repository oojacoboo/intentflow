import { FlowError, type JsonObjectSchema, type SchemaIssue } from '../index.ts'

/** What a matcher or a model says about a request it makes for the user */
export interface Reading {
  /** From 0 to 1; how sure it is that this is what the user wants. Left out by one that has no measure */
  confidence?: number
  /** What the user asked for and no field of the input holds, in their words */
  unmatched?: readonly string[]
}

/** The fields of a reading in the input of a tool. No Flow may have an entity, or an event a field, of these names */
export const READING_FIELDS = ['unmatched', 'confidence'] as const

const maximumEntries = 20
/** In characters */
const maximumEntryLength = 200

const unmatchedField = {
  type: 'array',
  items: { type: 'string' },
  description:
    'What the user asked for that no field of this input holds, in their own words. Compare their message with the fields, part by part: every thing, wish and condition is either in a field or in this list. An empty list when nothing is left over. Leave out small talk, what another call of yours takes care of, a question you answer in words, what the user has agreed to go without, and what is so anyway by the description of this tool.',
}

const confidenceField = {
  type: 'number',
  minimum: 0,
  maximum: 1,
  description:
    'How sure you are that this call is what the user wants, from 0 to 1. 1: they named exactly this. 0.7: it is the likeliest meaning, and you filled in no gap that matters. 0.4: it is one of several. Judge it by their words, not by how much you would like to help.',
}

/** Adds the two fields of a reading to the input schema of a tool, both required */
export function withReading(schema: JsonObjectSchema): JsonObjectSchema {
  return {
    ...schema,
    // Models fill in the fields in their order, and the number is to come after everything it is about
    properties: {
      unmatched: { ...unmatchedField },
      ...schema.properties,
      confidence: { ...confidenceField },
    },
    required: ['unmatched', ...(schema.required ?? []), 'confidence'],
  }
}

/** Takes the reading out of a tool's input; throws a FlowError INVALID_PAYLOAD when it is missing or malformed */
export function takeReading(input: Record<string, unknown>): {
  input: Record<string, unknown>
  reading: Reading
} {
  const { unmatched: givenUnmatched, confidence, ...others } = input
  const entries = typeof givenUnmatched === 'string' ? [givenUnmatched] : givenUnmatched
  const issues: SchemaIssue[] = []
  if (!isTextList(entries)) {
    issues.push({
      path: 'unmatched',
      code: 'invalid_type',
      message: 'Must be a list of texts, empty when nothing is left over',
    })
  }
  if (!isFraction(confidence)) {
    issues.push({
      path: 'confidence',
      code: typeof confidence === 'number' ? 'out_of_range' : 'invalid_type',
      message: 'Must be a number from 0 to 1',
    })
  }
  if (!isTextList(entries) || !isFraction(confidence)) {
    throw new FlowError('INVALID_PAYLOAD', missingReading, { details: { issues } })
  }
  const unmatched = entries
    .map((entry) => entry.trim().slice(0, maximumEntryLength))
    .filter(Boolean)
    .slice(0, maximumEntries)
  return { input: others, reading: { confidence, unmatched } }
}

/** Reminds the model of what went on without a place, where the intent allows that */
export function leftOver({ unmatched = [] }: Reading): string | undefined {
  if (unmatched.length === 0) return undefined
  return `This has no place for ${inQuotes(unmatched)}, and the Flow went on without it. Tell the user so in a few words.`
}

/** The user's words as they stand in a sentence: `"honey", "cinnamon"` */
export const inQuotes = (unmatched: readonly string[]): string =>
  unmatched.map((entry) => `"${entry}"`).join(', ')

const missingReading =
  'Nothing was done, because the call does not say how well it fits. Give "unmatched": what the user asked for that this input does not hold, or an empty list when it holds everything. Give "confidence": a number from 0 to 1.'

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

const isFraction = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 1
