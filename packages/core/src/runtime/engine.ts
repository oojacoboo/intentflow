import {
  acceptedEvents,
  applyEvent,
  applyPatch,
  canAccept,
  checkPermissions,
  FlowError,
  parseHandlerResult,
  startMachine,
  stateMeta,
  type ChildFlow,
  type DismissReason,
  type DisplayMode,
  type FlowDefinition,
  type FlowSnapshot,
  type MachineState,
  type RecordReference,
  type Session,
  type UntypedEvent,
} from '../index.ts'
import { isSameJson, isSameWhenKept } from '../json.ts'
import { faultOfFraction, faultOfWhenUnmatched, type WhenUnmatched } from './definitions.ts'
import { createGate, defaultMinimumConfidence, type Decision } from './gate.ts'
import { createInstances } from './instances.ts'
import { createLock } from './lock.ts'
import type { Reading } from './reading.ts'
import { randomId, type FlowRecord } from './records.ts'
import { createRefresher, isSameRecord, recordKey, type GivenRecord } from './refresh.ts'
import type { FlowRegistry } from './registry.ts'
import { isClearRefusal, runHandler, runHydrator, toHandlerError } from './run.ts'
import {
  assertPermitted,
  createRunner,
  flowNotFound,
  parseEntities,
  parseEvent,
  parseProps,
  type FlowRunner,
  type Hydrated,
  type HydrateRequest,
} from './runner.ts'
import { assertDelay, withTimeLimit } from './time-limit.ts'
import { createTurns, type Turns } from './turns.ts'

/**
 * What was being done when an error was reported
 *
 * `load` and `save` are about the storage, and `read` about a record that the client asked for again.
 */
export interface ErrorInfo {
  operation: 'invoke' | 'send' | 'dismiss' | 'prompt' | 'load' | 'save' | 'read'
  intentId?: string
  instanceId?: string
}

export interface FlowEngineOptions {
  /** With a `runner`, the definitions alone are enough */
  registry: FlowRegistry | readonly FlowDefinition[]
  /** Runs hydrators and event handlers. Defaults to those of the registry */
  runner?: FlowRunner
  /**
   * What this user may use, as the application knows it. Flows that need more are not offered
   *
   * It hides and protects nothing. The API decides.
   */
  session?: Session
  /** Flows to start with, such as the one that an MCP tool returned */
  records?: readonly FlowRecord[]
  /** The confidence a request of a matcher or a model needs, from 0 to 1. Defaults to 0.5 */
  minimumConfidence?: number
  /** For every intent that does not say. Defaults to `ask` */
  whenUnmatched?: WhenUnmatched
  /** Receives each judgement of a reading, to tune the limits by. It holds words of the user */
  onDecision?: (decision: Decision) => void
  /** Defaults to 60 seconds. Infinity means no limit */
  handlerTimeoutMs?: number
  /** Receives what broke, with its cause. Defaults to `console.error` */
  onError?: (error: FlowError, info: ErrorInfo) => void
  /** Makes instanceIds, and the ids of messages in a client. The default uses `crypto.getRandomValues` */
  generateId?: () => string
  /** Milliseconds since the epoch */
  now?: () => number
}

export interface OpenRequest {
  intentId: string
  entities?: Record<string, unknown>
  /** Defaults to the Flow's own */
  displayMode?: DisplayMode
  /** The open Flow that this one takes the place of. It closes once the new one has opened */
  replaces?: string
  /** Left out for what a person does */
  reading?: Reading
}

export interface SendRequest {
  instanceId: string
  event: UntypedEvent
  /** Left out for what a person does */
  reading?: Reading
  /** Refused with STATE_CONFLICT when the Flow has another revision at the event's turn */
  expectedRevision?: number
  /** Moves the Flow to the end of the feed, because words asked for it */
  isFromWords?: boolean
}

export interface FlowEngine {
  /** Everything that `open` or `send` checks before it changes something, the gate included. Throws the refusal */
  check: (request: OpenRequest | SendRequest) => void
  open: (request: OpenRequest) => Promise<FlowSnapshot>
  /**
   * Ends when the handler has answered
   *
   * An event that only changes the screen has been applied when `send` returns.
   */
  send: (request: SendRequest) => Promise<FlowSnapshot>
  dismiss: (instanceId: string, reason: DismissReason) => Promise<void>
  /** In the order of the feed, as `getRecords` */
  getSnapshots: () => FlowSnapshot[]
  /** The live Flows. One whose handler is at work is as it would be if that failed, with `unfinished` */
  getRecords: () => FlowRecord[]
  subscribe: (listener: () => void) => () => void
}

/** Hears what a request does to the Flows, besides its own result */
export interface EngineWatcher {
  /** Every change of a Flow, also that it closed */
  onChange?: (snapshot: FlowSnapshot) => void
  /** What failed in another Flow than the request was for, or after it, such as a child that could not open */
  onFailure?: (error: FlowError, instanceId: string) => void
  /** The Flow is back as before an event whose handler may have changed something and gave no usable answer */
  onUnanswered?: (instanceId: string, eventType: string) => void
  /** Words moved this Flow to the end of the feed. It may have stood there already */
  onMove?: (instanceId: string) => void
  /** The record of the Flow was read, and has taken its machine to another state */
  onOvertaken?: (instanceId: string) => void
}

/** What has to hold when the turn of a request comes. The user can go on while it waits */
export interface Conditions {
  /** Once it is aborted, nothing of the request begins any more */
  signal?: AbortSignal
  /**
   * Called in the same step as the change, for a Flow that is about to take an event or, without one, to close
   *
   * It throws to refuse that.
   */
  assertAllowed?: (snapshot: FlowSnapshot, event?: UntypedEvent) => void
}

export interface EngineOptions extends FlowEngineOptions {
  /** The messages that are being answered, which the gate judges a repeated request by */
  turns?: Turns
  /** Hears of every request, and of the children that are opened again for `records` */
  watcher?: EngineWatcher
  /** Asks the API again for the records that the Flows are about. Only a client does, which has someone looking */
  isRefreshing?: boolean
  /** Hears of a record that a handler may have changed which came to its end after the engine did */
  onLateChange?: (about: RecordReference) => void
}

