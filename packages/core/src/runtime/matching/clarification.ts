import type { ClarifyOption, ClarifyPayload, JsonObjectSchema } from '../../index.ts'
import { READING_FIELDS } from '../reading.ts'
import type { ToolDefinition } from '../registry.ts'
import { REPLACES_FIELD } from '../replaces.ts'

const maximumOptions = 3

/** The input of the tool with which a model asks the user; each answer can lead to one of `tools` */
export function clarificationSchema(tools: readonly ToolDefinition[]): JsonObjectSchema {
  const flowToolName = oneOfTools(tools)
  return {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'The question.' },
      options: {
        type: 'array',
        description: 'Up to three answers to choose from.',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'The answer, in a few words.' },
            description: { type: 'string' },
            ...(flowToolName && {
              tool: { ...flowToolName, description: 'The tool that this answer leads to.' },
              input: { type: 'object', description: 'The input for that tool.' },
            }),
          },
          required: ['label'],
        },
      },
    },
    required: ['message'],
  }
}

/** The question a model asked, or undefined without one. An answer that leads nowhere is sent as text */
export function readClarification(
  input: Record<string, unknown>,
  intentOf: (toolName: string) => string | undefined,
): ClarifyPayload | undefined {
  const message = textOf(input.message)
  if (message === undefined) return undefined
  const options = (Array.isArray(input.options) ? input.options : [])
    .flatMap((given): ClarifyOption[] => {
      const option = recordOf(given)
      const label = textOf(option.label)
      if (label === undefined) return []
      const description = textOf(option.description)
      const intentId = typeof option.tool === 'string' ? intentOf(option.tool) : undefined
      return [
        {
          label,
          ...(description && { description }),
          ...(intentId === undefined
            ? { text: label }
            : { intentId, ...readInput(recordOf(option.input)) }),
        },
      ]
    })
    .slice(0, maximumOptions)
  return { message, ...(options.length > 0 && { options }) }
}

const notEntities: readonly string[] = [...READING_FIELDS, REPLACES_FIELD]

/** The user chooses an answer themselves, so what the model says about it does not count */
function readInput(input: Record<string, unknown>): Pick<ClarifyOption, 'entities' | 'replaces'> {
  const replaces = textOf(input[REPLACES_FIELD])
  return {
    entities: Object.fromEntries(
      Object.entries(input).filter(([field]) => !notEntities.includes(field)),
    ),
    ...(replaces !== undefined && { replaces }),
  }
}

/** The names of tools as a schema, or undefined without any: an empty enum is not a valid schema */
export function oneOfTools(tools: readonly ToolDefinition[]) {
  return tools.length > 0 ? { type: 'string', enum: tools.map(({ name }) => name) } : undefined
}

export function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}
