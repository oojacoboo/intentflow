import {
  acceptedEvents,
  applyEvent,
  canAccept,
  restoreFromSnapshot,
  type FlowDefinition,
  type FlowSnapshot,
  type UntypedEvent,
} from '@intentflow/core'
import { warnInDevelopment } from './development.ts'

/** An event the user already sees the result of, and the server has not acknowledged */
export interface PredictedEvent {
  eventId: string
  event: UntypedEvent
}

/** Whether the Flow's machine takes the event; undefined when this definition cannot tell */
export function predictAcceptance(
  flow: FlowDefinition,
  snapshot: FlowSnapshot,
  event: UntypedEvent,
): boolean | undefined {
  return orUnknown(snapshot, () => canAccept(flow, restoreFromSnapshot(flow, snapshot), event))
}

/** The server's snapshot with the unacknowledged events applied; as it is when nothing can be predicted */
export function predictSnapshot(
  flow: FlowDefinition | undefined,
  snapshot: FlowSnapshot,
  predicted: readonly PredictedEvent[],
): FlowSnapshot {
  if (!flow || predicted.length === 0) return snapshot
  const prediction = orUnknown(snapshot, () => {
    let state = restoreFromSnapshot(flow, snapshot)
    let isChanged = false
    for (const { event } of predicted) {
      const step = applyEvent(flow, state, event)
      state = step.state
      isChanged ||= step.changed
    }
    if (!isChanged) return snapshot
    return {
      ...snapshot,
      state: state.value,
      context: state.context,
      status: state.status,
      tags: state.tags,
      events: acceptedEvents(flow, state),
      ...(state.output !== undefined && { output: state.output }),
    }
  })
  return prediction ?? snapshot
}

function orUnknown<Result>(snapshot: FlowSnapshot, predict: () => Result): Result | undefined {
  try {
    return predict()
  } catch (error) {
    warnInDevelopment(
      `Cannot predict ${snapshot.intentId}; its definition here may differ from the server's`,
      error,
    )
    return undefined
  }
}
