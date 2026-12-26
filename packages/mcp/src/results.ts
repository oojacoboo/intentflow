import { FlowError, type FlowSnapshot } from '@intentflow/core'
import type { FlowRegistry } from '@intentflow/core/runtime'
import type { CallToolResult } from '@modelcontextprotocol/server'
import type { Answer } from './answer.ts'
import { createDescriber, paragraphs } from './describe.ts'
import { Refusal } from './refusal.ts'
import { FOR_MODEL_META_KEY, VIEW_META_KEY, type RunAnswer, type ViewMeta } from './ui-protocol.ts'

export interface ResultsOptions {
  registry: Pick<FlowRegistry, 'getFlow'>
  onError: (error: FlowError) => void
}

/** Claude puts a file in the place of a longer result, and then the view does not open */
const maximumResultLength = 150_000

/** Turns how a call ended into tool results: text for the model, JSON for the view */
export type Results = ReturnType<typeof createResults>

export function createResults({ registry, onError }: ResultsOptions) {
  const describer = createDescriber((intentId) => registry.getFlow(intentId))

  function textOf({ snapshots, errors }: Answer, isShown: boolean, advice?: string) {
    const text = paragraphs([
      ...errors.map(describer.describeError),
      ...snapshots.map((snapshot) => describer.describeInstance(snapshot, isShown)),
      advice,
    ])
    return { content: [{ type: 'text' as const, text }] }
  }

  /** Tells the application that its props are too much for a host; the result goes out all the same */
  function checkLength(result: CallToolResult, intentIds: readonly string[]): CallToolResult {
    const { length } = JSON.stringify(result)
    if (length > maximumResultLength) {
      const cause = new Error(
        `Flow "${intentIds.join(', ')}": the tool result has ${length} characters, and hosts may not show more than ${maximumResultLength}`,
      )
      onError(new FlowError('INTERNAL_ERROR', 'This is too long to be shown.', { cause }))
    }
    return result
  }

  return {
    /** An open Flow as `structuredContent`, with its children beside it in the text */
    ofFlow(
      snapshot: FlowSnapshot,
      snapshots: readonly FlowSnapshot[],
      { advice, view }: { advice?: string; view?: ViewMeta },
    ): CallToolResult {
      const result = {
        ...textOf({ snapshots, errors: [] }, true, advice),
        structuredContent: { ...snapshot },
        ...(view && { _meta: { [VIEW_META_KEY]: view } }),
      }
      return checkLength(
        result,
        snapshots.map(({ intentId }) => intentId),
      )
    },

    /** A tool error, with how the Flow stood where that is known, and what the model is to do about it */
    ofFailure(
      error: FlowError,
      { snapshots = [], advice }: { snapshots?: readonly FlowSnapshot[]; advice?: string } = {},
    ): CallToolResult {
      const payload = error.toPayload()
      // The gate and the reading of the input are of core, and speak to the model too
      const isForModel =
        error instanceof Refusal || ['NEEDS_CLARIFICATION', 'INVALID_PAYLOAD'].includes(error.code)
      return {
        isError: true,
        // Nobody was shown the Flow of a call that failed
        ...textOf({ snapshots, errors: [payload] }, false, advice),
        structuredContent: { ...payload },
        _meta: { [FOR_MODEL_META_KEY]: isForModel },
      }
    },

    /** What the view asked for. Never `isError`, because a host may answer that in words of its own */
    ofRun(answer: RunAnswer, intentId = ''): CallToolResult {
      const text = 'error' in answer ? answer.error.message : 'Done.'
      const result = {
        content: [{ type: 'text' as const, text }],
        structuredContent: { ...answer },
      }
      return checkLength(result, [intentId])
    },
  }
}
