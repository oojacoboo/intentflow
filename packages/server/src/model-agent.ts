import type { JsonObjectSchema, Session } from '@intentflow/core'
import type { FlowDescription } from '@intentflow/core/runtime'

/** Answers one step: until the model has finished, or has called a tool of the client */
export interface ModelAgent {
  /**
   * Throw to end the answer when it cannot be given
   *
   * The user reads the message of a FlowError, or a general one instead of any other error, and `onError`
   * gets the cause.
   */
  run(step: ModelStep): Promise<void>
}

export interface ModelStep {
  /** The conversation, oldest first, with the calls and results of the message that is being answered */
  readonly messages: readonly StepMessage[]
  /** The user's Flows when the answer to this message began, as the client describes them */
  readonly flows: readonly FlowDescription[]
  /** The tools that the client carries out */
  readonly tools: readonly { name: string; description: string; inputSchema: JsonObjectSchema }[]
  /** From `resolveSession` */
  readonly session: Session
  /** Aborted when nobody waits for the answer any more or the time is up */
  readonly signal: AbortSignal
  /** Shows the user the next piece of the answer. Text after a tool call is a new message */
  readonly write: (text: string) => void
  /** Leaves a call to the client. The run ends with it, and the result comes with the next request */
  readonly call: (toolName: string, input: unknown) => void
  /**
   * Runs a tool of the endpoint's own, and shows the client the call and its result
   *
   * Rejects with a FlowError whose message is fit for the model and the user; `onError` gets the cause.
   */
  readonly runTool: <Result>(
    toolName: string,
    input: unknown,
    work: () => Result | Promise<Result>,
  ) => Promise<Result>
  /**
   * Hands the client something of this step to bring back with the results, such as the reasoning of a model
   *
   * The client does not read it. The user can, so it holds no secrets. Only what goes with a call is kept.
   * It comes back as `kept`, and like everything from a client it may have been changed.
   */
  readonly keep: (value: unknown) => void
}

export type StepMessage =
  | { role: 'user'; content: string }
  | {
      role: 'assistant'
      content: string
      toolCalls?: readonly { id: string; name: string; input: unknown }[]
      /** What `keep` handed out in that step */
      kept?: unknown
    }
  | { role: 'tool'; toolCallId: string; toolName: string; result: unknown }
