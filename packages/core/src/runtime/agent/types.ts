import type { JsonObjectSchema, SchemaIssue, StateValue } from '../../index.ts'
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
 * Answers what a user wrote, in as many steps as it takes, with the tools the client gives it
 *
 * It decides what to do, and the client decides what is allowed.
 */
export interface FlowAgent {
  /**
   * Answers one message
   *
   * Throw to end the turn when it cannot be answered. The user reads the message of a FlowError, or a
   * general one instead of any other error, and `onError` gets the cause. A turn that leaves the user
   * with nothing (no text after its last tool call, no Flow that it opened or changed, and no question)
   * counts as failed. A Flow that it opened and closed again is nothing, and so is one that made room for it.
   * Return `{ isAnsweredElsewhere: true }` when the answer comes in another place, such as the chat of an MCP host.
   */
  run(turn: AgentTurn): Promise<void | { isAnsweredElsewhere: boolean }>
}

/** One message to answer, with everything an agent needs for it */
export interface AgentTurn {
  readonly text: string
  /** Earlier messages, oldest first. The tool calls made for them are not included: `flows` has what became of them */
  readonly messages: ConversationMessage[]
  /**
   * Which conversation of the client it is: 1 for the one that it started with, one more after each `clear`
   *
   * For an agent that keeps something of a conversation. After a reload the client counts from 1 again.
   */
  readonly conversation: number
  /** Aborted when the user stops the answer, was asked something, or the time is up */
  readonly signal: AbortSignal
  /** Every way to act on the Flows, made when the turn begins. Calls run one at a time, in the order they were made */
  readonly tools: readonly AgentTool[]
  /** The user's Flows when the turn began: first those they can act on, the last one in the feed first */
  readonly flows: readonly FlowDescription[]
  /** Shows the user the next piece of the answer. Text after a tool call is a new message */
  readonly write: (text: string) => void
  /**
   * Runs a tool of the agent's own, and shows the call and its result, as with `tools`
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

/** A tool that acts on the user's Flows. It checks all it is given */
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
  /** What to tell the user about a call that went ahead */
  notice?: string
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
