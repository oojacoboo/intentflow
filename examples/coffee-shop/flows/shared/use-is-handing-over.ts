import { awaitsParent } from '@intentflow/core/runtime'
import { useFlow, useIntentFlow } from '@intentflow/react'

/**
 * Whether a Flow has ended, and is there only until the one that opened it has taken that in
 *
 * It looks as it did when its last step began, so that no other card flashes up before it closes.
 */
export function useIsHandingOver(): boolean {
  const { instanceId } = useFlow()
  const state = useIntentFlow()
  const flow = state.flows.find((other) => other.instanceId === instanceId)
  return flow !== undefined && awaitsParent(flow, state)
}
