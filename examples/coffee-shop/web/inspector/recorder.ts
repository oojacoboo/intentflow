import type { AbstractAgent } from '@ag-ui/client'
import {
  CLARIFY_EVENT,
  CLIENT_MESSAGE_KEY,
  clientMessageSchema,
  FLOW_ACTIVITY_TYPE,
  FLOW_ERROR_EVENT,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  PENDING_EVENT_IDS_KEY,
  SHOWN_REVISIONS_KEY,
  toolName,
  type FlowDefinition,
  type FlowSnapshot,
  type StateValue,
} from '@intentflow/core'
import type { FlowClient } from '@intentflow/react'

export interface LogEntry {
  id: number
  /** Milliseconds since the epoch */
  at: number
  direction: 'sent' | 'received' | 'predicted'
  name: string
  summary?: string
  payload: unknown
}

/** What became of the last prompt */
export interface PromptRecord {
  text: string
  /** The intent the matcher chose, with what it read from the prompt */
  match?: { intentId: string; confidence?: number; entities: unknown }
  /** What happened when it chose none, or when an agent answered */
  answer?: string
  /** Whether an agent answers, which chooses by calling tools */
  isAgent?: boolean
}

export interface RecorderState {
  /** Newest first */
  log: readonly LogEntry[]
  prompt?: PromptRecord
  /** The last snapshot the server sent of each Flow */
  received: ReadonlyMap<string, FlowSnapshot>
}

export interface Recorder {
  getState: () => RecorderState
  subscribe: (listener: () => void) => () => void
  clear: () => void
}

type WireEvent = { type: string } & Record<string, unknown>
type ForwardedProps = Record<string, unknown> | undefined

const maximumEntries = 200

/** Listens in on the agent and the client, for the inspector; it changes nothing */
export function createRecorder({
  agent,
  client,
  definitions,
}: {
  agent: AbstractAgent
  client: FlowClient
  definitions: readonly FlowDefinition[]
}): Recorder {
  const intentIds = new Map(definitions.map(({ intentId }) => [toolName(intentId), intentId]))
  const predictions = new Map<string, string>()
  const listeners = new Set<() => void>()
  let lastId = 0
  let wasAnswering = false
  let state: RecorderState = { log: [], received: new Map() }

  function update(changes: Partial<RecorderState>): void {
    state = { ...state, ...changes }
    for (const listener of listeners) listener()
  }

  function record(entry: Omit<LogEntry, 'id' | 'at'>): void {
    lastId += 1
    update({
      log: [{ ...entry, id: lastId, at: Date.now() }, ...state.log].slice(0, maximumEntries),
    })
  }

  function updatePrompt(changes: Partial<PromptRecord>): void {
    if (state.prompt) update({ prompt: { ...state.prompt, ...changes } })
  }

  function recordRequest(forwardedProps: ForwardedProps, text: string): void {
    const { data: message } = clientMessageSchema.safeParse(forwardedProps?.[CLIENT_MESSAGE_KEY])
    if (!message) {
      const shownRevisions = forwardedProps?.[SHOWN_REVISIONS_KEY]
      const pendingEventIds = forwardedProps?.[PENDING_EVENT_IDS_KEY]
      record({
        direction: 'sent',
        name: 'prompt',
        summary: text,
        payload: {
          text,
          shownRevisions,
          ...(pendingEventIds !== undefined && { pendingEventIds }),
        },
      })
      update({ prompt: { text } })
      return
    }
    const summaries = {
      event: () => (message.type === 'event' ? message.event.type : undefined),
      invoke: () => (message.type === 'invoke' ? message.intentId : undefined),
      dismiss: () => (message.type === 'dismiss' ? titleOf(message.instanceId) : undefined),
      sync: () => undefined,
    }
    const summary = summaries[message.type]()
    record({ direction: 'sent', name: message.type, summary, payload: message })
  }

  function titleOf(instanceId: string): string | undefined {
    return state.received.get(instanceId)?.intentId
  }

  /** One entry for each message, however many pieces it comes in and whatever comes between them */
  function recordText(event: WireEvent): boolean {
    if (event.type !== 'TEXT_MESSAGE_CONTENT') return false
    const isStart = ({ payload }: LogEntry) => {
      const { type, messageId } = payload as Partial<WireEvent>
      return type === event.type && messageId === event['messageId']
    }
    const position = state.log.findIndex(isStart)
    const entry = state.log[position]
    if (!entry) return false
    const written = entry.payload as WireEvent
    const payload = { ...event, delta: `${String(written['delta'])}${String(event['delta'])}` }
    update({ log: state.log.with(position, { ...entry, summary: payload.delta, payload }) })
    return true
  }

  function recordEvent(event: WireEvent, isPrompt: boolean): void {
    if (recordText(event)) return
    record({ direction: 'received', name: event.type, summary: summarize(event), payload: event })
    if (isPrompt) recordOutcome(event)
    else recordSnapshot(event)
  }

  function recordSnapshot(event: WireEvent): FlowSnapshot | undefined {
    if (event.type !== 'ACTIVITY_SNAPSHOT') return undefined
    const { data: snapshot } = flowSnapshotSchema.safeParse(event['content'])
    if (event['activityType'] !== FLOW_ACTIVITY_TYPE || !snapshot) return undefined
    update({ received: new Map(state.received).set(snapshot.instanceId, snapshot) })
    return snapshot
  }

  /** Notes what an event says about the prompt that is being answered */
  function recordOutcome(event: WireEvent): void {
    switch (event.type) {
      case 'STEP_STARTED':
        if (event['stepName'] === 'think') updatePrompt({ isAgent: true })
        return
      case 'ACTIVITY_SNAPSHOT': {
        const snapshot = recordSnapshot(event)
        if (snapshot && !state.prompt?.match) updatePrompt({ answer: `Acted on ${snapshot.title}` })
        return
      }
      case 'TOOL_CALL_START': {
        if (state.prompt?.isAgent) return
        const name = String(event['toolCallName'])
        updatePrompt({ match: { intentId: intentIds.get(name) ?? name, entities: {} } })
        return
      }
      case 'TOOL_CALL_ARGS':
        updateMatch({ entities: parse(event['delta']) })
        return
      case 'TOOL_CALL_RESULT': {
        const { confidence } = parse(event['content']) as { confidence?: number }
        updateMatch({ confidence })
        return
      }
      case 'TEXT_MESSAGE_START':
        if (!state.prompt?.answer) updatePrompt({ answer: 'Answered in words' })
        return
      case 'CUSTOM':
        if (event['name'] === CLARIFY_EVENT) updatePrompt({ answer: 'Asked what was meant' })
    }
  }

  function updateMatch(changes: Partial<NonNullable<PromptRecord['match']>>): void {
    const match = state.prompt?.match
    if (match) updatePrompt({ match: { ...match, ...changes } })
  }

  /** Notes that an answer is over which said and did nothing. The server sends words even when it fails */
  function recordSilence(): void {
    const { isAnswering, errors } = client.getState()
    const isOver = wasAnswering && !isAnswering
    wasAnswering = isAnswering
    if (!isOver || !state.prompt || state.prompt.match || state.prompt.answer) return
    updatePrompt({
      answer: errors[''] ? 'Broke off without an answer' : 'Stopped before an answer',
    })
  }

  /** Notes a state that the client shows before the server has answered */
  function recordPredictions(): void {
    const { flows, pending } = client.getState()
    for (const shown of flows) {
      const { instanceId, intentId, context } = shown
      const isShownEarly = isPredicted(shown, state.received.get(instanceId), pending)
      const prediction = isShownEarly ? JSON.stringify([shown.state, context]) : undefined
      if (prediction !== undefined && prediction !== predictions.get(instanceId)) {
        record({
          direction: 'predicted',
          name: intentId,
          summary: stateText(shown.state),
          payload: { state: shown.state, context },
        })
      }
      if (prediction === undefined) predictions.delete(instanceId)
      else predictions.set(instanceId, prediction)
    }
  }

  agent.subscribe({
    onRunInitialized({ input }) {
      const { content } = input.messages.findLast(({ role }) => role === 'user') ?? {}
      recordRequest(input.forwardedProps, typeof content === 'string' ? content : '')
    },
    // A press runs beside an answer, so each event is told apart by the request it belongs to
    onEvent({ event, input }) {
      const forwardedProps: ForwardedProps = input.forwardedProps
      recordEvent(event as unknown as WireEvent, forwardedProps?.[CLIENT_MESSAGE_KEY] === undefined)
    },
    onRunFailed({ error }) {
      record({
        direction: 'received',
        name: 'Connection Error',
        summary: error.message,
        payload: { message: error.message },
      })
    },
  })
  client.subscribe(recordPredictions)
  client.subscribe(recordSilence)

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    clear: () => update({ log: [] }),
  }
}

