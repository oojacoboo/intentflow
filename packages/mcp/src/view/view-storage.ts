import type { FlowSnapshot } from '@intentflow/core'
import type { FlowClient, FlowClientState, FlowRecord } from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import * as z from 'zod'
import { recordSchema, recordsSchema } from '../ui-protocol.ts'
import { readStored, store } from './browser-storage.ts'

const STORED_VERSION = 1
const storageKey = 'intentflow.view-flows'
const maximumStored = 20

const viewStateSchema = z.object({
  version: z.literal(STORED_VERSION),
  /** Of the Flow that the tool result opened */
  instanceId: z.string(),
  records: recordsSchema,
  ended: recordSchema.optional(),
})
type ViewState = z.infer<typeof viewStateSchema>
const storedSchema = z.array(z.unknown())

export interface KeptFlows {
  records: FlowRecord[]
  /** The finished Flow that was closed last, when none is left */
  ended?: FlowRecord | undefined
}

export interface ViewStorage {
  /** Whether the host has the view only looked at, for example in a shared conversation */
  isReadOnly: boolean
  /** What the user made of the Flow before the host drew the view again. Undefined when that is not known */
  load: () => KeptFlows | undefined
  save: (kept: KeptFlows) => Promise<void>
}

/**
 * Keeps the Flows of a view, because the host sends the same tool result each time it draws the view
 *
 * It uses the view state of the host, else `localStorage`, else nothing. No host promises to keep either.
 */
export function createViewStorage(app: App, instanceId: string): ViewStorage {
  const capability = app.getHostCapabilities()?.viewState

  if (capability) {
    const { maxBytes, readOnly = false } = capability
    return {
      isReadOnly: readOnly,
      load: () => keptIn(app.getHostContext()?.viewState, instanceId),
      async save(kept) {
        const state: ViewState = { version: STORED_VERSION, instanceId, ...kept }
        if (readOnly || new TextEncoder().encode(JSON.stringify(state)).length > maxBytes) return
        try {
          await app.setViewState(state)
        } catch (error) {
          // The next change tries it again
          console.warn('The host did not keep the state of the view', error)
        }
      },
    }
  }

  return {
    isReadOnly: false,
    load: () =>
      readAll()
        .map((entry) => keptIn(entry, instanceId))
        .find((kept) => kept !== undefined),
    async save(kept) {
      const others = readAll().filter((entry) => !keptIn(entry, instanceId))
      const state: ViewState = { version: STORED_VERSION, instanceId, ...kept }
      store(storageKey, [...others, state].slice(-maximumStored))
    },
  }
}

function keptIn(state: unknown, instanceId: string): KeptFlows | undefined {
  const { data } = viewStateSchema.safeParse(state)
  if (data?.instanceId !== instanceId) return undefined
  const { records, ended } = data
  return { records, ...(ended && { ended }) }
}

/** The view states of all views that share this storage, oldest first */
const readAll = () => readStored(storageKey, storedSchema) ?? []

export interface ShownFlows {
  snapshots: readonly FlowSnapshot[]
  records: readonly FlowRecord[]
  /** Says something in the conversation, which needs no Flow */
  prompt: FlowClient['prompt']
}

/** A client that only shows Flows: no event is possible in them, so the buttons of a component that asks are off */
export function createShowingClient({ snapshots, records, prompt }: ShownFlows): FlowClient {
  const state: FlowClientState = {
    flows: snapshots.map((snapshot) => ({ ...snapshot, events: [], displayMode: 'inline' })),
    messages: snapshots
      .filter(({ parentInstanceId }) => parentInstanceId === undefined)
      .map(({ instanceId }) => ({ id: instanceId, role: 'flow', instanceId })),
    toolCalls: [],
    status: 'idle',
    isAnswering: false,
    errors: {},
    pending: {},
  }
  return {
    getState: () => state,
    subscribe: () => () => {},
    prompt,
    stop: async () => {},
    invoke: async () => {},
    send: async () => false,
    dismiss: async () => {},
    refresh: async () => {},
    getRecords: () => [...records],
    // The conversation is the host's, and so is what it keeps of a call
    clear: async () => {},
  }
}
