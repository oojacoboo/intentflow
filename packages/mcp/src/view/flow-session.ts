import {
  FlowError,
  type FlowDefinition,
  type FlowSnapshot,
  type RecordReference,
} from '@intentflow/core'
import {
  awaitsParent,
  createFlowClient,
  createFlowEngine,
  type FlowAgent,
  type FlowClient,
  type FlowRecord,
  type FlowRunner,
} from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import type { DescriberOptions } from '../describe.ts'
import type { ViewMeta } from '../ui-protocol.ts'
import { debounce } from './debounce.ts'
import { createInlineClient } from './inline-client.ts'
import { createModelContext } from './model-context.ts'
import { isReplaced, joinNeighbours, type Neighbour, type News } from './neighbours.ts'
import { createRemoteRunner, fourMinutes } from './remote-runner.ts'
import { createShowingClient, createViewStorage, type ViewStorage } from './view-storage.ts'

/** What the other views of the conversation mean for this one */
export interface Surroundings {
  /** The Flows of the whole conversation, oldest first. Undefined when this view was told of none */
  feed?: readonly Neighbour[]
  /** Flows of this view that a newer one has the place of, by instanceId */
  replaced: ReadonlySet<string>
  /** The finished Flow that was closed last, once no Flow is left in this view */
  ended?: FlowSnapshot | undefined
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
  /** Undefined in a host that did not tell the server of MCP Apps. The Flow is only shown then */
  meta?: ViewMeta
  describeForModel?: DescriberOptions['describeForModel']
}

