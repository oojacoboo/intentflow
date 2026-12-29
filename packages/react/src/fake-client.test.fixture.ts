import { FlowError, type FlowSnapshot } from '@intentflow/core'
import type { ChatMessage, FlowClient, FlowClientState } from '@intentflow/core/runtime'
import { vi } from 'vitest'

/** A client whose state a test sets, for tests that only look at what is rendered and asked for */
export function createFakeClient(snapshots: FlowSnapshot[] = []) {
  const listeners = new Set<() => void>()
  let state: FlowClientState = {
    flows: snapshots,
    messages: snapshots.map(entryOf),
    toolCalls: [],
    status: 'idle',
    isAnswering: false,
    errors: {},
    pending: {},
  }
  const client = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    prompt: vi.fn<FlowClient['prompt']>(async () => {}),
    stop: vi.fn<FlowClient['stop']>(async () => {}),
    invoke: vi.fn<FlowClient['invoke']>(async () => {}),
    send: vi.fn<FlowClient['send']>(async () => true),
    dismiss: vi.fn<FlowClient['dismiss']>(async () => {}),
    refresh: vi.fn<FlowClient['refresh']>(async () => {}),
    getRecords: () => [],
    clear: vi.fn<FlowClient['clear']>(async () => {}),
  } satisfies FlowClient

  function change(changes: Partial<FlowClientState>): void {
    state = { ...state, ...changes }
    for (const listener of listeners) listener()
  }
  return {
    client,
    change,
    /** Adds a Flow at the end, changes one where it stands, or takes one out that is dismissed */
    put: (snapshot: FlowSnapshot): void => {
      const { instanceId, status } = snapshot
      const isKnown = state.flows.some((flow) => flow.instanceId === instanceId)
      if (status === 'dismissed') {
        change({
          flows: state.flows.filter((flow) => flow.instanceId !== instanceId),
          messages: state.messages.filter((message) => !isEntryOf(message, instanceId)),
        })
      } else if (isKnown) {
        change({
          flows: state.flows.map((flow) => (flow.instanceId === instanceId ? snapshot : flow)),
        })
      } else {
        change({
          flows: [...state.flows, snapshot],
          messages: [...state.messages, entryOf(snapshot)],
        })
      }
    },
    fail: (instanceId: string, message: string): void => {
      const error = new FlowError('MUTATION_FAILED', message, { instanceId })
      change({ errors: { ...state.errors, [instanceId]: error.toPayload() } })
    },
  }
}

const entryOf = ({ instanceId }: FlowSnapshot): ChatMessage => ({
  id: instanceId,
  role: 'flow',
  instanceId,
})

const isEntryOf = (message: ChatMessage, instanceId: string): boolean =>
  message.role === 'flow' && message.instanceId === instanceId