/** One request to the engine, which may touch several Flows */
interface Operation extends ErrorInfo, Pick<Conditions, 'assertAllowed'> {
  watchers: readonly EngineWatcher[]
  /** The Flow of `instanceId` as this request saw it last. A closed one is found nowhere else */
  latest?: FlowRecord
  startedChildren: number
  /** The records that its hydrators and handlers were about, by their key */
  touched: Map<string, { about: RecordReference; mayHaveChanged: boolean }>
  /** Ends the request with an error, although its steps went through */
  fault?: FlowError
  /** What it set off in families other than its own. Waited for at the end, so that no two wait for each other */
  following: Promise<void>[]
}

interface Opening {
  flow: FlowDefinition
  instanceId: string
  hydrated: Hydrated
  displayMode?: DisplayMode
  parent?: FlowRecord
  /** The Flow whose place it was asked to take */
  replaces?: string
}

/** A handler at work: the Flow before the event, and what the user has changed in it since */
interface Work {
  before: FlowRecord
  step: Step
  plainEvents: UntypedEvent[]
}

interface Step {
  event: UntypedEvent
  /** The child Flow whose end this event tells of */
  childInstanceId?: string
  isFromWords?: boolean
}

const maximumStartedChildren = 10
const childDismissed: UntypedEvent = { type: 'done.dismissed' }

/** Opens Flows and runs their events in memory. Unlike the client it throws, and it takes a reading */
export function createFlowEngine(options: FlowEngineOptions): FlowEngine {
  const engine = createEngine(options)
  return {
    check: engine.check,
    open: (request) => engine.open(request),
    send: (request) => engine.send(request),
    dismiss: (instanceId, reason) => engine.dismiss(instanceId, reason),
    getSnapshots: engine.getSnapshots,
    getRecords: engine.getRecords,
    subscribe: engine.subscribe,
  }
}

export type Engine = ReturnType<typeof createEngine>

/**
 * The engine with what only the client needs of it
 *
 * Everything but the calls of the runner happens at once. A Flow with its children is a family, and whatever
 * can call the runner has its turn there. Only a plain change does not wait: an event without a handler,
 * after which the Flow is active and has the child it had.
 */
