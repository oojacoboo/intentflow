import type { FlowSnapshot } from '@intentflow/core'
import type { FlowClient, FlowClientState } from '@intentflow/core/runtime'

/**
 * The same client with every Flow inline, in a conversation that is the host's
 *
 * The page is as high as its content, so nothing has room to open over it.
 */
export function createInlineClient(client: FlowClient): FlowClient {
  let source: FlowClientState | undefined
  let state: FlowClientState
  const inline = new WeakMap<FlowSnapshot, FlowSnapshot>()

  function asInline(snapshot: FlowSnapshot): FlowSnapshot {
    if (snapshot.displayMode === 'inline') return snapshot
    const known = inline.get(snapshot) ?? { ...snapshot, displayMode: 'inline' }
    inline.set(snapshot, known)
    return known
  }

  return {
    ...client,
    getState() {
      const next = client.getState()
      if (next !== source) {
        const flows = next.flows === source?.flows ? state.flows : next.flows.map(asInline)
        state = { ...next, flows }
        source = next
      }
      return state
    },
    invoke: (intentId, entities, options) =>
      client.invoke(intentId, entities, { ...options, displayMode: 'inline' }),
    // A new chat is the host's to start, and the card belongs to the old one
    clear: async () => {},
  }
}
