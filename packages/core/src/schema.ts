import * as core from 'zod/v4/core'
import { FlowDefinitionError } from './errors.ts'

/** A Zod 4 `z.object(...)`, classic or mini */
export type ObjectSchema = core.$ZodObject

export interface JsonObjectSchema {
  type: 'object'
  properties: Record<string, unknown>
  required?: string[]
  [keyword: string]: unknown
}

export interface SchemaIssue {
  path: string
  code: string
  message: string
}

// Zod can describe these in JSON Schema, but their values do not survive JSON or a second parse
const unsafeTypes: Partial<Record<core.$ZodTypeDef['type'], string>> = {
  pipe: 'transforms, codecs and preprocess are not allowed',
  file: 'File is not JSON',
  promise: 'Promise is not JSON',
}

// The way Zod documents for a library to look inside a schema
// oxlint-disable-next-line no-underscore-dangle
const definitionOf = (schema: core.$ZodType): core.$ZodTypeDef | undefined => schema?._zod?.def

/** The fields of an object schema, and the schema for keys it does not name */
export function objectDefinition(schema: ObjectSchema): core.$ZodObjectDef {
  return definitionOf(schema) as core.$ZodObjectDef
}

/**
 * Throws a FlowDefinitionError unless `schema` is an object schema whose values survive JSON and a second parse
 *
 * What a hydrator returns is parsed first, and again when it comes back from a storage or another process.
 */
export function assertPropsSchema(
  schema: core.$ZodType,
  intentId: string,
  field = 'schema',
): asserts schema is ObjectSchema {
  if (definitionOf(schema)?.type !== 'object') {
    throw new FlowDefinitionError(intentId, field, 'must be a Zod 4 z.object(...)')
  }
  const refuse = (path: (string | number)[], reason: string): never => {
    throw new FlowDefinitionError(intentId, [field, ...path].join('/'), reason)
  }
  try {
    core.toJSONSchema(schema, {
      io: 'input',
      unrepresentable: ({ path, message }) => refuse(path, message),
      override: ({ zodSchema, path }) => {
        const type = definitionOf(zodSchema)?.type
        const reason = type && unsafeTypes[type]
        if (reason) refuse(path, reason)
      },
    })
  } catch (error) {
    if (error instanceof FlowDefinitionError) throw error
    // Zod's own refusals, such as two schemas with one id, do not say which Flow they are in
    refuse([], error instanceof Error ? error.message : String(error))
  }
}

/** JSON Schema for a model tool or an MCP input. The root is always `{ type: 'object' }` */
export function toToolInputSchema(
  schema: ObjectSchema,
  target: 'draft-2020-12' | 'draft-07' = 'draft-2020-12',
): JsonObjectSchema {
  return toObjectJsonSchema(schema, { target })
}

/**
 * JSON Schema for the payload of an event, as a model reads it. Undefined for one that is sent by its name alone
 *
 * Without the title of the event, which is for the user who is asked about it. A description is for the model, so an
 * event that has one keeps its schema.
 */
export function toPayloadSchema(
  schema: ObjectSchema | null | undefined,
): JsonObjectSchema | undefined {
  if (!schema) return undefined
  const payload = toObjectJsonSchema(schema, { leavesOutTitle: true })
  return takesPayload(schema) || payload.description !== undefined ? payload : undefined
}

/** Whether an event has fields. One with an empty object for a schema has none, just as one with null */
export function takesPayload(schema: ObjectSchema | null | undefined): schema is ObjectSchema {
  if (!schema) return false
  const { shape, catchall } = objectDefinition(schema)
  // What z.strictObject() has for the keys that it does not name
  const refusesOthers = !catchall || definitionOf(catchall)?.type === 'never'
  return Object.keys(shape).length > 0 || !refusesOthers
}

/**
 * A schema and those that it was made from, such as by `.describe()`
 *
 * With an id, the one before is written out as a definition of its own, with its own title.
 */
function lineageOf(schema: core.$ZodType): core.$ZodType[] {
  // oxlint-disable-next-line no-underscore-dangle -- as in definitionOf
  const { parent } = schema._zod
  return parent ? [schema, ...lineageOf(parent)] : [schema]
}