export function createEngine(options: EngineOptions) {
  const {
    registry,
    session = {},
    handlerTimeoutMs = 60_000,
    onError = logError,
    generateId = randomId,
    now = Date.now,
    turns = createTurns(),
  } = options
  const { minimumConfidence = defaultMinimumConfidence, whenUnmatched = 'ask' } = options
  const fault =
    prefixed('minimumConfidence', faultOfFraction(minimumConfidence)) ??
    prefixed('whenUnmatched', faultOfWhenUnmatched(whenUnmatched))
  if (fault) throw new RangeError(fault)
  assertDelay('handlerTimeoutMs', handlerTimeoutMs)

  const { flows, runner } = connect(registry, options.runner, session)
  const gate = createGate({
    registry: flows,
    turns,
    minimumConfidence,
    whenUnmatched,
    onDecision: options.onDecision,
  })
  const instances = createInstances({ getFlow: flows.getFlow, now })
  const families = createLock()
  const operations = new Set<Operation>()
  /** By instanceId */
  const working = new Map<string, Work>()
  const waiting = new Set<{ instanceId: string; type: string }>()
  /**
   * A parent and its child as they were at an end that the parent may have taken: its handler failed without a clear answer
   *
   * By the parent's record from then, so that this holds only until something else becomes of the parent.
   */
  const untaken = new WeakMap<FlowRecord, readonly [parent: FlowRecord, child: FlowRecord]>()
  let runningHydrators = 0
  /** Aborted when the engine ends */
  const ending = new AbortController()

  // Listeners

  const listeners = new Set<() => void>()
  let openBatches = 0
  let hasNews = false

  function tell(): void {
    hasNews = true
    if (openBatches > 0) return
    hasNews = false
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        // A failing listener must not fail the request
      }
    }
  }

  /** Tells the listeners once of all that `work` changes before it first waits, so they see no state in between */
  function batch<Result>(work: () => Result): Result {
    openBatches += 1
    try {
      return work()
    } finally {
      openBatches -= 1
      if (openBatches === 0 && hasNews) tell()
    }
  }

  function noteChange(operation: Operation, record: FlowRecord): void {
    for (const other of operations) {
      if (other.instanceId === record.instanceId) other.latest = record
    }
    for (const watcher of operation.watchers) watcher.onChange?.(instances.snapshotOf(record))
    tell()
  }

  function change(
    operation: Operation,
    record: FlowRecord,
    changes: Partial<FlowRecord>,
  ): FlowRecord {
    const changed = instances.change(record, changes)
    noteChange(operation, changed)
    return changed
  }

  /** What words ask for becomes the latest answer. An overlay has no place in the feed */
  function moveToEnd(operation: Operation, record: FlowRecord): void {
    const top = instances.lineage(record).findLast(({ displayMode }) => displayMode === 'inline')
    if (!top) return
    instances.moveToEnd(top)
    for (const watcher of operation.watchers) watcher.onMove?.(top.instanceId)
    tell()
  }

  // Errors

  /** A refusal is the caller's business. A fault, or anything with a cause, is the application's */
  function report(error: FlowError, { operation, intentId, instanceId }: ErrorInfo): void {
    const isFault =
      error.cause !== undefined || error.category === 'internal' || error.code === 'INVALID_PROPS'
    if (!isFault) return
    try {
      onError(error, {
        operation,
        ...(intentId !== undefined && { intentId }),
        ...(instanceId !== undefined && { instanceId }),
      })
    } catch {
      // A failing logger must not fail the request
    }
  }

  /** Reports what failed in a step that is not the one the caller waits for */
  function noteFailure(operation: Operation, thrown: unknown, record: FlowRecord): void {
    const error = FlowError.from(thrown)
    const { instanceId, intentId } = record
    report(error, { operation: operation.operation, intentId, instanceId })
    for (const watcher of operation.watchers) watcher.onFailure?.(error, instanceId)
  }

  /** Runs a request to its end, with what it sets off in other families */
  async function perform(
    info: ErrorInfo & Pick<Conditions, 'assertAllowed'>,
    watcher: EngineWatcher | undefined,
    work: (operation: Operation) => Promise<void>,
  ): Promise<Operation> {
    const operation: Operation = {
      ...info,
      watchers: [options.watcher, watcher].filter((each) => each !== undefined),
      startedChildren: 0,
      touched: new Map(),
      following: [],
    }
    operations.add(operation)
    try {
      await work(operation)
      for (const following of operation.following) {
        // The list can grow while it is waited for
        // oxlint-disable-next-line no-await-in-loop
        await following
      }
      if (operation.fault) throw operation.fault
      return operation
    } catch (thrown) {
      const error = FlowError.from(thrown)
      report(error, operation)
      throw error
    } finally {
      operations.delete(operation)
      askForTouched(operation)
    }
  }

  // Records of the API

  const canRead = options.isRefreshing === true && runner.read !== undefined
  const refresher = createRefresher({
    holdings: (about) =>
      new Map(listAbout(about).map(({ instanceId, props }) => [instanceId, props[about.record]])),
    read: readRecord,
    fail(about, thrown) {
      const [first] = listAbout(about)
      report(FlowError.from(thrown), { ...first, operation: 'read' })
    },
    give: giveRecord,
  })

  function listAbout(about: RecordReference): FlowRecord[] {
    return listPresent().filter((record) => isSameRecord(instances.snapshotOf(record).about, about))
  }

  async function askFor(about: RecordReference): Promise<void> {
    if (canRead) await refresher.ask(about)
  }

  /** Notes that a hydrator or a handler has ended which was about the record of this Flow */
  function touch({ touched }: Operation, record: FlowRecord, mayHaveChanged: boolean): void {
    const { about } = instances.snapshotOf(record)
    if (!about) return
    const key = recordKey(about)
    const hasChanged = mayHaveChanged || touched.get(key)?.mayHaveChanged === true
    touched.set(key, { about, mayHaveChanged: hasChanged })
  }

  /** What was only read is asked for when the Flows about it do not all hold the same */
  function askForTouched({ touched }: Operation): void {
    for (const { about, mayHaveChanged } of touched.values()) {
      if (ending.signal.aborted) {
        if (mayHaveChanged) options.onLateChange?.(about)
        continue
      }
      const [first, ...others] = listAbout(about).map(({ props }) => props[about.record])
      if (mayHaveChanged || others.some((other) => !isSameWhenKept(other, first))) {
        void askFor(about)
      }
    }
  }

  /** The user may have lost the permission for a Flow that was kept, and not for another one about the record */
  async function readRecord(about: RecordReference, signal: AbortSignal): Promise<unknown> {
    const flowsAbout = listAbout(about)
    const allowed = flowsAbout.find(
      ({ intentId }) => flows.checkPermissions(intentId, session).allowed,
    )
    const { intentId } = allowed ?? flowsAbout[0] ?? {}
    if (intentId === undefined) return undefined
    return withTimeLimit(
      { milliseconds: handlerTimeoutMs, name: `The reader of "${about.record}"`, signal },
      (limited) => runner.read?.({ intentId, id: about.id }, limited),
    )
  }

  /** Nobody asked for this, so what goes wrong is told to the application alone, and the Flow stays as it is */
  async function giveRecord(instanceId: string, given: GivenRecord): Promise<boolean> {
    const record = instances.find(instanceId)
    if (!record) return true
    const { about, value, held, isLatest } = given
    const { intentId } = record
    let hasLaterAnswer = false
    const receive = async (operation: Operation) => {
      const current = instances.find(instanceId)
      if (!current || !isLatest()) return
      if (!isSameRecord(instances.snapshotOf(current).about, about)) return
      const before = current.props[about.record]
      const props = withRecord(current, about, value)
      hasLaterAnswer = before !== held && !isSameWhenKept(before, props[about.record])
      if (hasLaterAnswer) return
      const changes = changesOfReading(current, props)
      if (!changes) return
      const changed = change(operation, current, changes)
      const [first, second] = [current, changed].map((each) => instances.stateOf(each).value)
      if (!isSameJson(first, second)) options.watcher?.onOvertaken?.(instanceId)
      await settle(operation, current, changed)
    }
    try {
      await perform({ operation: 'read', intentId, instanceId }, undefined, (operation) =>
        families.run(familyOf(record), () => batch(() => receive(operation))),
      )
    } catch {
      // It has been reported
    }
    return !hasLaterAnswer
  }

  function withRecord(
    current: FlowRecord,
    { record }: RecordReference,
    value: unknown,
  ): Record<string, unknown> {
    const flow = instances.flowOf(current)
    const patched = applyPatch(flow.schema, current.props, { [record]: value })
    if (patched.ok) return patched.props as Record<string, unknown>
    throw new FlowError('INVALID_PROPS', 'Something went wrong. Please try again.', {
      details: { issues: patched.issues },
      cause: new Error(`Flow "${flow.intentId}": the "${record}" that was read is not valid`),
    })
  }

  /** What new props make of a Flow, with the event that its `about` has for them. Undefined when nothing changes */
  function changesOfReading(
    current: FlowRecord,
    props: Record<string, unknown>,
  ): Partial<FlowRecord> | undefined {
    const flow = instances.flowOf(current)
    const before = instances.stateOf(current)
    let state = before
    if (flow.about?.event && current.status === 'active') {
      const event: unknown = flow.about.event({ props, context: before.context })
      const result = parseHandlerResult(flow, { event })
      if (!result.ok) throw internalFault(flow, `about.event ${result.reason}`)
      // A state that does not take it stays as it is
      if (result.event) state = applyEvent(flow, before, result.event).state
    }
    const standing = standingOf(state)
    if (isSameWhenKept(props, current.props) && isSameWhenKept(standing.machine, current.machine)) {
      return undefined
    }
    return {
      ...standing,
      props,
      // While the state stays, so does the child: a question is not asked anew behind the user's back
      ...(!isSameJson(state.value, before.value) && {
        childInstanceId: nextChildId(flow, current, { state, props }, false),
      }),
    }
  }

  // Checking

  function findFlow(intentId: string): FlowDefinition {
    const flow = flows.getFlow(intentId)
    if (flow) return flow
    throw flowNotFound(intentId)
  }

  function get(instanceId: string): FlowRecord {
    const record = instances.find(instanceId)
    if (record) return record
    throw notFound(instanceId)
  }

  function admitOpening({ intentId, entities, replaces, reading }: OpenRequest, isCheck?: boolean) {
    const flow = findFlow(intentId)
    assertPermitted(flows, flow, session)
    const parsed = parseEntities(flow, entities ?? {})
    const unmatched = gate.judge({ flow, target: parsed, reading, isCheck })
    // The answer that a person presses may be old, and it still opens what it says
    if (reading && replaces !== undefined) assertReplaceable(get(replaces))
    return { flow, entities: parsed, unmatched }
  }

  function assertReplaceable(record: FlowRecord): void {
    if (awaitsParent(record)) throw notFound(record.instanceId)
    if (record.status === 'done') return
    const { title } = instances.flowOf(record).meta
    const { instanceId } = record
    if (record.parentInstanceId !== undefined) throw belongsToAnother({ title, instanceId })
    if (families.isBusy(instanceId)) {
      throw new FlowError(
        'INVALID_TRANSITION',
        `Nothing was opened, because "${title}" is being worked on right now. Tell the user, and wait for how it ends.`,
        { instanceId },
      )
    }
  }

  function admitEvent(
    { instanceId, event: given, reading, expectedRevision }: SendRequest,
    isCheck?: boolean,
  ) {
    const record = get(instanceId)
    const flow = instances.flowOf(record)
    assertPermitted(flows, flow, session)
    const event = parseEvent(flow, given)
    // Nobody is to be asked about something that is not possible anyway
    assertTakes(record, event, expectedRevision)
    const target = { instanceId, event }
    gate.judge({ flow, event: event.type, target, reading, isCheck })
    return { record, event }
  }

  /** Throws unless a Flow takes an event now, and is as the caller saw it */
  function assertTakes(
    record: FlowRecord,
    event: UntypedEvent,
    expectedRevision = record.revision,
  ): void {
    if (record.revision !== expectedRevision) throw outdated()
    const flow = instances.flowOf(record)
    const state = instances.stateOf(record)
    if (canAccept(flow, state, event)) return
    throw new FlowError('INVALID_TRANSITION', 'This is not possible right now.', {
      details: { state: state.value, allowed: acceptedEvents(flow, state) },
    })
  }

  // Opening

  async function hydrate(
    flow: FlowDefinition,
    request: HydrateRequest,
    given?: AbortSignal,
  ): Promise<Hydrated> {
    const signal = given ? AbortSignal.any([given, ending.signal]) : ending.signal
    if (signal.aborted) throw cancelled()
    let hydrated: Hydrated
    runningHydrators += 1
    try {
      hydrated = await runHydrator(runner, request, {
        registry: flows,
        session,
        milliseconds: handlerTimeoutMs,
        signal,
      })
    } catch (thrown) {
      throw signal.aborted ? cancelled() : thrown
    } finally {
      runningHydrators -= 1
    }
    if (signal.aborted) throw cancelled()
    return { ...hydrated, props: parseProps(flow, hydrated.props) }
  }

  /** Starts a Flow at the end of the feed, and then closes those whose place it takes */
  function create(operation: Operation, opening: Opening): FlowRecord {
    // While it waited for the Flow whose place it takes, for example
    if (ending.signal.aborted) throw cancelled()
    const { flow, instanceId, hydrated, parent } = opening
    const { props, instanceKey } = hydrated
    const state = startMachine(flow, props)
    const child = childOf(flow, state, props)
    const updatedAt = new Date(now()).toISOString()
    const record: FlowRecord = {
      instanceId,
      intentId: flow.intentId,
      ...(flow.version !== undefined && { flowVersion: flow.version }),
      revision: 1,
      ...standingOf(state),
      props,
      displayMode: opening.displayMode ?? flow.meta.displayMode,
      dismissable: flow.meta.dismissable,
      ...(parent && { parentInstanceId: parent.instanceId }),
      ...(child && { childInstanceId: generateId() }),
      ...(instanceKey !== undefined && { instanceKey }),
      answered: {},
      openedAt: hydrated.openedAt ?? updatedAt,
      updatedAt,
    }
    const replaced = findReplaced(opening)
    for (const other of replaced) {
      if (other.status === 'active') operation.assertAllowed?.(instances.snapshotOf(other))
    }
    instances.add(record)
    noteChange(operation, record)
    touch(operation, record, false)
    const family = familyOf(record)
    for (const other of replaced) giveWay(operation, other, family)
    return record
  }

  /**
   * The Flows whose place a new one takes: the one it was asked to replace, the screen, modal or sheet
   * that is there, or the inline one that shows the same thing. Never one that it belongs to
   */
  function findReplaced({
    flow,
    hydrated: { instanceKey },
    displayMode = flow.meta.displayMode,
    parent,
    replaces,
  }: Opening): FlowRecord[] {
    const above = parent ? instances.lineage(parent).map(({ instanceId }) => instanceId) : []
    return instances.list().filter((other) => {
      if (above.includes(other.instanceId)) return false
      // It closes by itself, and the handler that it stays for may be what opens the new one
      if (awaitsParent(other)) return false
      // A receipt stays
      if (other.instanceId === replaces && other.status === 'active') return true
      if (displayMode !== 'inline') return other.displayMode === displayMode
      return (
        !parent &&
        instanceKey !== undefined &&
        other.displayMode === 'inline' &&
        other.parentInstanceId === undefined &&
        other.intentId === flow.intentId &&
        other.instanceKey === instanceKey
      )
    })
  }

  /** Closes a Flow for the one of `family` that has its place, and tells its parent when that has its turn */
  function giveWay(operation: Operation, record: FlowRecord, family: string): void {
    const own = familyOf(record)
    const closeNow = () => {
      const current = instances.find(record.instanceId)
      if (current) close(operation, current, 'replaced')
    }
    // Its own handler finishes first, unless it is of the family that has its turn now
    if (own === family || !families.isBusy(own)) closeNow()
    operation.following.push(
      families.run(own, () =>
        batch(async () => {
          closeNow()
          await tellParent(operation, record, childDismissed)
        }),
      ),
    )
  }

  // Children

  /** The child a Flow waits for after a change: the same one, a new one, or none */
  function nextChildId(
    flow: FlowDefinition,
    before: FlowRecord,
    after: Standing,
    hasChildEnded: boolean,
  ): string | undefined {
    const wanted = childOf(flow, after.state, after.props)
    if (!wanted) return undefined
    const isSame =
      !hasChildEnded &&
      before.childInstanceId !== undefined &&
      isSameJson(childOf(flow, instances.stateOf(before), before.props), wanted)
    return isSame ? before.childInstanceId : generateId()
  }

  /** Whether a child has ended, and stays only until the handler of its parent has taken that in */
  const awaitsParent = ({ instanceId, parentInstanceId }: FlowRecord): boolean =>
    parentInstanceId !== undefined &&
    working.get(parentInstanceId)?.step.childInstanceId === instanceId

  /** The Flows without such children, which hear nothing any more and can do nothing */
  const listPresent = () => instances.list().filter((record) => !awaitsParent(record))

  /** Follows up on a change: closes the child it left, starts the child it entered, tells the parent it ended */
  async function settle(
    operation: Operation,
    before: FlowRecord | undefined,
    after: FlowRecord,
  ): Promise<void> {
    if (before?.childInstanceId !== after.childInstanceId) {
      const left = instances.find(before?.childInstanceId)
      if (left) close(operation, left, left.status === 'done' ? 'completed' : 'cancelled')
      if (after.childInstanceId !== undefined) await startChild(operation, after)
    }
    if (after.status !== 'done') return
    if (instances.find(after.parentInstanceId)?.status !== 'active') return
    await tellParent(operation, after, endOf(instances.stateOf(after)))
  }

  async function startChild(operation: Operation, parent: FlowRecord): Promise<void> {
    const flow = instances.flowOf(parent)
    const wanted = childOf(flow, instances.stateOf(parent), parent.props)
    const instanceId = parent.childInstanceId
    if (!wanted || instanceId === undefined) return

    operation.startedChildren += 1
    if (operation.startedChildren > maximumStartedChildren) {
      const root = instances.lineage(parent).at(-1) ?? parent
      close(operation, root, 'error')
      operation.fault = internalFault(
        flow,
        `one event started more than ${maximumStartedChildren} child Flows`,
        root.instanceId,
      )
      return
    }

    const prepared = await outcomeOf(async () => {
      const childFlow = flows.getFlow(wanted.intentId)
      if (!childFlow) throw internalFault(flow, `child "${wanted.intentId}" is not registered`)
      assertPermitted(flows, childFlow, session)
      const hydrated = await hydrate(childFlow, {
        intentId: childFlow.intentId,
        entities: parseEntities(childFlow, wanted.entities ?? {}),
        unmatched: [],
        parent: instances.snapshotOf(parent),
      })
      return { flow: childFlow, hydrated }
    })
    await batch(async () => {
      let child: FlowRecord
      try {
        if ('thrown' in prepared) throw prepared.thrown
        const { displayMode } = wanted
        child = create(operation, { ...prepared.value, instanceId, displayMode, parent })
        untaken.delete(parent)
      } catch (thrown) {
        noteFailure(operation, thrown, parent)
        const lost = { instanceId, parentInstanceId: parent.instanceId }
        await tellParent(operation, lost, childDismissed)
        return
      }
      await settle(operation, undefined, child)
    })
  }

  /**
   * Sends a parent the end of the child it waits for, through the same path as a client event
   *
   * A child that has ended closes with the step that this makes of its parent, after the handler for it. Before
   * that, the parent would be in sight as if nothing had come of the child.
   */
  async function tellParent(
    operation: Operation,
    { instanceId, parentInstanceId }: Pick<FlowRecord, 'instanceId' | 'parentInstanceId'>,
    event: UntypedEvent,
  ): Promise<void> {
    const parent = instances.find(parentInstanceId)
    try {
      if (parent?.status !== 'active' || parent.childInstanceId !== instanceId) return
      const flow = instances.flowOf(parent)
      if (!canAccept(flow, instances.stateOf(parent), event)) {
        const reason = `the state that waits for a child does not handle "${event.type}"`
        throw internalFault(flow, reason)
      }
      await advance(operation, parent, { event, childInstanceId: instanceId })
    } catch (thrown) {
      if (parent) noteFailure(operation, thrown, parent)
    } finally {
      // The parent made no step of it
      const left = instances.find(instanceId)
      if (left) close(operation, left, 'completed')
    }
  }

  /** Ends a Flow and those it started. No machine or handler is asked */
  function close(operation: Operation, record: FlowRecord, dismissReason: DismissReason): void {
    const { instanceId } = record
    for (const child of instances.list()) {
      if (child.parentInstanceId === instanceId) close(operation, child, dismissReason)
    }
    change(operation, record, { status: 'dismissed', dismissReason })
  }

  // Events

  /** Where an event takes a Flow when nothing has to wait for it; undefined for one that has its turn to wait for */
  function plainStep(
    flow: FlowDefinition,
    { state, props }: Standing,
    event: UntypedEvent,
  ): MachineState | undefined {
    if (runner.handles(flow.intentId, event.type) || !canAccept(flow, state, event)) {
      return undefined
    }
    const next = applyEvent(flow, state, event).state
    const isPlain =
      next.status === 'active' &&
      isSameJson(childOf(flow, state, props), childOf(flow, next, props))
    return isPlain ? next : undefined
  }

  /** Takes a Flow one event further, and then on to what its handler answers */
  function advance(operation: Operation, record: FlowRecord, step: Step): Promise<void> {
    const flow = instances.flowOf(record)
    const { event, isFromWords } = step
    const { state } = applyEvent(flow, instances.stateOf(record), event)
    const hasHandler = runner.handles(flow.intentId, event.type)
    const taken = change(operation, record, {
      ...standingOf(state),
      // With a handler, the state to settle on is the one after it
      ...(!hasHandler && {
        childInstanceId: nextChildId(
          flow,
          record,
          { state, props: record.props },
          step.childInstanceId !== undefined,
        ),
      }),
    })
    if (isFromWords) moveToEnd(operation, taken)
    // The child that was to open anew could not, which nobody asked for
    if (event.type === childDismissed.type) keepUntaken(record, taken)
    if (!hasHandler) return settle(operation, record, taken)
    const work: Work = { before: record, step, plainEvents: [] }
    working.set(record.instanceId, work)
    return handle(operation, taken, work)
  }

  async function handle(operation: Operation, taken: FlowRecord, work: Work): Promise<void> {
    const { before, step } = work
    const { instanceId, intentId, parentInstanceId, props } = taken
    const { value, context } = instances.stateOf(taken)
    const request = {
      instance: {
        instanceId,
        intentId,
        ...(parentInstanceId !== undefined && { parentInstanceId }),
      },
      event: step.event,
      props: structuredClone(props),
      context,
      state: value,
      idempotencyKey: keyOf(taken, step),
    }
    const answered = await outcomeOf(() =>
      runHandler(runner, request, {
        milliseconds: handlerTimeoutMs,
        onLate: (error) => report(error, { operation: operation.operation, intentId, instanceId }),
      }),
    )
    const mayHaveChanged = !runner.isReadOnly(intentId)
    // Also for a Flow that is gone by now
    touch(operation, before, mayHaveChanged)
    await batch(async () => {
      // Nobody waits for it any more, and the application still has to learn what broke
      if (ending.signal.aborted && 'thrown' in answered) throw answered.thrown
      const current = get(instanceId)
      let after: FlowRecord
      try {
        if ('thrown' in answered) throw answered.thrown
        after = change(operation, current, changesOf(current, before, step, answered.value))
        working.delete(instanceId)
        // An order that was placed is about a record only now
        touch(operation, after, mayHaveChanged)
      } catch (thrown) {
        const isClear = 'thrown' in answered && isClearRefusal(answered.thrown)
        await undo(operation, current, work, toHandlerError(thrown), isClear)
        return
      }
      await settle(operation, before, after)
    })
  }

  /** What the answer of a handler makes of a Flow */
  function changesOf(
    current: FlowRecord,
    before: FlowRecord,
    { event: { type }, childInstanceId }: Step,
    returned: unknown,
  ): Partial<FlowRecord> {
    const flow = instances.flowOf(current)
    const result = parseHandlerResult(flow, returned)
    if (!result.ok) throw internalFault(flow, `the handler of ${type} ${result.reason}`)
    let { props } = current
    if (result.props) {
      const patched = applyPatch(flow.schema, props, result.props)
      if (!patched.ok) {
        throw new FlowError('INVALID_PROPS', 'Something went wrong. Please try again.', {
          details: { issues: patched.issues },
          cause: new Error(
            `Flow "${flow.intentId}": the props from the handler of ${type} are not valid`,
          ),
        })
      }
      props = patched.props as Record<string, unknown>
    }

    let state = instances.stateOf(current)
    if (result.event) {
      const raised = result.event
      if (!canAccept(flow, state, raised)) {
        throw internalFault(
          flow,
          `the handler of ${type} raised ${raised.type}, which the state ${JSON.stringify(state.value)} does not accept`,
        )
      }
      state = applyEvent(flow, state, raised).state
    }
    return {
      ...standingOf(state),
      props,
      childInstanceId: nextChildId(flow, before, { state, props }, childInstanceId !== undefined),
      answered: { ...current.answered, [type]: (current.answered[type] ?? 0) + 1 },
    }
  }

  /** Puts a Flow back to where it was before the event whose handler failed */
  async function undo(
    operation: Operation,
    current: FlowRecord,
    work: Work,
    error: FlowError,
    isClear: boolean,
  ): Promise<void> {
    const { before, step } = work
    const hasChildEnded = step.childInstanceId !== undefined
    const state = stateBefore(work)
    working.delete(current.instanceId)
    const standing = { state, props: before.props }
    const after = change(operation, current, {
      ...standingOf(state),
      childInstanceId: hasChildEnded
        ? nextChildId(instances.flowOf(current), before, standing, true)
        : before.childInstanceId,
    })
    keepUntaken(current, after)
    const ended = instances.find(step.childInstanceId)
    if (ended && !isClear && after.childInstanceId !== undefined) {
      const { instanceId: childInstanceId } = ended
      untaken.set(after, [{ ...after, childInstanceId, unfinished: step.event.type }, ended])
    }
    if (!isClear) {
      for (const watcher of operation.watchers) {
        watcher.onUnanswered?.(current.instanceId, step.event.type)
      }
    }
    if (!hasChildEnded) {
      families.fail(familyOf(after))
      throw error
    }
    // The event that failed is not the one the caller sent
    noteFailure(operation, error, after)
    // The child is gone, but the state that waits for it is back, or the parent has moved on
    await settle(operation, before, after)
  }

  /** Carries over an end that a parent could not take to what became of the parent by itself */
  function keepUntaken(before: FlowRecord, after: FlowRecord): void {
    const kept = untaken.get(before)
    if (kept) untaken.set(after, kept)
  }

  /**
   * The state of a Flow without the event that is being handled, but with what the user has changed since
   *
   * Only the end of a child that was dismissed stands: going back would open the child again each time
   * it is closed.
   */
  function stateBefore({ before, step: { event }, plainEvents }: Work): MachineState {
    const flow = instances.flowOf(before)
    const { props } = before
    const restored = instances.stateOf(before)
    const start =
      event.type === childDismissed.type ? applyEvent(flow, restored, event).state : restored
    return plainEvents.reduce(
      (state, plainEvent) => plainStep(flow, { state, props }, plainEvent) ?? state,
      start,
    )
  }

  function familyOf(record: FlowRecord): string {
    return (instances.lineage(record).at(-1) ?? record).instanceId
  }

  // Starting with records

  function load(records: readonly FlowRecord[]): Promise<unknown> {
    for (const { unfinished: _, ...record } of structuredClone(records)) {
      if (record.status === 'dismissed') continue
      const { intentId, instanceId } = record
      try {
        instances.add(record)
      } catch (thrown) {
        // One that its Flow no longer knows must not keep the others away
        const cause = new Error(`Flow "${intentId}": the record cannot be read`, { cause: thrown })
        const { code, message } = FlowError.from(thrown)
        report(new FlowError(code, message, { cause }), { operation: 'load', intentId, instanceId })
      }
    }
    const active = instances.list().filter(({ status }) => status === 'active')
    const childless = active.filter(
      (record) =>
        !instances.find(record.childInstanceId) &&
        childOf(instances.flowOf(record), instances.stateOf(record), record.props),
    )
    return Promise.all([
      // Written down while the parent took the end. Its handler hears of it again, with the same idempotency key
      ...instances.list().flatMap((child) => {
        const parent = active.find(({ instanceId }) => instanceId === child.parentInstanceId)
        if (child.status !== 'done' || !parent) return []
        const end = endOf(instances.stateOf(child))
        return [resume(parent, (operation) => tellParent(operation, child, end))]
      }),
      ...childless.map((parent) =>
        resume(parent, (operation) =>
          startChild(operation, change(operation, parent, { childInstanceId: generateId() })),
        ),
      ),
    ])
  }

  /** Brings a Flow that was loaded to where it can go on */
  async function resume(
    parent: FlowRecord,
    work: (operation: Operation) => Promise<void>,
  ): Promise<void> {
    const { intentId, instanceId } = parent
    const resuming = perform({ operation: 'load', intentId, instanceId }, undefined, (operation) =>
      families.run(familyOf(parent), () => batch(() => work(operation))),
    )
    // What fails has been reported, and there is no caller to tell
    await resuming.catch(() => {})
  }

  const loaded = load(options.records ?? [])

  /** The live Flow. One whose handler is at work is as it would be if that failed */
  function toRecord(record: FlowRecord): FlowRecord {
    const work = working.get(record.instanceId)
    if (!work) return record
    return { ...record, ...standingOf(stateBefore(work)), unfinished: work.step.event.type }
  }

  return {
    /** Resolves when the children that `records` waited for are open again, or their end is taken */
    loaded,

    /** Adds Flows to the end of the feed. Resolves when each has the child that it waited for, or its end */
    load,

    /** Tells `onError` of a failure, unless it is a refusal */
    report,

    /** Whether a hydrator or a handler is at work, or something waits for one */
    isBusy: (): boolean => runningHydrators > 0 || working.size > 0 || waiting.size > 0,

    check: (request: OpenRequest | SendRequest): void => {
      if ('intentId' in request) admitOpening(request, true)
      else admitEvent(request, true)
    },

    async open(
      request: OpenRequest,
      watcher?: EngineWatcher,
      { signal, assertAllowed }: Conditions = {},
    ): Promise<FlowSnapshot> {
      const { intentId, displayMode, replaces } = request
      const { latest } = await perform(
        { operation: 'invoke', intentId, assertAllowed },
        watcher,
        async (operation) => {
          const { flow, entities, unmatched } = admitOpening(request)
          const hydrated = await hydrate(flow, { intentId, entities, unmatched }, signal)
          const instanceId = generateId()
          const opening: Opening = { flow, instanceId, hydrated, displayMode, replaces }
          const findBusy = () => findReplaced(opening).map(familyOf).find(families.isBusy)
          for (let busy = findBusy(); busy !== undefined; busy = findBusy()) {
            // oxlint-disable-next-line no-await-in-loop -- one may start while another is waited for
            await families.whenFree(busy)
          }
          if (signal?.aborted) throw cancelled()
          operation.instanceId = instanceId
          await batch(() =>
            families.run(instanceId, async () =>
              settle(operation, undefined, create(operation, opening)),
            ),
          )
        },
      )
      return instances.snapshotOf(latest!)
    },

    async send(
      request: SendRequest,
      watcher?: EngineWatcher,
      { signal, assertAllowed }: Conditions = {},
    ): Promise<FlowSnapshot> {
      const { instanceId, expectedRevision, isFromWords } = request
      const intentId = instances.find(instanceId)?.intentId
      const { latest } = await perform(
        { operation: 'send', intentId, instanceId, assertAllowed },
        watcher,
        async (operation) => {
          const { record, event } = admitEvent(request)
          const flow = instances.flowOf(record)
          const next = plainStep(
            flow,
            { state: instances.stateOf(record), props: record.props },
            event,
          )
          if (next) {
            batch(() => {
              const changed = change(operation, record, standingOf(next))
              working.get(instanceId)?.plainEvents.push(event)
              if (isFromWords) moveToEnd(operation, changed)
            })
            return
          }
          const place = { instanceId, type: event.type }
          await batch(() => {
            waiting.add(place)
            tell()
            return families.run(familyOf(record), (isBehindFailure) =>
              batch(async () => {
                waiting.delete(place)
                tell()
                if (signal?.aborted) throw cancelled()
                if (isBehindFailure) throw outdated()
                const current = get(instanceId)
                assertTakes(current, event, expectedRevision)
                assertAllowed?.(instances.snapshotOf(current), event)
                await advance(operation, current, { event, isFromWords })
              }),
            )
          })
        },
      )
      return instances.snapshotOf(latest!)
    },

    /**
     * Allowed without the Flow's permission, so that nobody is stuck with it
     *
     * With an `expectedRevision`, refused when the Flow has another one at its turn.
     */
    async dismiss(
      instanceId: string,
      reason: DismissReason,
      watcher?: EngineWatcher,
      {
        expectedRevision,
        signal,
        assertAllowed,
      }: Conditions & Pick<SendRequest, 'expectedRevision'> = {},
    ): Promise<void> {
      const intentId = instances.find(instanceId)?.intentId
      const info: ErrorInfo = { operation: 'dismiss', intentId, instanceId }
      await perform({ ...info, assertAllowed }, watcher, async (operation) => {
        const family = familyOf(get(instanceId))
        await families.run(family, () =>
          batch(async () => {
            const record = instances.find(instanceId)
            // It closed by itself before this had its turn
            if (!record) return
            if (signal?.aborted) throw cancelled()
            if (expectedRevision !== undefined && record.revision !== expectedRevision) {
              throw outdated()
            }
            const isDone = record.status === 'done'
            if (!isDone && !record.dismissable) {
              throw new FlowError('INVALID_EVENT', 'This cannot be closed before it is finished.')
            }
            assertAllowed?.(instances.snapshotOf(record))
            close(operation, record, isDone ? 'completed' : reason)
            const event = isDone ? endOf(instances.stateOf(record)) : childDismissed
            await tellParent(operation, record, event)
          }),
        )
      })
    },

    getSnapshots: (): FlowSnapshot[] => instances.list().map(instances.snapshotOf),

    /** Without the children that have ended and stay for their parent: an agent and a matcher can do nothing in one */
    getPresent: (): FlowSnapshot[] => listPresent().map(instances.snapshotOf),

    getRecords: (): FlowRecord[] => toPlain(instances.list().map(toRecord)),

    /**
     * The Flows for a later start, in which each parent takes the end of its child that it could not take here
     *
     * A page that is left ends its requests first, so the handler for that end fails while the page can still save.
     */
    getKept: (): FlowRecord[] =>
      toPlain(instances.list().flatMap((record) => untaken.get(record) ?? [toRecord(record)])),

    /** By instanceId, the types of the events whose handler is at work or that wait for their turn */
    getPending: (): Record<string, string[]> => {
      const pending: Record<string, string[]> = {}
      for (const [instanceId, { step }] of working) pending[instanceId] = [step.event.type]
      for (const { instanceId, type } of waiting) (pending[instanceId] ??= []).push(type)
      return pending
    },

    /** Resolves when the Flows about a record have it as the API has it now, or it could not be read */
    refresh: askFor,

    /** Asks once for each record that a Flow is about */
    refreshAll(): void {
      const abouts = listPresent().map((record) => instances.snapshotOf(record).about)
      const byKey = new Map(abouts.flatMap((about) => (about ? [[recordKey(about), about]] : [])))
      for (const about of byKey.values()) void askFor(about)
    },

    /**
     * Takes every Flow out, without a word to its machine or its parent, and opens and reads nothing any more
     *
     * A handler that is at work goes on to its end, because the API may have done half of what it asked for.
     */
    end(): void {
      instances.clear()
      working.clear()
      waiting.clear()
      ending.abort()
      refresher.end()
    },

    /** Changes nothing, and is undefined for a Flow that is closed, or that `getPresent` leaves out */
    get: (instanceId: string): FlowSnapshot | undefined => {
      const record = instances.find(instanceId)
      return record && !awaitsParent(record) ? instances.snapshotOf(record) : undefined
    },

    subscribe: (listener: () => void): (() => void) => {
      // The same function may listen twice, and each of them ends by itself
      const entry = () => listener()
      listeners.add(entry)
      return () => void listeners.delete(entry)
    },
  }
}

