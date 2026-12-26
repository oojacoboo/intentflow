import type { ClarifyPayload, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'

/** Work the user may have to wait for */
export type StepName = 'match' | 'think' | 'hydrate' | 'handle'

/** What the Flow server tells a client, whatever the transport */
export type FlowOutput =
  /** An instance as it is now, sent every time it changes */
  | { type: 'flow'; snapshot: FlowSnapshot }
  | { type: 'error'; error: FlowErrorPayload }
  /** A whole message */
  | { type: 'text'; text: string }
  /** The next piece of a message that an agent is writing; the pieces with one messageId follow each other */
  | { type: 'textDelta'; messageId: string; delta: string }
  | { type: 'clarify'; clarify: ClarifyPayload }
  | { type: 'step'; name: StepName; phase: 'start' | 'end' }
  /** The matcher's choice; sent again with the instanceId once the Flow has started */
  | {
      type: 'selection'
      toolName: string
      intentId: string
      entities: Record<string, unknown>
      /** From 0 to 1; how sure the matcher was. Absent when it chose without one, as after a dismissal */
      confidence?: number
      instanceId?: string
    }
  /** What an agent asks of a tool, one of its own or one that acts on the Flows */
  | { type: 'toolCall'; toolCallId: string; toolName: string; input: unknown }
  /** What the tool answered, as the agent reads it. One that failed has an `error` */
  | { type: 'toolResult'; toolCallId: string; result: unknown }

export type Emit = (output: FlowOutput) => void

const nothingToWake = (): void => {}

/**
 * Runs `work` when the first output is asked for, and yields what it emits
 *
 * The work goes on to its end even when the reader stops, so a mutation is never left half way.
 */
export async function* streamOutputs(
  work: (emit: Emit) => Promise<void>,
): AsyncGenerator<FlowOutput, void, undefined> {
  const waiting: FlowOutput[] = []
  let wake = nothingToWake
  let isFinished = false

  const running = work((output) => {
    waiting.push(output)
    wake()
  }).finally(() => {
    isFinished = true
    wake()
  })
  // A reader that has left cannot be told about a failure
  running.catch(() => {})

  while (true) {
    for (let output = waiting.shift(); output; output = waiting.shift()) yield output
    if (isFinished) break
    // oxlint-disable-next-line no-await-in-loop
    await new Promise<void>((resolve) => {
      wake = resolve
    })
  }
  await running
}
