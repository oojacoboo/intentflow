import { FlowError, type FlowDefinition, type FlowSnapshot } from '@intentflow/core'
import {
  createFlowClient,
  createFlowEngine,
  type FlowAgent,
  type FlowClient,
  type FlowRecord,
  type FlowRunner,
} from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import type { ViewMeta } from '../ui-protocol.ts'
import { debounce } from './debounce.ts'
import { createInlineClient } from './inline-client.ts'
import { createModelContext } from './model-context.ts'
import { isReplaced, joinNeighbours, type Neighbour } from './neighbours.ts'
import { createRemoteRunner, fourMinutes } from './remote-runner.ts'
import { createShowingClient, createViewStorage, type ViewStorage } from './view-storage.ts'

/** What the other views of the conversation mean for this one */
export interface Surroundings {
  /** The Flows of the whole conversation, oldest first. Undefined when this view was told of none */
  feed?: readonly Neighbour[]
  /** Flows of this view that a newer one has the place of, by instanceId */
  replaced: ReadonlySet<string>
}

/** The Flows of one tool result, at work in this page */
export interface FlowSession {
  client: FlowClient
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes */
  getSurroundings: () => Surroundings
  /** Writes down what is not yet kept, and stops listening */
  end: () => Promise<void>
}

export interface FlowSessionOptions {
  /** Connected to its host */
  app: App
  flows: readonly FlowDefinition[]
  /** The Flow that the call opened */
  snapshot: FlowSnapshot
  /** Undefined when the host dropped the `_meta` of the result. The Flow is only shown then */
  meta?: ViewMeta
}

/** Starts the Flows of a tool result; undefined when this page does not know the Flow, or not this version of it */
export function startFlowSession({
  app,
  flows: given,
  snapshot,
  meta,
}: FlowSessionOptions): FlowSession | undefined {
  // The MCP server checks permissions. This page does not know the user, and would refuse every Flow that has some
  const flows = given.map((flow): FlowDefinition => ({ ...flow, permissions: undefined }))
  if (!flows.some(({ intentId }) => intentId === snapshot.intentId)) return undefined
  // No method of a client rejects
  const prompt = (text: string) =>
    say(app, text).catch((error: unknown) => console.warn('The message was not sent', error))

  if (!meta) {
    const client = createShowingClient({ snapshots: [snapshot], records: [], prompt })
    const surroundings: Surroundings = { replaced: new Set() }
    return {
      client,
      subscribe: () => () => {},
      getSurroundings: () => surroundings,
      end: async () => {},
    }
  }

  const storage = createViewStorage(app, snapshot.instanceId)
  const kept = storage.load()
  // A Flow that was closed stays closed. One that this page cannot read any more is shown as it was opened
  const records =
    kept && (kept.length === 0 || snapshotsOf(flows, kept).length > 0) ? kept : meta.records
  const snapshots = snapshotsOf(flows, records)
  if (snapshots.length === 0 && records.length > 0) return undefined

  const client = storage.isReadOnly
    ? createShowingClient({ snapshots, records, prompt })
    : createInlineClient(
        createFlowClient({
          registry: flows,
          runner: createRemoteRunner(app, meta),
          agent: conversationOf(app),
          records,
          handlerTimeoutMs: fourMinutes,
        }),
      )
  return watch({ app, flows, client, storage, meta, openedId: snapshot.instanceId })
}

