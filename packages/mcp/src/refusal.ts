import { FlowError, toIssues, type SchemaIssue } from '@intentflow/core'
import { inputDoesNotFit } from '@intentflow/core/runtime'
import type { ZodError } from 'zod'

/** A refusal in words for the model. The view does not show it, because the user did nothing it could be an answer to */
export class Refusal extends FlowError {}

/** Throws once the host has given up the call, so that nothing of it begins any more */
export function assertWanted(signal: AbortSignal): void {
  if (signal.aborted) throw new FlowError('SERVICE_UNAVAILABLE', 'The call was cancelled.')
}

/** Whether the application is to hear of an error. A refusal is the business of whoever called */
export const isFault = ({ category, code, cause }: FlowError): boolean =>
  category === 'internal' || code === 'INVALID_PROPS' || cause !== undefined

/** What a model reads when its input does not parse. `path` leads to the part that `issues` are about */
export function doesNotFit(
  code: 'INVALID_ENTITIES' | 'INVALID_PAYLOAD',
  issues: readonly SchemaIssue[] | ZodError,
  path = '',
): Refusal {
  const found = 'issues' in issues ? toIssues(issues) : issues
  const located = found.map((issue) => ({
    ...issue,
    path: [path, issue.path].filter(Boolean).join('.'),
  }))
  return new Refusal(code, inputDoesNotFit, { details: { issues: located } })
}
