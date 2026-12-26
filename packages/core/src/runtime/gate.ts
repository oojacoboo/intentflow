import { FlowError, type FlowDefinition } from '../index.ts'
import type { WhenUnmatched } from './definitions.ts'
import { inQuotes, type Reading } from './reading.ts'
import type { FlowRegistry } from './registry.ts'
import type { Refusal, Turns } from './turns.ts'

/** How a request with a reading was judged */
export interface Decision {
  /** What the user wrote, when it is known. Over MCP it is not */
  text?: string
  intentId: string
  /** The type of the event; absent when a Flow was to open */
  event?: string
  outcome: 'proceed' | 'ask'
  /** Why the user has to be asked */
  reason?: 'unmatched' | 'confidence'
  confidence?: number
  /** The one that applied */
  minimumConfidence: number
  unmatched: readonly string[]
}

export interface GateOptions {
  registry: Pick<FlowRegistry, 'getRegistration'>
  turns: Turns
  /** For every intent without its own */
  minimumConfidence: number
  whenUnmatched: WhenUnmatched
  onDecision?: (decision: Decision) => void
}

/** A request that parses and is possible now */
export interface JudgedRequest {
  flow: FlowDefinition
  /** The type of the event; absent when a Flow is to open */
  event?: string
  /** What tells it from another request: the parsed input, and the instance it is for */
  target: unknown
  reading: Reading | undefined
  /** Only looks, so that whoever goes ahead is not reported twice */
  isCheck?: boolean
}

export type Gate = ReturnType<typeof createGate>

/** Of every intent, where neither it nor the application says another one */
export const defaultMinimumConfidence = 0.5

/** Judges how well a request that somebody made for the user fits what the user said */
export function createGate(options: GateOptions) {
  const { registry, turns, onDecision } = options

  function limitsOf(intentId: string) {
    const intent = registry.getRegistration(intentId)?.intent
    return {
      minimumConfidence: intent?.minimumConfidence ?? options.minimumConfidence,
      whenUnmatched: intent?.whenUnmatched ?? options.whenUnmatched,
    }
  }

  function tell(decision: Decision): void {
    try {
      onDecision?.(decision)
    } catch {
      // A failing listener must not fail the request
    }
  }

  return {
    /**
     * Throws NEEDS_CLARIFICATION when the user has to be asked, and returns what goes ahead without a place
     *
     * What does not fit is judged before the number, because a model's own number runs high.
     */
    judge({ flow, event, target, reading, isCheck }: JudgedRequest): readonly string[] {
      if (!reading) return []
      const { intentId, meta } = flow
      const turn = turns.find()
      const { minimumConfidence, whenUnmatched } = limitsOf(intentId)
      const { confidence } = reading
      const unmatched = (reading.unmatched ?? []).filter((entry) => entry.trim() !== '')

      const isUnsure = confidence !== undefined && !(confidence >= minimumConfidence)
      let reason: Refusal['reason'] | undefined
      if (unmatched.length > 0 && whenUnmatched === 'ask') reason = 'unmatched'
      else if (isUnsure) reason = 'confidence'
      const request = [intentId, event ?? null, target]
      const before = reason ? undefined : turn?.findRefusal(request)

      const outcome = reason || before ? 'ask' : 'proceed'
      if (outcome === 'ask' || !isCheck) {
        const because = reason ?? before?.reason
        tell({
          ...(turn && { text: turn.text }),
          intentId,
          ...(event !== undefined && { event }),
          outcome,
          ...(because && { reason: because }),
          ...(confidence !== undefined && { confidence }),
          minimumConfidence,
          unmatched,
        })
      }
      if (reason) {
        turn?.refuse(request, { reason, unmatched })
        const describe = reason === 'unmatched' ? hasNoPlace : notSureEnough
        throw refused(describe(event !== undefined, meta.title, unmatched), { reason, unmatched })
      }
      if (before) throw refused(sameAgain(event !== undefined, before), before)
      return unmatched
    },
  }
}

/** One line, because a reader of errors may take one line as one error */
function refused(message: string, { reason, unmatched }: Refusal): FlowError {
  return new FlowError('NEEDS_CLARIFICATION', message.replaceAll(/\s+/g, ' '), {
    details: { reason, unmatched: [...unmatched] },
  })
}

const nothing = (isEvent: boolean) => (isEvent ? 'Nothing was sent' : 'Nothing was opened')

const hasNoPlace = (isEvent: boolean, title: string, unmatched: readonly string[]) =>
  `${nothing(isEvent)}, because "${title}" has no place for: ${inQuotes(unmatched)}. First work out what the user most likely wants it for. Then compare that with what the tools take and with what their descriptions say. If a field does hold it, call this tool again with it in that field. If something else would serve the same purpose, tell the user in a few words that you do not have what they asked for, and offer the closest, best first. Going on without it can be one of the answers. If nothing comes close, tell them so, and offer to go on without it or what else you can do. Do not drop it silently, and do not claim to have it.`

const notSureEnough = (isEvent: boolean, title: string) =>
  `${nothing(isEvent)}, because you are not sure enough that "${title}" is what the user wants. Do not call it again with a higher number. Ask one question that settles it, with the likeliest meanings as the answers.`

const sameAgain = (isEvent: boolean, { reason, unmatched }: Refusal) =>
  `${nothing(isEvent)}. This is the same input as before, and only what you say about it has changed. ${
    reason === 'unmatched'
      ? `Before, you said that this had no place in it: ${inQuotes(unmatched)}.`
      : 'Before, you were not sure enough that this is what the user wants.'
  } Ask the user now.`

/** What every further call gets once the user was asked something */
export const waitsForUser = (): FlowError =>
  new FlowError(
    'INVALID_TRANSITION',
    'You asked the user a question. Wait for the answer before you do anything else.',
  )
