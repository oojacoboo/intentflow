import type { FlowErrorPayload, FlowSnapshot } from '@intentflow/core'

/** How a call ended: a tool result has room for the outcome, not for the steps */
export interface Answer {
  /** The Flow and its children, as they are now */
  snapshots: readonly FlowSnapshot[]
  errors: readonly FlowErrorPayload[]
}
