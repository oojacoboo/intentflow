import {
  applyEvent,
  stateMeta,
  type FlowDefinition,
  type MachineState,
  type UntypedEvent,
} from '@intentflow/core'

/** Whether an event makes a Flow open another one, which no call of a model can do */
export function startsChild(
  flow: FlowDefinition,
  state: MachineState,
  props: Record<string, unknown>,
  event: UntypedEvent,
): boolean {
  const { child } = stateMeta(flow, applyEvent(flow, state, event).state, props)
  if (!child) return false
  return JSON.stringify(child) !== JSON.stringify(stateMeta(flow, state, props).child)
}
