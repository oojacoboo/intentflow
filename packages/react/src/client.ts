import type {
  ClarifyPayload,
  ClientMessage,
  DismissRequestReason,
  DisplayMode,
  FlowErrorPayload,
  FlowSnapshot,
  UntypedEvent,
} from '@intentflow/core'

/** One entry of the transcript: something said, or the place where an inline Flow first appeared */
export type ChatMessage =
  | { id: string; role: 'user' | 'assistant'; text: string }
  | { id: string; role: 'flow'; instanceId: string }

/** Something the server's agent did to answer: it opened a Flow, acted in one, or used a tool of the application */
export interface ToolCall {
  id: string
  /** The tool's name, such as `order_place` for the Flow `order.place` */
  name: string
  input: unknown
  /** Failed when its result has an `error`, or when its run ended without one */
  status: 'running' | 'done' | 'failed'
  result?: unknown
  /** The id of the user's message that it was made for */
  messageId?: string
}

export interface FlowClientState {
  /** Live instances, in arrival order */
  flows: FlowSnapshot[]
  /** In the order of the conversation: an answer stands before a prompt that still waits for its turn */
  messages: ChatMessage[]
  /** Oldest first */
  toolCalls: ToolCall[]
  /** Running while any action is queued or on its way */
  status: 'idle' | 'running'
  /** Whether a prompt is being answered or waits for its turn, so that `stop` has something to do */
  isAnswering: boolean
  /** The server's question, until the user acts */
  clarification?: ClarifyPayload
  /** By instanceId; '' holds an error that belongs to no live instance, until the next action */
  errors: Record<string, FlowErrorPayload>
  /** The eventIds in flight, by instanceId */
  pending: Record<string, string[]>
}

export interface InvokeOptions {
  /** Overrides the Flow's own display mode */
  displayMode?: DisplayMode
}

/** Any object with a type. The first member admits interfaces, the second literals with a payload */
export type FlowClientEvent = { type: string } | UntypedEvent

/**
 * Holds the live Flows and carries what the user does to the server. Failures land in the state; no method rejects
 *
 * Events, dismissals, invokes and syncs go out in the order they were asked for, also while a prompt is
 * being answered. A prompt waits for what was asked before it.
 */
export interface FlowClient {
  /** The same object until something changes */
  getState: () => FlowClientState
  subscribe: (listener: () => void) => () => void
  prompt: (text: string) => Promise<void>
  /**
   * Ends the answer to the oldest prompt that is still open; a prompt after it has its turn next
   *
   * What was already said stays, and what the server did for it is not undone. Resolves when the Flows
   * show that, and at once when there is nothing to stop.
   */
  stop: () => Promise<void>
  invoke: (intentId: string, entities?: object, options?: InvokeOptions) => Promise<void>
  /**
   * True when the server applied the event and its handler did not fail
   *
   * The event is for the Flow as it is shown now. When something other than the user has changed it by
   * the time the event arrives, the server refuses it, and the Flow shows how it is.
   *
   * False when the event was refused or dropped, and also when the connection failed. The server may
   * have applied it even so; the Flow's state tells, because the client asks for it again.
   */
  send: (instanceId: string, event: string | FlowClientEvent) => Promise<boolean>
  dismiss: (instanceId: string, reason?: DismissRequestReason) => Promise<void>
  /** Asks for every live instance again, and removes the ones the server no longer has */
  sync: () => Promise<void>
}

/** What a client asks of the server */
export type TransportRequest =
  | ClientMessage
  | {
      type: 'prompt'
      messageId: string
      text: string
      /** The revision of each Flow on the user's screen when they wrote, by instanceId */
      shownRevisions: Record<string, number>
      /** The eventIds of what they had done before that, and the server had not answered yet */
      pendingEventIds?: string[]
    }

/** What the server answers; the payloads are validated by the client, not by the transport */
export type TransportOutput =
  | { type: 'flow'; snapshot: unknown }
  | { type: 'error'; error: unknown }
  | { type: 'clarify'; clarify: unknown }
  /** The whole text so far; a later one with the same id replaces it */
  | { type: 'message'; id: string; role: 'user' | 'assistant'; text: string }
  | { type: 'toolCall'; id: string; name: string; input: unknown }
  | { type: 'toolResult'; id: string; result: unknown }

/**
 * Carries one request to the server and passes on what comes back, until the server is finished
 *
 * Rejects when the request fails as a whole, with a FlowError where the message is fit for a user.
 * An event may then be sent once more with the same eventId, and must not be applied twice.
 * Resolves with `isCancelled` when the request was cancelled, which it has to be soon after `signal`
 * aborts; only a prompt has a signal. A `sync` that is not cancelled must be answered with every live
 * instance, because the client removes the others. A prompt runs beside other requests, which come one
 * at a time.
 */
export type FlowTransport = (
  request: TransportRequest,
  receive: (output: TransportOutput) => void,
  signal?: AbortSignal,
) => Promise<void | { isCancelled: boolean }>
