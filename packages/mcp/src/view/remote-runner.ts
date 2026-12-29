import { ERROR_CODES, FlowError, flowErrorPayloadSchema } from '@intentflow/core'
import type { FlowRunner, HandleRequest, Hydrated } from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import * as z from 'zod'
import { RUN_TOOL, type RunRequest, type ViewMeta } from '../ui-protocol.ts'

/** Claude ends a tool call after this time as well */
export const fourMinutes = 4 * 60 * 1000

const answerSchema = z.union([
  z.object({ error: flowErrorPayloadSchema }),
  z.object({ result: z.record(z.string(), z.unknown()).nullable() }),
])

/** Runs hydrators, handlers and readers in the MCP server, through the host. The server has the credentials for the API */
export function createRemoteRunner(app: App, { token, handles, readOnly }: ViewMeta): FlowRunner {
  async function run(request: RunRequest, signal: AbortSignal): Promise<object | null> {
    const given = { name: RUN_TOOL, arguments: { viewToken: token, ...request } }
    const { structuredContent } = await reach(
      app.callServerTool(given, { signal, timeout: fourMinutes }),
    )
    // A host that refuses the call answers in its own words
    const { data: answer } = answerSchema.safeParse(structuredContent)
    if (!answer) throw unreachable(structuredContent)
    if ('error' in answer) {
      const { code, message, ...options } = answer.error
      // A newer server may send a code that this view does not know
      const known = ERROR_CODES.find((each) => each === code) ?? 'MUTATION_FAILED'
      throw new FlowError(known, message, options)
    }
    return answer.result
  }

  return {
    hydrate: async ({ intentId, entities, parent }, signal) =>
      (await run({ type: 'hydrate', intentId, entities, parent }, signal)) as Hydrated,

    handles: (intentId, type) => {
      const types = handles[intentId] ?? []
      return types.includes(type) || (type.startsWith('done.') && types.includes('done.*'))
    },

    handle: async ({ instance, ...request }: HandleRequest, signal) =>
      (await run({ type: 'handle', ...instance, ...request }, signal)) ?? undefined,

    async read({ intentId, id }, signal) {
      const answer = (await run({ type: 'read', intentId, id }, signal)) as {
        value?: unknown
      } | null
      return answer?.value
    },

    isReadOnly: (intentId) => readOnly.includes(intentId),
  }
}

/** Waits for the host. One that refuses, or that is gone, has the effect of a lost connection */
async function reach<Answer>(call: Promise<Answer>): Promise<Answer> {
  try {
    return await call
  } catch (cause) {
    throw unreachable(cause)
  }
}

const unreachable = (cause: unknown) =>
  new FlowError('SERVICE_UNAVAILABLE', 'The service cannot be reached. Please try again.', {
    cause,
  })