/** A state of the machine, with the props that decide what it shows */
interface Standing {
  state: MachineState
  props: Record<string, unknown>
}

/** What the engine asks about the Flows, which definitions alone can answer too */
type Flows = Pick<FlowRegistry, 'getFlow' | 'getRegistration' | 'checkPermissions'>

function connect(
  registry: EngineOptions['registry'],
  runner: FlowRunner | undefined,
  session: Session,
): { flows: Flows; runner: FlowRunner } {
  if (!isList(registry)) {
    return { flows: registry, runner: runner ?? createRunner({ registry, session }) }
  }
  if (!runner) {
    throw new Error('The definitions of the Flows alone need a runner, or give a registry')
  }
  const definitions = new Map(registry.map((flow) => [flow.intentId, flow]))
  return {
    flows: {
      getFlow: (intentId) => definitions.get(intentId),
      getRegistration: () => undefined,
      checkPermissions: (intentId, user) =>
        checkPermissions(definitions.get(intentId)?.permissions, user),
    },
    runner,
  }
}

/** Whether only the definitions of the Flows were given */
export const isList = (
  registry: EngineOptions['registry'],
): registry is readonly FlowDefinition[] => Array.isArray(registry)

const prefixed = (name: string, fault: string | undefined) => fault && `${name} ${fault}`

