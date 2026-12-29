import type { FlowProps, FlowSnapshot } from '@intentflow/core'
import type { FlowClient } from '@intentflow/react'
import type { CancelOrderFlow } from '../flows/order/cancel/definition.ts'

/**
 * Tracks an order once the customer has closed the dialog that said that it is cancelled
 *
 * The dialog is not in the feed, so nothing there would answer what the customer asked for. While an answer is still
 * being written it waits, so that the tracker comes last. A new chat takes the dialog away too, and tracks nothing.
 * Returns what ends it.
 */
export function followCancellations(client: FlowClient): () => void {
  let cancellations = findCancellations(client)
  const untracked = new Set<string>()
  return client.subscribe(() => {
    const { flows, messages, isAnswering } = client.getState()
    const closed = cancellations.filter(
      ({ instanceId }) => !flows.some((flow) => flow.instanceId === instanceId),
    )
    cancellations = findCancellations(client)
    if (messages.length === 0) {
      untracked.clear()
      return
    }
    for (const { props } of closed) {
      const { order } = props as FlowProps<CancelOrderFlow>
      untracked.add(order.id)
    }
    if (isAnswering) return
    for (const orderId of untracked) {
      // Not from within a change of the client
      queueMicrotask(() => void client.invoke('order.track', { orderId }))
    }
    untracked.clear()
  })
}

/** Without those that the tracker opened: they close by themselves, and the tracker shows it */
const findCancellations = (client: FlowClient): FlowSnapshot[] =>
  client
    .getState()
    .flows.filter(
      ({ intentId, state, parentInstanceId }) =>
        intentId === 'order.cancel' && state === 'cancelled' && parentInstanceId === undefined,
    )
