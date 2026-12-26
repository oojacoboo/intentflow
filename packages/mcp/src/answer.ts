import type { FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import type { FlowOutput } from '@intentflow/server'

/** How a call to the Flow server ended: a tool result has room for the outcome, not for the steps */
export interface Answer {
  /** The last snapshot of each instance, in the order they first appeared */
  snapshots: FlowSnapshot[]
  errors: FlowErrorPayload[]
}

export async function collect(outputs: AsyncIterable<FlowOutput>): Promise<Answer> {
  const snapshots = new Map<string, FlowSnapshot>()
  const errors: FlowErrorPayload[] = []
  for await (const output of outputs) {
    if (output.type === 'flow') snapshots.set(output.snapshot.instanceId, output.snapshot)
    else if (output.type === 'error') errors.push(output.error)
  }
  return { snapshots: [...snapshots.values()], errors }
}