function logError(error: FlowError, info: ErrorInfo): void {
  console.error(`IntentFlow ${info.operation} failed`, info, error)
}

/** Without the fields that are undefined, as JSON has them */
const toPlain = (records: readonly FlowRecord[]) =>
  JSON.parse(JSON.stringify(records)) as FlowRecord[]

async function outcomeOf<Value>(
  work: () => Promise<Value>,
): Promise<{ value: Value } | { thrown: unknown }> {
  try {
    return { value: await work() }
  } catch (thrown) {
    return { thrown }
  }
}

function childOf(
  flow: FlowDefinition,
  state: MachineState,
  props: Record<string, unknown>,
): ChildFlow | undefined {
  return stateMeta(flow, state, props).child
}

const standingOf = (state: MachineState): Pick<FlowRecord, 'machine' | 'status'> => ({
  machine: state.persisted,
  status: state.status,
})

/**
 * The same for each try until the event has had an answer, so that an API can tell a repeated request
 *
 * A dismissed child is not opened again when the handler of that fails, so the next dismissal is no repeat.
 * That key names the child too.
 */
function keyOf({ instanceId, answered }: FlowRecord, { event, childInstanceId }: Step): string {
  const answers = answered[event.type] ?? 0
  const child = event.type === childDismissed.type ? `-${childInstanceId}` : ''
  return `${instanceId}:${event.type}:${answers}${child}`
}