/** Starts the Flows of a tool result; undefined when this page does not know the Flow, or not this version of it */
export function startFlowSession({
  app,
  flows: given,
  snapshot,
  meta,
  describeForModel,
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
  const isReadable =
    kept && (kept.records.length === 0 || snapshotsOf(flows, kept.records).length > 0)
  const records = isReadable ? kept.records : meta.records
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
  return watch({
    app,
    flows,
    client,
    storage,
    meta,
    describeForModel,
    openedId: snapshot.instanceId,
    ended: isReadable ? kept.ended : undefined,
  })
}

/** Tells the host, the model and the other views of what happens here, and listens to those views */
function watch({
  app,
  flows,
  client,
  storage,
  meta,
  describeForModel,
  openedId,
  ended,
}: Pick<FlowSessionOptions, 'app' | 'flows' | 'describeForModel'> & {
  client: FlowClient
  storage: ViewStorage
  meta: ViewMeta
  openedId: string
  /** From when the view was drawn before */
  ended: FlowRecord | undefined
}): FlowSession {
  const listeners = new Set<() => void>()
  const snapshotOf = (record: FlowRecord | undefined) => record && snapshotsOf(flows, [record])[0]
  let lastEnded = ended
  let surroundings: Surroundings = { replaced: new Set(), ended: snapshotOf(ended) }
  /** What the others know the Flows of this view to be about, by instanceId */
  const announced = new Map<string, string>()

  const conversation = JSON.stringify([meta.server, meta.session ?? null])
  const neighbours = joinNeighbours(conversation, hear)
  /** What the Flows of the others are about, as text, by instanceId */
  const known = new Map(
    neighbours.list().map(({ instanceId, about }) => [instanceId, JSON.stringify(about)]),
  )
  let saved = Promise.resolve()
  const saving = debounce(() => {
    const records = client.getRecords()
    saved = storage.save({
      records: records.filter(isNotReplaced(records, surroundings.replaced)),
      ended: lastEnded,
    })
  })

  /** The Flows that the model hears of. A child that only waits for its parent has nothing to say any more */
  function listPresent(): FlowSnapshot[] {
    const state = client.getState()
    return state.flows.filter((flow) => !awaitsParent(flow, state))
  }

  const modelContext = createModelContext(
    app,
    (intentId) => flows.find((flow) => flow.intentId === intentId),
    listPresent(),
    {
      describeForModel,
      isUsersOwn: (intentId, eventType) =>
        meta.leavesLastStep === true &&
        !meta.readOnly.includes(intentId) &&
        meta.handles[intentId]?.includes(eventType) === true,
    },
  )

  function findRoots() {
    const { flows: shown } = client.getState()
    return client
      .getRecords()
      .filter(({ parentInstanceId }) => parentInstanceId === undefined)
      .map((record) => {
        const snapshot = shown.find(({ instanceId }) => instanceId === record.instanceId)
        return { record, neighbour: toNeighbour(record, snapshot?.about) }
      })
  }

  const toNeighbour = (
    { instanceId, intentId, instanceKey, openedAt }: FlowRecord,
    about: RecordReference | undefined,
  ): Neighbour => ({
    instanceId,
    intentId,
    ...(instanceKey !== undefined && { instanceKey }),
    openedAt,
    ...(instanceId === openedId && meta.replaces !== undefined && { replaces: meta.replaces }),
    ...(about && { about }),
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

  function hear(news: News): void {
    if ('changed' in news) {
      void client.refresh(news.changed)
      return
    }
    if ('opened' in news) hearOfOpened(news.opened)
    judge()
  }

  /** A Flow with news about a record may have found it changed. One that is only drawn again has none */
  function hearOfOpened({ instanceId, about }: Neighbour): void {
    const text = JSON.stringify(about)
    if (about && known.get(instanceId) !== text) void client.refresh(about)
    known.set(instanceId, text)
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

  /** Tells the other views which Flows have opened and closed here, and what they are about */
  function announce(): void {
    const { replaced } = surroundings
    const roots = client
      .getState()
      .flows.filter(
        ({ instanceId, parentInstanceId }) =>
          parentInstanceId === undefined && !replaced.has(instanceId),
      )
      .map(({ instanceId, about }) => [instanceId, JSON.stringify(about ?? null)] as const)
    const rootIds = roots.map(([instanceId]) => instanceId)
    const news = new Map(roots.filter(([instanceId, about]) => announced.get(instanceId) !== about))
    const closedIds = [...announced.keys()].filter((instanceId) => !rootIds.includes(instanceId))
    for (const instanceId of closedIds) {
      announced.delete(instanceId)
      neighbours.close(instanceId)
    }
    if (news.size > 0) {
      for (const { neighbour } of findRoots()) {
        const about = news.get(neighbour.instanceId)
        if (about === undefined) continue
        announced.set(neighbour.instanceId, about)
        neighbours.open(neighbour)
      }
    }
    if (closedIds.length > 0 || news.size > 0) change({ feed: neighbours.list() })
  }

  /** The Flows whose handlers are at work, as they were last: one can close in the step in which it ends */
  let atWork = new Map<string, Pick<FlowSnapshot, 'intentId' | 'about'>>()

  /** Tells the other views of a record that a handler which has ended may have changed */
  function tellOfChanges(): void {
    const { flows: shown, pending } = client.getState()
    const find = (id: string) => shown.find(({ instanceId }) => instanceId === id)
    const before = atWork
    atWork = new Map(
      Object.keys(pending).flatMap((instanceId) => {
        const snapshot = find(instanceId)
        return snapshot ? [[instanceId, snapshot]] : []
      }),
    )
    for (const [instanceId, last] of before) {
      if (atWork.has(instanceId) || meta.readOnly.includes(last.intentId)) continue
      const about = find(instanceId)?.about ?? last.about
      if (about) neighbours.change(about)
    }
  }

  let lastRecords = client.getRecords()

  /** Holds on to a finished Flow whose close leaves nothing here that says what became of it */
  function noteEnd(): void {
    const records = client.getRecords()
    if (records.length === 0 && lastRecords.length > 0) {
      const last = lastRecords.findLast(({ parentInstanceId }) => parentInstanceId === undefined)
      lastEnded = last?.status === 'done' ? last : undefined
      change({ ended: snapshotOf(lastEnded) })
    }
    lastRecords = records
  }

  let wereBusy = findBusyRoots()
  const unsubscribe = client.subscribe(() => {
    saving.request()
    noteEnd()
    const areBusy = findBusyRoots()
    const hasEnded = [...wereBusy].some((rootId) => !areBusy.has(rootId))
    wereBusy = areBusy
    if (hasEnded) judge()
    const state = client.getState()
    const isShown = isNotReplaced(state.flows, surroundings.replaced)
    modelContext.note({ ...state, flows: listPresent().filter(isShown) })
    announce()
    tellOfChanges()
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
