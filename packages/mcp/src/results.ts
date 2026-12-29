import { FlowError, type FlowSnapshot } from '@intentflow/core'
import type { FlowRegistry } from '@intentflow/core/runtime'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { adviceAfter, adviceOnFailure, notAsAsked, type News } from './advice.ts'
import { createDescriber, paragraphs, type DescriberOptions } from './describe.ts'
import type { Presentation } from './host.ts'
import { isForModel } from './refusal.ts'
import {
  FLOW_META_KEY,
  FOR_MODEL_META_KEY,
  VIEW_META_KEY,
  type RunAnswer,
  type ViewMeta,
} from './ui-protocol.ts'

export interface ResultsOptions {
  registry: Pick<FlowRegistry, 'getFlow'>
  onError: (error: FlowError) => void
  describeForModel?: DescriberOptions['describeForModel']
  isUsersOwn?: DescriberOptions['isUsersOwn']
  presentation: Presentation
}

/** Claude puts a file in the place of a longer result, and then the view does not open */
const maximumResultLength = 150_000

/** Turns how a call ended into tool results: text for the model, JSON for the view */
export type Results = ReturnType<typeof createResults>

export function createResults({
  registry,
  onError,
  describeForModel,
  isUsersOwn,
  presentation,
}: ResultsOptions) {
  const describer = createDescriber((intentId) => registry.getFlow(intentId), {
    describeForModel,
    isUsersOwn,
    onError: (cause) =>
      onError(new FlowError('INTERNAL_ERROR', 'describeForModel broke.', { cause })),
  })

  /** Whether there may be one, for all that the host says */
  const hasCard = presentation !== 'words'

  /** Whether a host may not show it. The application hears of that, and the result goes out all the same */
  function isTooLong(result: CallToolResult, intentIds: readonly string[]): boolean {
    const { length } = JSON.stringify(result)
    if (length <= maximumResultLength) return false
    const cause = new Error(
      `Flow "${intentIds.join(', ')}": the tool result has ${length} characters, and hosts may not show more than ${maximumResultLength}`,
    )
    onError(new FlowError('INTERNAL_ERROR', 'This is too long to be shown.', { cause }))
    return true
  }

  function describe(snapshot: FlowSnapshot, showing: Presentation | 'too-long') {
    switch (showing) {
      case 'card':
        return describer.describeShown(snapshot)
      case 'words':
        return { text: describer.describeInstance(snapshot), tellUser: undefined }
      case 'too-long':
        // The words of the model may be all that the user gets
        return describer.describeBriefly(snapshot, 'words')
      case 'unknown':
        return describer.describeBriefly(snapshot, showing)
      default:
        return showing satisfies never
    }
  }

  return {
    /** An open Flow and its children, as text for the model and as data for the view, which no model reads */
    ofFlow(
      snapshot: FlowSnapshot,
      snapshots: readonly FlowSnapshot[],
      { news, view }: { news: readonly News[]; view?: ViewMeta },
    ): CallToolResult {
      function resultFor(showing: Presentation | 'too-long'): CallToolResult {
        const described = snapshots.map((each) => describe(each, showing))
        const ownNews = described.flatMap(({ tellUser }) =>
          tellUser ? [notAsAsked(tellUser)] : [],
        )
        return {
          ...asText([
            ...described.map(({ text }) => text),
            adviceAfter(snapshot, showing, [...news, ...ownNews]),
          ]),
          _meta: { [FLOW_META_KEY]: snapshot, ...(view && { [VIEW_META_KEY]: view }) },
        }
      }
      const result = resultFor(presentation)
      const intentIds = snapshots.map(({ intentId }) => intentId)
      return isTooLong(result, intentIds) && hasCard ? resultFor('too-long') : result
    },

    /** A tool error, with how the Flow stood where that is known, and what the model is to do about it. `tool` is the one it called */
    ofFailure(
      error: FlowError,
      { snapshots = [], tool }: { snapshots?: readonly FlowSnapshot[]; tool?: string } = {},
    ): CallToolResult {
      const payload = error.toPayload()
      return {
        isError: true,
        ...asText([
          describer.describeError(payload),
          // Nobody was shown the Flow of a call that failed
          ...snapshots.map((each) => describer.describeInstance(each, false)),
          adviceOnFailure(error, presentation, tool),
        ]),
        // Claude Code gives its model this in place of the text
        ...(hasCard && { structuredContent: { ...payload } }),
        _meta: { [FOR_MODEL_META_KEY]: isForModel(error) },
      }
    },

    /** What the view asked for. Never `isError`, because a host may answer that in words of its own */
    ofRun(answer: RunAnswer, intentId = ''): CallToolResult {
      const text = 'error' in answer ? answer.error.message : 'Done.'
      const result = {
        content: [{ type: 'text' as const, text }],
        structuredContent: { ...answer },
      }
      isTooLong(result, [intentId])
      return result
    },
  }
}

const asText = (parts: Parameters<typeof paragraphs>[0]) => ({
  content: [{ type: 'text' as const, text: paragraphs(parts) }],
})
