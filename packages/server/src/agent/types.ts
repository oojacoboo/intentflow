import type { JsonObjectSchema, SchemaIssue, Session, StateValue } from '@intentflow/core'
import type { ConversationMessage } from '../matching/types.ts'

/** An event that runs a handler which may change something, such as one that places an order */
export type ConsequentialEvents =
  /** The agent sends it only to a Flow that is still as the user saw it when they wrote */
  | 'shown'
  /** Only the user sends it, in the Flow */
  | 'never'
  /** The agent sends it whenever the Flow accepts it */
  | 'always'

/**
 * Answers what a user wrote, in as many steps as it takes, with the tools the Flow server gives it
 *
 * Implement it on any SDK or program; `aiSdkAgent` is one on the AI SDK. It decides what to do, and the
 * server decides what is allowed.
 */
export interface FlowAgent {
  /**
   * Answers one message
   *
   * Throw to end the turn when it cannot be answered. The user reads the message of a FlowError, or a
   * general one instead of any other error, and `onError` gets the cause. A turn that leaves the user
   * with nothing (no text after its last tool call, no Flow that it opened or changed, and no question)
   * counts as failed. A Flow that it opened and closed again is nothing, and so is one that made room for it.
   */
  run(turn: AgentTurn): Promise<void>
  /** Defaults to `shown`. See `hasConsequences` for which events this is about */
  readonly consequentialEvents?: ConsequentialEvents
  /** Whether the agent gets the props, context and output of the Flows. Defaults to true */
  readonly includeFlowData?: boolean
  /** The tools it has besides the ones it is given, so that a name used twice is found at the start */
  readonly toolNames?: readonly string[]
}

/** One message to answer, with everything an agent needs for it */
export interface AgentTurn {
  readonly text: string
  /** Earlier messages, oldest first. The tool calls made for them are not included: `flows` has what became of them */
  readonly messages: ConversationMessage[]
  readonly session: Session
  readonly threadId: string
  /** Aborted when the user has gone or the time is up */
  readonly signal: AbortSignal
  /** What the server holds the agent to: its `consequentialEvents`, or the default */
  readonly consequentialEvents: ConsequentialEvents
  /** Whether `flows` and the results of `tools` have the data of the Flows: its `includeFlowData`, or the default */
  readonly includeFlowData: boolean
  /** Every way to act on the Flows. Calls run one at a time, in the order they were made */
  readonly tools: readonly AgentTool[]
  /** The user's Flows when they wrote: first those they can act on, the last one changed first */
  readonly flows: readonly FlowDescription[]
  /** Sends the user the next piece of the answer. Text after a tool call is a new message */
  readonly write: (text: string) => void
  /**
   * Runs a tool of the agent's own, and shows the client the call and its result, as with `tools`
   *
   * Rejects with a FlowError whose message is fit for the model and the user; `onError` gets the cause.
   * It counts for `maximumToolCalls` as well: past that, the work is not started.
   */
  readonly runTool: <Result>(
    toolName: string,
    input: unknown,
    work: () => Result | Promise<Result>,
  ) => Promise<Result>
}

/** A tool that acts on the user's Flows. It is bound to the user and their thread, and checks all it is given */
export interface AgentTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: JsonObjectSchema
  /** Never rejects: what was refused or has failed is a result with an `error`, for the model to read */
  readonly execute: (input: unknown) => Promise<AgentToolResult>
}

/** Plain JSON for the model to read. Text in it comes from the application and other people */
export interface AgentToolResult {
  /** The Flow the call was about, as it is now */
  flow?: FlowDescription
  /** What else the user has, with the data of those that this call changed */
  otherFlows?: FlowDescription[]
  error?: AgentToolError
  /** The user was asked something, so the agent has to stop and wait for the answer */
  endsTurn?: true
}

export interface AgentToolError {
  code: string
  /** Why, and what to do instead */
  message: string
  issues?: SchemaIssue[]
  /** A tool that opens what the application suggests in place of it */
  suggestion?: { tool: string; title: string; input?: Record<string, unknown> }
}

/** One Flow of the user, in the form a model reads */
export interface FlowDescription {
  instanceId: string
  title: string
  /** The tool that opens such a Flow */
  tool: string
  /** `waiting`: for a Flow that it opened, which the user finishes first */
  status: 'open' | 'waiting' | 'finished' | 'closed'
  state: StateValue
  /** What `send_event` can send now */
  events?: FlowEventDescription[]
  /** What the user sees. Text when it was too long, and then cut off */
  data?: { props: Record<string, unknown>; context: Record<string, unknown> } | string
  output?: unknown
  /** What the finished Flow suggests next */
  followUp?: { tool: string; label?: string; input?: Record<string, unknown> }
}

export interface FlowEventDescription {
  type: string
  /** JSON Schema of the payload */
  payload?: JsonObjectSchema
  /**
   * The agent cannot send it now: `consequentialEvents` leaves it to the user
   *
   * The same rule refuses it, whatever the payload. An event whose payload can decide what the Flow does
   * has no mark, so such a one can be refused as well.
   */
  onlyUser?: true
}
