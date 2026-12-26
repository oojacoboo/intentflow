import * as core from 'zod/v4/core'
import {
  dropNullOptionals,
  FlowError,
  toIssues,
  toolName,
  toToolInputSchema,
  type ClarifyOption,
  type ClarifyPayload,
  type SchemaIssue,
  type Session,
} from '../../index.ts'
import { openingHasConsequences } from '../consequences.ts'
import { readClarification } from '../matching/clarification.ts'
import type { FlowRegistry } from '../registry.ts'
import { describeValues } from './wording.ts'

/**
 * Reads the question that a model asks the user; throws a FlowError when it cannot be shown as it is
 *
 * A press on an answer opens a Flow without a further check by the model, so an answer that could not
 * open the Flow it names is refused here.
 */
export function readQuestion(
  registry: FlowRegistry,
  session: Session,
  given: Record<string, unknown>,
): ClarifyPayload {
  const offered = registry.toToolDefinitions({ session, includeContextual: true })
  const clarify = readClarification(
    given,
    (name) => offered.find((tool) => tool.name === name)?.intentId,
  )
  if (!clarify) {
    const issues = [{ path: 'message', code: 'invalid_type', message: 'The question is missing' }]
    throw new FlowError('INVALID_PAYLOAD', inputDoesNotFit, { details: { issues } })
  }
  const options = clarify.options?.map((option) => asItIs(registry, option))
  return { ...clarify, ...(options && { options }) }
}

/**
 * An answer to a question, in the words of the framework when a press on it can set something off at once
 *
 * The press is the user's yes, so what it is a yes to cannot be left to the model.
 */
function asItIs(registry: FlowRegistry, option: ClarifyOption): ClarifyOption {
  const { label, intentId, entities = {}, replaces } = option
  if (intentId === undefined) return option
  const flow = registry.getFlow(intentId)!
  const given = dropNullOptionals(flow.entities, entities)
  const parsed = core.safeParse(flow.entities, given)
  if (!parsed.success) {
    throw badOption(
      `The answer "${label}" cannot open ${toolName(intentId)}, because its input does not fit. Correct it, or give the label alone.`,
      toIssues(parsed.error),
    )
  }
  if (!openingHasConsequences({ registry }, { intentId })) return { ...option, entities: given }

  const { title } = flow.meta
  const details = describeValues(parsed.data, toToolInputSchema(flow.entities))
  const words = details ? `${title}, with ${details}` : title
  if (words.length > maximumLabel) {
    throw badOption(
      `The input for ${toolName(intentId)} has more details than the user can be shown on a button. Give fewer.`,
    )
  }
  const description = 'This can change something as soon as it opens.'
  return {
    label: words,
    description,
    intentId,
    entities: given,
    ...(replaces !== undefined && { replaces }),
  }
}

/** In characters */
const maximumLabel = 200

const badOption = (message: string, issues?: SchemaIssue[]) =>
  new FlowError('INVALID_ENTITIES', message, { ...(issues && { details: { issues } }) })

/** What a model reads when its input does not parse */
export const inputDoesNotFit =
  'Nothing was done, because the input does not fit. If you misread the user, correct it. If they want a value that is not listed, the application does not have it: leave it out, put their words in "unmatched", and offer what comes close. If something is missing that only they know, ask them for it.'
