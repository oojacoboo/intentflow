import type { JsonObjectSchema } from '@intentflow/core'
import {
  CLARIFY_TOOL,
  clarificationSchema,
  DISMISS_TOOL,
  EVENT_TOOL_PREFIX,
  oneOfTools,
  READING_FIELDS,
  withoutDemands,
  withReading,
  type MatchInput,
} from '@intentflow/core/runtime'
import { jsonSchema, tool, type ToolSet } from 'ai'

/** What a call of an offered tool stands for */
export type ToolTarget =
  /** `needsActiveFlow`: it cannot be opened once the active Flow is closed */
  | { type: 'intent'; intentId: string; needsActiveFlow: boolean }
  | { type: 'event'; eventType: string }
  | { type: 'dismiss' }
  | { type: 'clarify' }

export interface OfferedTools {
  tools: ToolSet
  targets: ReadonlyMap<string, ToolTarget>
}

/** Every Flow the user may start, every event the active Flow accepts, closing it, and asking back */
export function offerTools({ tools: flowTools, activeFlow }: MatchInput): OfferedTools {
  const tools: ToolSet = {}
  const targets = new Map<string, ToolTarget>()
  const offer = (
    name: string,
    target: ToolTarget,
    description: string,
    inputSchema: JsonObjectSchema,
  ) => {
    // Without `execute`, the call comes back as the answer. Without `validate`, so does its raw input
    tools[name] = tool({
      description,
      inputSchema: jsonSchema(inputSchema as Parameters<typeof jsonSchema>[0]),
    })
    targets.set(name, target)
  }

  for (const { name, intentId, description, inputSchema, contextRequires } of flowTools) {
    const target = {
      type: 'intent',
      intentId,
      needsActiveFlow: contextRequires !== undefined,
    } as const
    offer(name, target, description, withReading(withoutDemands(inputSchema)))
  }
  const nextToolName = oneOfTools(flowTools.filter(({ contextRequires }) => !contextRequires))

  if (activeFlow) {
    const { title, events, dismissable } = activeFlow
    for (const { type, inputSchema = noInput } of events) {
      offer(
        eventToolName(type, targets),
        { type: 'event', eventType: type },
        `Act on the open "${title}": ${type}`,
        withReading(withoutDemands(inputSchema)),
      )
    }
    if (dismissable) {
      offer(
        DISMISS_TOOL,
        { type: 'dismiss' },
        `Close the open "${title}" without completing it.`,
        nextToolName ? withReadingOfNext(nextToolName) : noInput,
      )
    }
  }

  offer(
    CLARIFY_TOOL,
    { type: 'clarify' },
    'Ask the user one question, when the request fits more than one tool or is too vague to choose.',
    clarificationSchema(flowTools),
  )
  return { tools, targets }
}

const noInput: JsonObjectSchema = { type: 'object', properties: {} }

/** Closing alone needs no reading, so neither of its fields is required */
function withReadingOfNext(nextToolName: Record<string, unknown>): JsonObjectSchema {
  const { type, properties } = withReading({
    type: 'object',
    properties: {
      next_tool: {
        ...nextToolName,
        description: 'What the user wants to open instead, if they said so.',
      },
      next_input: { type: 'object', description: 'The input for next_tool.' },
    },
  })
  const described = READING_FIELDS.map((name) => {
    const field = properties[name] as { description: string }
    return [name, { ...field, description: `Only with next_tool: ${field.description}` }] as const
  })
  return { type, properties: { ...properties, ...Object.fromEntries(described) } }
}

/** Event types may hold any character, tool names only these and at most 64 */
function eventToolName(type: string, taken: ReadonlyMap<string, unknown>): string {
  const base = `${EVENT_TOOL_PREFIX}${type}`.replaceAll(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60)
  let name = base
  for (let count = 2; taken.has(name); count += 1) name = `${base}_${count}`
  return name
}
