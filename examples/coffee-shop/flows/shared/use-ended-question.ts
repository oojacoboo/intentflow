import { useIntentFlow } from '@intentflow/react'
import { useEffect, useRef } from 'react'

/**
 * Tells which Flow has ended with the answer to a question of its own, such as whether to cancel its order
 *
 * The customer was at the question then, and not at the Flow. `onEnded` has to stay the same function.
 */
export function useEndedQuestion(onEnded: (instanceId: string) => void): void {
  const { flows, pending } = useIntentFlow()
  const asking = useRef(new Set<string>())

  useEffect(() => {
    for (const { instanceId, status, parentInstanceId } of flows) {
      if (parentInstanceId !== undefined) asking.current.add(parentInstanceId)
      if (status === 'done' && asking.current.delete(instanceId)) onEnded(instanceId)
    }
    // What it asks its API after the question still belongs to the answer
    const isOver = (id: string) =>
      !pending[id] && !flows.some(({ parentInstanceId }) => parentInstanceId === id)
    asking.current = new Set([...asking.current].filter((id) => !isOver(id)))
  }, [flows, pending, onEnded])
}