/** Tells the host, the model and the other views of what happens here, and listens to those views */
function watch({
  app,
  flows,
  client,
  storage,
  meta,
  openedId,
}: Pick<FlowSessionOptions, 'app' | 'flows'> & {
  client: FlowClient
  storage: ViewStorage
  meta: ViewMeta
  openedId: string
}): FlowSession {
  const listeners = new Set<() => void>()
  let surroundings: Surroundings = { replaced: new Set() }
  /** Flows of this view that the others know of */
  const announced = new Set<string>()

  const conversation = JSON.stringify([meta.server, meta.session ?? null])
  const neighbours = joinNeighbours(conversation, judge)
  let saved = Promise.resolve()
  const saving = debounce(() => {
    const records = client.getRecords()
    saved = storage.save(records.filter(isNotReplaced(records, surroundings.replaced)))
  })
  const modelContext = createModelContext(
    app,
    (intentId) => flows.find((flow) => flow.intentId === intentId),
    client.getState().flows,
  )

  const findRoots = () =>
    client
      .getRecords()
      .filter(({ parentInstanceId }) => parentInstanceId === undefined)
      .map((record) => ({ record, neighbour: toNeighbour(record) }))

  const toNeighbour = ({ instanceId, intentId, instanceKey, openedAt }: FlowRecord): Neighbour => ({
    instanceId,
    intentId,
    ...(instanceKey !== undefined && { instanceKey }),
    openedAt,
    ...(instanceId === openedId && meta.replaces !== undefined && { replaces: meta.replaces }),
  })

  function change(next: Partial<Surroundings>): void {
    surroundings = { ...surroundings, ...next }
    for (const listener of listeners) listener()
  }

  /** The top Flows of the families in which a handler is at work */
  function findBusyRoots(): ReadonlySet<string> {
    const { flows: shown, pending } = client.getState()
    return new Set(Object.keys(pending).map((instanceId) => rootIdOf(shown, instanceId)))
  }

  /** Closes the Flows of this view that a newer one has the place of */
  function judge(): void {
    const feed = neighbours.list()
    const { flows: shown } = client.getState()
    const busyRoots = findBusyRoots()
    const replacedIds = findRoots()
      // A receipt stays, and one whose handler is at work is judged once that has ended
      .filter(({ record }) => record.status === 'active' && !busyRoots.has(record.instanceId))
      .filter(({ neighbour }) => isReplaced(neighbour, feed))
      .map(({ neighbour }) => neighbour.instanceId)
      .filter((instanceId) => !surroundings.replaced.has(instanceId))
    modelContext.forget(familiesOf(shown, replacedIds))
    change({ feed, replaced: new Set([...surroundings.replaced, ...replacedIds]) })
    // Drawn again it stays closed, also when the newer one is gone by then
    if (replacedIds.length > 0) saving.request()
    announce()
  }

  /** Tells the other views which Flows have opened and closed here */
  function announce(): void {
    const { replaced } = surroundings
    const roots = client
      .getState()
      .flows.filter(
        ({ instanceId, parentInstanceId }) =>
          parentInstanceId === undefined && !replaced.has(instanceId),
      )
      .map(({ instanceId }) => instanceId)
    const openedIds = roots.filter((instanceId) => !announced.has(instanceId))
    const closedIds = [...announced].filter((instanceId) => !roots.includes(instanceId))
    for (const instanceId of closedIds) {
      announced.delete(instanceId)
      neighbours.close(instanceId)
    }
    if (openedIds.length > 0) {
      for (const { neighbour } of findRoots()) {
        if (!openedIds.includes(neighbour.instanceId)) continue
        announced.add(neighbour.instanceId)
        neighbours.open(neighbour)
      }
    }
    if (closedIds.length > 0 || openedIds.length > 0) change({ feed: neighbours.list() })
  }

  let wereBusy = findBusyRoots()
  const unsubscribe = client.subscribe(() => {
    saving.request()
    const areBusy = findBusyRoots()
    const hasEnded = [...wereBusy].some((rootId) => !areBusy.has(rootId))
    wereBusy = areBusy
    if (hasEnded) judge()
    const state = client.getState()
    const isShown = isNotReplaced(state.flows, surroundings.replaced)
    modelContext.note({ ...state, flows: state.flows.filter(isShown) })
    announce()
  })
  judge()

  return {
    client,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    getSurroundings: () => surroundings,
    async end() {
      unsubscribe()
      neighbours.leave()
      modelContext.end()
      saving.flush()
      await saved
    },
  }
}

/** Whether a Flow, or the one at the top of its family, still has its place */
export const isNotReplaced =
  (flows: readonly Relative[], replaced: ReadonlySet<string>) =>
  ({ instanceId }: Relative): boolean =>
    !replaced.has(rootIdOf(flows, instanceId))

type Relative = Pick<FlowRecord, 'instanceId' | 'parentInstanceId'>

const familiesOf = (flows: readonly Relative[], rootIds: readonly string[]): string[] =>
  flows
    .map(({ instanceId }) => instanceId)
    .filter((instanceId) => rootIds.includes(rootIdOf(flows, instanceId)))

function rootIdOf(flows: readonly Relative[], instanceId: string): string {
  const parentId = flows.find((flow) => flow.instanceId === instanceId)?.parentInstanceId
  return parentId === undefined ? instanceId : rootIdOf(flows, parentId)
}

/** How Flows look, without running anything. Leaves out what the definitions of this page cannot read */
function snapshotsOf(
  flows: readonly FlowDefinition[],
  records: readonly FlowRecord[],
): FlowSnapshot[] {
  const idle: FlowRunner = {
    hydrate: () => new Promise(() => {}),
    handles: () => false,
    handle: async () => {},
    isReadOnly: () => true,
  }
  const engine = createFlowEngine({
    registry: flows,
    runner: idle,
    records,
    handlerTimeoutMs: Infinity,
  })
  return engine.getSnapshots()
}

/** Hands what a component says for the user to the chat around the view, where it is answered */
function conversationOf(app: App): FlowAgent {
  return {
    async run({ text }) {
      await say(app, text)
      return { isAnsweredElsewhere: true }
    },
  }
}

async function say(app: App, text: string): Promise<void> {
  const { isError } = await app
    .sendMessage({ role: 'user', content: [{ type: 'text', text }] })
    .catch((cause: unknown) => {
      throw notSent(cause)
    })
  if (isError) throw notSent()
}

const notSent = (cause?: unknown) =>
  new FlowError('SERVICE_UNAVAILABLE', 'The message was not sent.', { cause })
