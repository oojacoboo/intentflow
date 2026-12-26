import { FlowError, type FlowErrorPayload, type FlowSnapshot } from '@intentflow/core'
import type { FlowRegistry } from '@intentflow/server'
import type { CallToolResult } from '@modelcontextprotocol/server'
import type { Answer } from './answer.ts'
import { createDescriber, paragraphs } from './describe.ts'
import type { Threads } from './threads.ts'
import { VIEW_TOKENS_META_KEY } from './ui-protocol.ts'

export interface ResultsOptions {
  registry: FlowRegistry
  threads: Threads
  onError: (error: FlowError) => void
}

/** Claude puts a file in the place of a longer result, and then the view does not open */
const maximumResultLength = 150_000

/** Turns what the Flow server answered into tool results: text for the model, JSON for the view */
export type Results = ReturnType<typeof createResults>

export function createResults({ registry, threads, onError }: ResultsOptions) {
  const describer = createDescriber(registry)

  /** Every Flow that changed and all that went wrong, for the model to read */
  function describe({ snapshots, errors }: Answer, threadId?: string, advice?: string) {
    const handle = threadId === undefined ? undefined : threads.handleOf(threadId)
    const text = paragraphs([
      ...errors.map(describer.describeError),
      ...snapshots.map((snapshot) => describer.describeInstance(snapshot, handle)),
      advice,
    ])
    return { content: [{ type: 'text' as const, text }] }
  }

  /** Tells the application that its props are too much for a host; the result goes out all the same */
  function checkLength(result: CallToolResult, { snapshots }: Answer): CallToolResult {
    const { length } = JSON.stringify(result)
    if (length > maximumResultLength) {
      const intentIds = snapshots.map(({ intentId }) => intentId).join(', ')
      const cause = new Error(
        `Flow "${intentIds}": the tool result has ${length} characters, and hosts may not show more than ${maximumResultLength}`,
      )
      onError(new FlowError('INTERNAL_ERROR', 'This is too long to be shown.', { cause }))
    }
    return result
  }

  return {
    /** One Flow as `structuredContent`, with the others that changed beside it in the text */
    ofFlow(
      snapshot: FlowSnapshot,
      answer: Answer,
      threadId: string,
      advice?: string,
    ): CallToolResult {
      const result = {
        ...describe(answer, threadId, advice),
        structuredContent: { ...snapshot },
      }
      return checkLength(result, answer)
    },

    /** Everything that changed as `structuredContent`, for the view */
    ofView(answer: Answer, threadId?: string): CallToolResult {
      const result = {
        ...describe(answer, threadId),
        ...(answer.errors.length > 0 && { isError: true }),
        structuredContent: { ...answer },
      }
      return checkLength(result, answer)
    },

    /** A tool error, with the state the Flows are in where that is known */
    ofFailure(error: FlowErrorPayload, answer?: Answer, threadId?: string): CallToolResult {
      return {
        isError: true,
        ...describe(answer ?? { snapshots: [], errors: [error] }, threadId),
        structuredContent: { ...error },
      }
    },

    /** The part of a result that lets the view act in the Flows it shows. The model does not get to see it */
    async viewMeta(
      snapshots: readonly FlowSnapshot[],
      threadId: string,
    ): Promise<Pick<CallToolResult, '_meta'>> {
      const live = snapshots.filter(({ status }) => status !== 'dismissed')
      const tokens = await Promise.all(
        live.map(async ({ instanceId }) => [
          instanceId,
          await threads.issueViewToken({ instanceId, threadId }),
        ]),
      )
      return { _meta: { [VIEW_TOKENS_META_KEY]: Object.fromEntries(tokens) } }
    },

    /** Whatever a tool threw, in the form that is safe to send */
    toPayload(thrown: unknown): FlowErrorPayload {
      const error = FlowError.from(thrown)
      if (error.category === 'internal' || error.cause !== undefined) onError(error)
      return error.toPayload()
    },
  }
}
