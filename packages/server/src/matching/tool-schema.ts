import type { JsonObjectSchema } from '@intentflow/core'
import { UNREAD_KEYWORD } from './entities.ts'

/**
 * Drops the root's `required` and every default, so a model leaves out what the user did not say
 *
 * The Flow server checks the input against the Flow's own schema and tells what is missing.
 */
export function withoutDemands({
  required: _required,
  ...schema
}: JsonObjectSchema): JsonObjectSchema {
  return withoutDefaults(schema)
}

/** Drops what would tell a model something that the user did not say */
export function withoutDefaults(schema: JsonObjectSchema): JsonObjectSchema {
  return strip(schema) as JsonObjectSchema
}

/** Keywords whose keys are names that the application chose, "default" among them */
const namedSchemas = new Set(['properties', 'patternProperties', '$defs', 'definitions'])
/** Keywords that would tell a model what the user did not say, or that some providers refuse */
const leftOut = new Set(['default', UNREAD_KEYWORD])
/** Keywords that hold values, not schemas */
const plainValues = new Set(['const', 'enum', 'examples'])

function strip(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(strip)
  if (typeof schema !== 'object' || schema === null) return schema
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([keyword]) => !leftOut.has(keyword))
      .map(([keyword, value]) => {
        if (plainValues.has(keyword)) return [keyword, value]
        if (!namedSchemas.has(keyword)) return [keyword, strip(value)]
        const schemas = Object.entries(value as Record<string, unknown>)
        return [keyword, Object.fromEntries(schemas.map(([name, named]) => [name, strip(named)]))]
      }),
  )
}
