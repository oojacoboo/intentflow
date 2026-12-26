import type { ClarifyOption, FlowProps, FlowSnapshot } from '@intentflow/core'
import type { ChatMessage, FlowClient } from '@intentflow/react'
import { useState, useSyncExternalStore } from 'react'
import type { CancelOrderFlow } from '../flows/order/cancel/definition.ts'
import { refundText } from '../flows/shared/format.ts'

/** Something that stands in the feed besides what the client has in it */
export interface Aside {
  id: number
  /** Who said it; `page` for what nobody did, such as that an answer was stopped */
  from: 'user' | 'assistant' | 'page'
  text: string
  /**
   * The messages it stands after, the last one first
   *
   * A Flow gets a new message when it moves, and none is left of one that is closed. The aside stays where it was
   * then, after the next of these.
   */
  after: readonly string[]
  /** The Flow that an answer opened. The answer goes when it does */
  instanceId?: string
}

/** Where they outlast a reload, like the conversation they stand in */
export interface AsideStorage {
  /** As they were when the conversation appeared */
  initial: readonly Aside[]
  keep: (asides: readonly Aside[]) => void
}

/**
 * What stands in the feed for something that happened outside of it
 *
 * A cancelled order closes the dialog that said so, the answer that opened a Flow goes with its question, and an
 * answer that was stopped ends like any other.
 */
export function createAsides(client: FlowClient, storage?: AsideStorage) {
  let asides = storage?.initial ?? []
  let nextId = Math.max(0, ...asides.map(({ id }) => id)) + 1
  const listeners = new Set<() => void>()
  /** The dialogs that say that an order is cancelled */
  let cancellations = findCancellations()

  function findCancellations(): FlowSnapshot[] {
    // One that the tracker opened is closed before it gets there, as the tracker shows the cancellation itself
    return client
      .getState()
      .flows.filter(({ intentId, state }) => intentId === 'order.cancel' && state === 'cancelled')
  }

  function change(next: readonly Aside[]): void {
    asides = next
    storage?.keep(asides)
    for (const listener of listeners) listener()
  }

  function add(from: Aside['from'], text: string): number | undefined {
    const messages = client.getState().messages.toReversed()
    if (messages.length === 0) return undefined
    // What was said stays where it is, so nothing before it is needed
    const said = messages.findIndex(({ role }) => role !== 'flow')
    const before = said === -1 ? messages : messages.slice(0, said + 1)
    const id = nextId
    nextId += 1
    change([...asides, { id, from, text, after: before.map((message) => message.id) }])
    return id
  }

  function dropGone(): void {
    const { flows, messages } = client.getState()
    const left = asides.filter(
      ({ after, instanceId }) =>
        after.some((id) => messages.some((message) => message.id === id)) &&
        (instanceId === undefined || flows.some((flow) => flow.instanceId === instanceId)),
    )
    if (left.length < asides.length) change(left)
  }

  function update(): void {
    const { flows } = client.getState()
    const closed = cancellations.filter(
      ({ instanceId }) => !flows.some((flow) => flow.instanceId === instanceId),
    )
    cancellations = findCancellations()
    for (const { props } of closed) {
      const { order } = props as FlowProps<CancelOrderFlow>
      add('assistant', `Order ${order.id} is cancelled. ${refundText(order)}`)
    }
    dropGone()
  }

  return {
    getState: () => asides,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      const unsubscribe = client.subscribe(update)
      return () => {
        listeners.delete(listener)
        unsubscribe()
      }
    },

    /** Presses an answer to a question. One that opens a Flow stands as the customer's words until that is gone */
    choose: async ({ label, text, intentId, entities, replaces }: ClarifyOption): Promise<void> => {
      if (!intentId) {
        await client.prompt(text ?? label)
        return
      }
      const { flows: before, clarification: question } = client.getState()
      const id = add('user', label)
      await client.invoke(intentId, entities, { replaces })
      const { flows, clarification } = client.getState()
      const opened = flows.findLast(
        (flow) =>
          flow.intentId === intentId &&
          !before.some(({ instanceId }) => instanceId === flow.instanceId),
      )
      if (opened) {
        const { instanceId } = opened
        change(asides.map((aside) => (aside.id === id ? { ...aside, instanceId } : aside)))
      } else if (question && clarification === question) {
        // It could not be opened, and the customer can press the answer again
        change(asides.filter((aside) => aside.id !== id))
      }
    },

    noteStop: () => void add('page', 'You stopped the answer.'),
  }
}

export type AsideStore = ReturnType<typeof createAsides>

export function useAsides(
  client: FlowClient,
  openStorage?: () => AsideStorage,
): [readonly Aside[], AsideStore] {
  const [store] = useState(() => createAsides(client, openStorage?.()))
  return [useSyncExternalStore(store.subscribe, store.getState, store.getState), store]
}

/** The asides by the id of the message that each stands after now */
export function placeAsides(
  asides: readonly Aside[],
  messages: readonly ChatMessage[],
): ReadonlyMap<string, readonly Aside[]> {
  const ids = new Set(messages.map(({ id }) => id))
  const placed = new Map<string, Aside[]>()
  for (const aside of asides) {
    const place = aside.after.find((id) => ids.has(id))
    if (place !== undefined) placed.set(place, [...(placed.get(place) ?? []), aside])
  }
  return placed
}
