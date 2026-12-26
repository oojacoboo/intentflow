import type { FlowSnapshot } from '@intentflow/core'
import type { FlowClient, FlowClientState, FlowRecord } from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import * as z from 'zod'
import { recordsSchema } from '../ui-protocol.ts'
import { readStored, store } from './browser-storage.ts'

const STORED_VERSION = 1
const storageKey = 'intentflow.view-flows'
const maximumStored = 20

const viewStateSchema = z.object({
  version: z.literal(STORED_VERSION),
  /** Of the Flow that the tool result opened */
  instanceId: z.string(),
  records: recordsSchema,
})
type ViewState = z.infer<typeof viewStateSchema>
const storedSchema = z.array(z.unknown())

export interface ViewStorage {
  /** Whether the host has the view only looked at, for example in a shared conversation */
  isReadOnly: boolean
  /** What the user made of the Flow before the host drew the view again. Undefined when that is not known */
  load: () => FlowRecord[] | undefined
  save: (records: FlowRecord[]) => Promise<void>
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
      load: () => recordsOf(app.getHostContext()?.viewState, instanceId),
      async save(records) {
        const state: ViewState = { version: STORED_VERSION, instanceId, records }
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
        .map((entry) => recordsOf(entry, instanceId))
        .find((records) => records !== undefined),
    async save(records) {
      const others = readAll().filter((entry) => !recordsOf(entry, instanceId))
      const state: ViewState = { version: STORED_VERSION, instanceId, records }
      store(storageKey, [...others, state].slice(-maximumStored))
    },
  }
}

function recordsOf(state: unknown, instanceId: string): FlowRecord[] | undefined {
  const { data } = viewStateSchema.safeParse(state)
  return data?.instanceId === instanceId ? data.records : undefined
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
    getRecords: () => [...records],
  }
}