/** What a finished child sends its parent: `done.` and the name of its final state */
function endOf({ value, output }: MachineState): UntypedEvent {
  const finalState = typeof value === 'string' ? value : (Object.keys(value)[0] ?? '')
  return { type: `done.${finalState}`, ...(output !== undefined && { output }) }
}

/** Why a child Flow cannot be replaced: only its parent decides what comes in its place */
export const belongsToAnother = ({
  title,
  instanceId,
}: Pick<FlowSnapshot, 'title' | 'instanceId'>): FlowError =>
  new FlowError(
    'INVALID_TRANSITION',
    `Nothing was opened, because "${title}" belongs to another Flow and cannot be replaced by itself. Change it with send_event.`,
    { instanceId },
  )

const notFound = (instanceId: string): FlowError =>
  new FlowError('INSTANCE_NOT_FOUND', 'This is no longer available.', { instanceId })

const cancelled = (): FlowError =>
  new FlowError('SERVICE_UNAVAILABLE', 'The turn is over, so nothing was done.')

/** A request that waited, for a Flow that is not as it was when the request was judged */
export function outdated(): FlowError {
  return new FlowError(
    'STATE_CONFLICT',
    'This changed in the meantime. Please check it and try again.',
  )
}

function internalFault(flow: FlowDefinition, reason: string, instanceId?: string): FlowError {
  return new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
    instanceId,
    cause: new Error(`Flow "${flow.intentId}": ${reason}`),
  })
}