/** Whether what the client shows of a Flow is ahead of what the server last said */
export function isPredicted(
  shown: FlowSnapshot,
  received: FlowSnapshot | undefined,
  pending: Record<string, string[]>,
): boolean {
  return (
    received !== undefined &&
    Object.hasOwn(pending, shown.instanceId) &&
    JSON.stringify([shown.state, shown.context]) !==
      JSON.stringify([received.state, received.context])
  )
}

export function stateText(state: StateValue): string {
  return typeof state === 'string' ? state : JSON.stringify(state)
}

function summarize(event: WireEvent): string | undefined {
  switch (event.type) {
    case 'ACTIVITY_SNAPSHOT': {
      const { data: snapshot } = flowSnapshotSchema.safeParse(event['content'])
      if (!snapshot) return undefined
      const { intentId, state, status, revision } = snapshot
      return `${intentId}: ${status === 'dismissed' ? status : stateText(state)}, revision ${revision}`
    }
    case 'CUSTOM': {
      const { data: error } = flowErrorPayloadSchema.safeParse(event['value'])
      return event['name'] === FLOW_ERROR_EVENT ? error?.code : String(event['name'])
    }
    case 'STEP_STARTED':
    case 'STEP_FINISHED':
      return String(event['stepName'])
    case 'TOOL_CALL_START':
      return String(event['toolCallName'])
    case 'TOOL_CALL_ARGS':
    case 'TEXT_MESSAGE_CONTENT':
      return String(event['delta'])
    case 'TOOL_CALL_RESULT':
      return String(event['content'])
    case 'RUN_ERROR':
      return String(event['message'])
    default:
      return undefined
  }
}

function parse(json: unknown): unknown {
  try {
    return JSON.parse(String(json))
  } catch {
    return {}
  }
}
