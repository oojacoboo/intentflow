import { FlowError, type JsonObjectSchema } from '../index.ts'

/** The field with which a model names the open Flow that its call takes the place of. No Flow may have an entity of this name */
export const REPLACES_FIELD = 'replaces'

/** For a model that also has the events of the open Flow */
export const REPLACES_ON_PAGE =
  'Only when no event of the open Flow can make the change: the instanceId of the open Flow that this one takes the place of. Give the whole input as it should be now, with what stays the same. Leave it out when the user wants another one beside it.'

/** For a model in an MCP host, which does not have them */
export const REPLACES_OVER_MCP =
  'The instanceId of the open Flow that this one takes the place of, when the user wants that one changed. Give the whole input as it should be now, with what stays the same. When the open one holds a choice that this input has no field for, call flow_send_event instead, with the event that makes that choice again. Leave it out when they want another one beside it.'

/**
 * Adds the optional field `replaces` to the input schema of a tool that opens a Flow
 *
 * The description defaults to the one for a page. Call it before `withReading`, whose last field has to
 * stay the last.
 */
export function withReplaces(
  schema: JsonObjectSchema,
  description: string = REPLACES_ON_PAGE,
): JsonObjectSchema {
  return {
    ...schema,
    properties: { ...schema.properties, [REPLACES_FIELD]: { type: 'string', description } },
  }
}

/**
 * Takes `replaces` out of a tool's input; throws a FlowError INVALID_PAYLOAD when it is no text
 *
 * Some models fill in every optional field, so null and an empty text count as left out.
 */
export function takeReplaces(input: Record<string, unknown>): {
  input: Record<string, unknown>
  replaces?: string
} {
  const { [REPLACES_FIELD]: given, ...others } = input
  if (given === undefined || given === null) return { input: others }
  if (typeof given !== 'string') {
    const issues = [{ path: REPLACES_FIELD, code: 'invalid_type', message: 'Must be a text' }]
    throw new FlowError('INVALID_PAYLOAD', unreadable, { details: { issues } })
  }
  const replaces = given.trim()
  return { input: others, ...(replaces && { replaces }) }
}

const unreadable =
  'Nothing was done, because "replaces" is no text. Give the instanceId of the open Flow that this one takes the place of, or leave it out.'
