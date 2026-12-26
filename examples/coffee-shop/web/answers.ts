import type { FlowContext, FlowProps, FlowSnapshot } from '@intentflow/core'
import type { FlowClient, FlowClientState } from '@intentflow/react'
import { useState, useSyncExternalStore } from 'react'
import type { CancelOrderFlow } from '../flows/order/cancel/definition.ts'
import type { PlaceOrderFlow } from '../flows/order/place/definition.ts'
import type { TrackOrderFlow } from '../flows/order/track/definition.ts'
import { lineText, refundText } from '../flows/shared/format.ts'
import { formatMoney } from '../shop/money.ts'
import { statusNames, totalOf } from '../shop/order.ts'

export type Answers = ReadonlyMap<string, string>

/**
 * What the shop says about a change that nothing else puts into words, by the id of the message before it
 *
 * "Make it large" only changes a card further up, and a cancelled order closes the dialog it was in.
 */
export function createAnswers(client: FlowClient) {
  let answers: Answers = new Map()
  /** Revision of each Flow, and the errors, when the last run was over */
  const revisions = new Map<string, number>()
  let knownErrors: FlowClientState['errors'] = {}
  /** Messages and cancellations there is nothing more to say about */
  const settled = new Set<string>()
  /** The last message when the last run was over */
  let knownMessageId: string | undefined

  /** What the visitor does in a Flow while an answer is on its way shows there, and is no news after it */
  function settleOwnActs({ flows, errors, pending }: FlowClientState): void {
    for (const { instanceId, revision, ackEventIds = [] } of flows) {
      const eventIds = pending[instanceId] ?? []
      const error = errors[instanceId]
      const isRefused = error?.eventId !== undefined && eventIds.includes(error.eventId)
      if (isRefused) knownErrors = { ...knownErrors, [instanceId]: error }
      if (isRefused || ackEventIds.some((eventId) => eventIds.includes(eventId))) {
        revisions.set(instanceId, revision)
      }
    }
  }

  function update(): void {
    const state = client.getState()
    settleOwnActs(state)
    const { flows, messages, clarification, errors, status } = state
    const last = messages.at(-1)
    if (status !== 'idle' || !last) return
    const parts: string[] = []
    // A model tells the customer itself what it did
    const isAnswered = last.role === 'assistant' && last.id !== knownMessageId
    knownMessageId = last.id

    if (last.role === 'user' && !settled.has(last.id)) {
      const changed = flows.filter(({ instanceId, revision, displayMode }) => {
        const before = revisions.get(instanceId)
        return displayMode === 'inline' && before !== undefined && revision > before
      })
      const refused = flows.flatMap(({ instanceId }) => {
        const error = errors[instanceId]
        return error && error !== knownErrors[instanceId] ? [error.message] : []
      })
      parts.push(...(refused.length > 0 ? refused : changed.flatMap(describe)))
      if (parts.length > 0 || clarification || errors['']) settled.add(last.id)
    }
    for (const flow of flows) {
      // A tracked order shows its cancellation itself
      const isCancelled =
        flow.intentId === 'order.cancel' && flow.state === 'cancelled' && !flow.parentInstanceId
      if (isCancelled && !settled.has(flow.instanceId)) {
        settled.add(flow.instanceId)
        if (!isAnswered) parts.push(...describe(flow))
      }
      revisions.set(flow.instanceId, flow.revision)
    }
    knownErrors = errors

    if (parts.length === 0) return
    const text = [answers.get(last.id), ...parts].filter(Boolean).join(' ')
    answers = new Map(answers).set(last.id, text)
  }

  return {
    getState: () => answers,
    subscribe: (listener: () => void) =>
      client.subscribe(() => {
        const before = answers
        update()
        if (answers !== before) listener()
      }),
  }
}

export function useAnswers(client: FlowClient): Answers {
  const [store] = useState(() => createAnswers(client))
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}

/** The Flow as it is now, in a sentence or two; nothing for one that has no news */
function describe({ intentId, props, context, state }: FlowSnapshot): string[] {
  switch (intentId) {
    case 'order.place': {
      const { lines, receipt, failure } = context as unknown as FlowContext<PlaceOrderFlow>
      if (receipt) return [`Order ${receipt.orderId} was placed.`]
      if (state === 'failed') return failure ? [failure] : []
      if (lines.length === 0) return ['Your order is empty now.']
      return [
        `Your order: ${lines.map(lineText).join('; ')}. ${formatMoney(totalOf(lines))} in total.`,
      ]
    }
    case 'order.track': {
      const { order } = props as FlowProps<TrackOrderFlow>
      return [`Order ${order.id}: ${statusNames[order.status]}.`]
    }
    case 'order.cancel': {
      const { order } = props as FlowProps<CancelOrderFlow>
      return [`Order ${order.id} is cancelled. ${refundText(order)}`]
    }
    default:
      return []
  }
}