function toObjectJsonSchema(
  schema: ObjectSchema,
  {
    target = 'draft-2020-12',
    leavesOutTitle = false,
  }: { target?: 'draft-2020-12' | 'draft-07'; leavesOutTitle?: boolean },
): JsonObjectSchema {
  const withoutTitle = new Set(leavesOutTitle ? lineageOf(schema) : [])
  const json = core.toJSONSchema(schema, {
    // With 'output', a field that has a default is listed as required
    io: 'input',
    target,
    override: ({ zodSchema, jsonSchema }) => {
      if (withoutTitle.has(zodSchema)) delete jsonSchema.title
      // z.int() always carries the safe integer range, which tells a model nothing
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum
    },
  })
  const { $schema: _dialect, $ref: reference, ...root } = json as Record<string, unknown>
  if (typeof reference !== 'string') return root as JsonObjectSchema
  // A root with `.meta({ id })` comes out as a bare $ref into $defs, which MCP clients reject
  const definitions = (root.$defs ?? root.definitions) as Record<string, object>
  const pointer = reference.replace(/^#\/(\$defs|definitions)\//, '')
  // Zod escapes the id as a JSON Pointer
  const id = pointer.replaceAll('~1', '/').replaceAll('~0', '~')
  const named = definitions[id] ?? definitions[pointer]
  if (!named) throw new Error(`The JSON Schema has no definition for its root "${reference}"`)
  return { ...named, ...root } as JsonObjectSchema
}

/** Zod issues in a form that is safe to send: no input values, no patterns, no nesting */
export function toIssues(error: core.$ZodError): SchemaIssue[] {
  return error.issues.map((issue) => ({
    path: core.toDotPath(issue.path),
    code: issue.code,
    message: issue.message,
  }))
}

export type PatchResult<Schema extends ObjectSchema> =
  | { ok: true; props: core.output<Schema> }
  | { ok: false; issues: SchemaIssue[] }

/**
 * Merges a patch shallowly into the current props and validates the whole
 *
 * Unknown keys are refused, because Zod would drop a misspelled one without a word. A key whose
 * value is undefined is not patched, so a field that a patch must be able to clear is nullable. The
 * patch is never parsed alone: `.partial()` would fill in defaults and reset values it left out.
 */
export function applyPatch<Schema extends ObjectSchema>(
  schema: Schema,
  current: core.output<Schema>,
  patch: Record<string, unknown>,
): PatchResult<Schema> {
  const { shape, catchall } = objectDefinition(schema)
  if (!catchall) {
    const unknownKeys = Object.keys(patch).filter((key) => !Object.hasOwn(shape, key))
    if (unknownKeys.length > 0) {
      const issues = unknownKeys.map((key) => ({
        path: key,
        code: 'unrecognized_keys',
        message: `Unrecognized key: "${key}"`,
      }))
      return { ok: false, issues }
    }
  }

  const currentProps = current as Record<string, unknown>
  const changes = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  )
  const result = core.safeParse(schema, { ...currentProps, ...changes })
  if (!result.success) return { ok: false, issues: toIssues(result.error) }

  // Parsing copies every nested value; keep the old references where nothing changed
  const props = { ...(result.data as Record<string, unknown>) }
  for (const key of Object.keys(props)) {
    if (!Object.hasOwn(changes, key) && Object.hasOwn(currentProps, key)) {
      props[key] = currentProps[key]
    }
  }
  return { ok: true, props: props as core.output<Schema> }
}

/** Models send null for "not mentioned"; drops it where the field is optional but not nullable, at any depth */
export function dropNullOptionals(
  schema: ObjectSchema,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const { shape } = objectDefinition(schema)
  return Object.fromEntries(
    Object.entries(values).flatMap(([key, value]): [string, unknown][] => {
      const field = Object.hasOwn(shape, key) ? shape[key] : undefined
      if (!field) return [[key, value]]
      if (value !== null) return [[key, dropNestedNulls(field, value)]]
      const isKept =
        core.safeParse(field, null).success || !core.safeParse(field, undefined).success
      return isKept ? [[key, value]] : []
    }),
  )
}

function dropNestedNulls(schema: core.$ZodType, value: unknown): unknown {
  const definition = definitionOf(schema) as
    | { type: string; innerType?: core.$ZodType; element?: core.$ZodType }
    | undefined
  const { type, innerType, element } = definition ?? {}
  // What `.optional()`, `.default()` and the like wrap
  if (innerType) return dropNestedNulls(innerType, value)
  if (element && Array.isArray(value)) return value.map((entry) => dropNestedNulls(element, entry))
  const isRecord = typeof value === 'object' && value !== null && !Array.isArray(value)
  return type === 'object' && isRecord
    ? dropNullOptionals(schema as ObjectSchema, value as Record<string, unknown>)
    : value
}
