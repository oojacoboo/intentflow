import { FlowError, type FlowSnapshot } from '@intentflow/core'
import type { FlowTransport, TransportRequest } from '@intentflow/react'
import type { App } from '@modelcontextprotocol/ext-apps'
import type { CallToolResult } from '@modelcontextprotocol/client'
import * as z from 'zod'
import { UI_EVENT_TOOL, VIEW_TOKENS_META_KEY } from '../ui-protocol.ts'

/** Payloads are validated by the client, one by one */
const answerSchema = z.object({ snapshots: z.array(z.unknown()), errors: z.array(z.unknown()) })
const instanceSchema = z.object({ instanceId: z.string(), status: z.string() })
const viewTokensSchema = z.record(z.string(), z.string())

/** Claude ends a tool call after this time as well */
const fourMinutes = 4 * 60 * 1000

export interface BridgeTransport {
  transport: FlowTransport
  /**
   * Takes the result that opened the Flow
   *
   * Without the token in it, the server refuses what the user does.
   */
  open: (snapshot: FlowSnapshot, result: CallToolResult) => void
}

/** Carries what the user does to the MCP server, through the host the view is shown in */
export function createBridgeTransport(app: App): BridgeTransport {
  /** By instanceId. The one the view was opened with stays, because it also opens the next Flow */
  const tokens = new Map<string, string>()
  /** Finished Flows by instanceId. The server forgets them, and the user still wants the receipt */
  const finished = new Map<string, unknown>()
  let openedId: string | undefined

  function keepTokens({ _meta }: CallToolResult): void {
    const { data = {} } = viewTokensSchema.safeParse(_meta?.[VIEW_TOKENS_META_KEY])
    for (const [instanceId, token] of Object.entries(data)) tokens.set(instanceId, token)
  }

  function forget(instanceId: string): void {
    finished.delete(instanceId)
    if (instanceId !== openedId) tokens.delete(instanceId)
  }

  /** Notes how an instance stands. Returns its id, if it can be read at all */
  function note(snapshot: unknown): string | undefined {
    const { data: instance } = instanceSchema.safeParse(snapshot)
    if (instance?.status === 'dismissed') forget(instance.instanceId)
    if (instance?.status === 'done') finished.set(instance.instanceId, snapshot)
    return instance?.instanceId
  }

  /** What a request is about: the server takes a limited number, and a view can show many Flows in its life */
  function tokensFor(request: Exclude<TransportRequest, { type: 'prompt' }>): string[] {
    if (request.type === 'sync') return [...tokens.values()]
    const instanceId = request.type === 'invoke' ? openedId : request.instanceId
    const token = instanceId === undefined ? undefined : tokens.get(instanceId)
    return token === undefined ? [] : [token]
  }

  /** The host shows it to the model with the user's next message, where it can */
  function tellModel({ content }: CallToolResult): void {
    if (!app.getHostCapabilities()?.updateModelContext) return
    app.updateModelContext({ content }).catch((error: unknown) => {
      console.warn('The host did not take the new state of the Flow', error)
    })
  }

  const transport: FlowTransport = async (request, receive, signal) => {
    if (request.type === 'prompt') {
      const { text } = request
      const { isError } = await reach(
        app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }, { signal }),
      )
      if (isError) throw unavailable('The message was not sent.')
      return { isCancelled: false }
    }

    // A host that drops `_meta` leaves nothing to ask with. No answer must not read as no live Flows
    if (request.type === 'sync' && tokens.size === 0) return { isCancelled: true }
    if (request.type === 'dismiss') finished.delete(request.instanceId)
    const result = await reach(
      app.callServerTool(
        {
          name: UI_EVENT_TOOL,
          arguments: { viewTokens: tokensFor(request), message: { ...request } },
        },
        { timeout: fourMinutes },
      ),
    )
    // A host that refuses the call answers in its own words
    const { data: answer } = answerSchema.safeParse(result.structuredContent)
    if (!answer) throw unavailable('This was not possible here. Please try again.', result)
    keepTokens(result)
    const live = new Set(answer.snapshots.map(note))
    for (const snapshot of answer.snapshots) receive({ type: 'flow', snapshot })
    if (request.type === 'sync' && answer.errors.length === 0) {
      for (const [instanceId, snapshot] of finished) {
        if (!live.has(instanceId)) receive({ type: 'flow', snapshot })
      }
      for (const instanceId of tokens.keys()) {
        if (!live.has(instanceId) && !finished.has(instanceId)) forget(instanceId)
      }
    }
    for (const error of answer.errors) receive({ type: 'error', error })
    if (request.type !== 'sync') tellModel(result)
    return { isCancelled: false }
  }
  return {
    transport,
    open(snapshot, result) {
      openedId ??= snapshot.instanceId
      note(snapshot)
      keepTokens(result)
    },
  }
}

async function reach<Answer>(call: Promise<Answer>): Promise<Answer> {
  try {
    return await call
  } catch (error) {
    throw unavailable('The service cannot be reached. Please try again.', error)
  }
}

function unavailable(message: string, cause?: unknown): FlowError {
  return new FlowError('SERVICE_UNAVAILABLE', message, { cause })
}
