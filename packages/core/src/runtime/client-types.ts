import type {
  ClarifyPayload,
  DismissRequestReason,
  DisplayMode,
  FlowErrorPayload,
  FlowSnapshot,
  RecordReference,
  UntypedEvent,
} from '../index.ts'
import type { ConsequentialEvents, FlowAgent } from './agent/types.ts'
import type { FlowEngineOptions } from './engine.ts'
import type { IntentMatcher } from './matching/types.ts'
import type { FlowRecord } from './records.ts'

/** One entry of the feed: something said, or the place of an inline Flow */
export type ChatMessage =
  | { id: string; role: 'user' | 'assistant'; text: string }
  /** The id is a new one, such as `flow_1#2`, when words have moved the Flow to the end */
  | { id: string; role: 'flow'; instanceId: string }

/** Something that was done to answer a message: a Flow was opened, or an agent used one of its tools */
export interface ToolCall {
  id: string
  /** The tool's name, such as `order_place` for the Flow `order.place` */
  name: string
  input: unknown
  /** Failed when its result has an `error`, or when the answer ended without one */
  status: 'running' | 'done' | 'failed'
  result?: unknown
  /** The id of the user's message that it was made for */
  messageId: string
}

export interface FlowClientState {
  /** The live Flows, in the order of the feed */
  flows: FlowSnapshot[]
  /** In the order of the feed: an answer stands before a prompt that still waits for its turn */
  messages: ChatMessage[]
  /** Oldest first */
  toolCalls: ToolCall[]
  /** Running while a hydrator or a handler is at work, or a prompt is being answered or waits */
  status: 'idle' | 'running'
  /** Whether a prompt is being answered or waits for its turn, so that `stop` has something to do */
  isAnswering: boolean
  /** The question that was asked last, with its answers, until the user acts. Its words are in `messages` too */
  clarification?: ClarifyPayload
  /** By instanceId, until the next event of that Flow; '' holds one that belongs to no live Flow, until the user acts */
  errors: Record<string, FlowErrorPayload>
  /** By instanceId, the types of the events whose handler is at work or that wait for one */
  pending: Record<string, string[]>
}

export interface InvokeOptions {
  /** Overrides the Flow's own display mode */
  displayMode?: DisplayMode
  /** The open Flow that this one takes the place of. It closes once the new one has opened */
  replaces?: string
}

/** Any object with a type. The first member admits interfaces, the second literals with a payload */
export type FlowClientEvent = { type: string } | UntypedEvent

/** `sessionStorage`, `localStorage` and React Native's `AsyncStorage` fit as they are */
export interface FlowStorage {
  getItem: (key: string) => string | null | Promise<string | null>
  setItem: (key: string, value: string) => void | Promise<void>
  removeItem: (key: string) => void | Promise<void>
}

export interface FlowClientOptions extends FlowEngineOptions {
  /** Answers what the user writes, such as `agUiAgent` from `@intentflow/react`. Not together with `matcher` */
  agent?: FlowAgent
  /** Finds what the user writes without a model, such as `keywordMatcher()`. It has no default */
  matcher?: IntentMatcher
  /**
   * Where the conversation and its Flows outlast a reload. Without one they live in memory only
   *
   * A Flow of `records` that is kept there too is taken from there.
   */
  storage?: FlowStorage
  /** Defaults to `intentflow`. Put the user's id in it where several people share a device */
  storageKey?: string

  /** Matches this close to the best one lead to a question. Defaults to 0.1 */
  ambiguityMargin?: number
  /**
   * When words may send an event that has consequences, such as one that places an order. Defaults to `shown`
   *
   * It holds for an agent and for a matcher.
   */
  consequentialEvents?: ConsequentialEvents
  /** Sends the props, context and output of the Flows to the model. Defaults to true */
  includeFlowData?: boolean

  /** Defaults to 5 minutes. Infinity means no limit */
  agentTimeoutMs?: number
  /** For one message. Defaults to 50 */
  maximumToolCalls?: number
  /** In characters. Defaults to 4000 */
  maximumPromptLength?: number
}

/** Holds the Flows of one user and runs them. Failures land in the state; no method rejects */
export interface FlowClient {
  /** The same object until something changes */
  getState: () => FlowClientState
  subscribe: (listener: () => void) => () => void
  /** Answers what the user wrote, with the agent or the matcher. Prompts are answered one after another */
  prompt: (text: string) => Promise<void>
  /**
   * Ends the answer to the oldest prompt that is still open; a prompt after it has its turn next
   *
   * What was already said stays, and what was done for it is not undone. It resolves when nothing of that
   * answer is at work any more.
   */
  stop: () => Promise<void>
  invoke: (intentId: string, entities?: object, options?: InvokeOptions) => Promise<void>
  /**
   * True when the Flow took the event and its handler did not fail
   *
   * An event that only changes the screen has been applied when `send` returns.
   */
  send: (instanceId: string, event: string | FlowClientEvent) => Promise<boolean>
  dismiss: (instanceId: string, reason?: DismissRequestReason) => Promise<void>
  /**
   * Asks your API for a record again, for every Flow about it, such as after news from outside
   *
   * Without a Flow about it, nothing is asked. It resolves once the Flows have it, and never rejects. A new
   * call ends the request that is under way, so gather news that comes faster than your API answers.
   */
  refresh: (about: RecordReference) => Promise<void>
  /**
   * Starts a new conversation: every message and every Flow is gone, here and in the `storage`
   *
   * The state is empty when the call returns, and nothing that ends later brings anything of it back. Answers
   * are stopped. A handler that is at work goes on, so your API does what it was asked to, but the user hears
   * nothing of it here. It resolves when the `storage` has let go of the text, or `onError` was told that it failed.
   */
  clear: () => Promise<void>
  /**
   * The live Flows as plain JSON, in the order of the feed, for whoever keeps them or passes them on
   *
   * A child whose end its parent has not taken for sure is among them, so that a client that starts with them takes it.
   */
  getRecords: () => FlowRecord[]
}
