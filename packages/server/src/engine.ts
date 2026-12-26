import {
  acceptedEvents,
  applyEvent,
  applyPatch,
  canAccept,
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  parseHandlerResult,
  startMachine,
  stateMeta,
  toIssues,
  type ChildFlow,
  type DismissReason,
  type DismissRequestReason,
  type DisplayMode,
  type FlowDefinition,
  type FlowErrorPayload,
  type FlowSnapshot,
  type MachineState,
  type SeenInstance,
  type Session,
  type UntypedEvent,
} from '@intentflow/core'
import * as core from 'zod/v4/core'
import { HydrationError, type RegisteredHandler } from './definitions.ts'
import { createInstances, type Caller, type Change } from './instances.ts'
import { createLock } from './lock.ts'
import type { Emit } from './output.ts'
import { CHILD_ENDS, type FlowRegistry, type RegisteredFlow } from './registry.ts'
import type { InstanceRecord, InstanceStore, ProcessedEvent } from './store.ts'
import { withTimeLimit } from './time-limit.ts'

/** What was being done when an error was reported */
export interface ErrorInfo {
  operation: 'invoke' | 'send' | 'dismiss' | 'sync' | 'prompt'
  threadId: string
  intentId?: string
  instanceId?: string
  eventId?: string
}

export interface EngineOptions {
  registry: FlowRegistry
  store: InstanceStore
  instanceTtlMs: number
  handlerTimeoutMs: number
  debug: boolean
  onError: (error: FlowError, info: ErrorInfo) => void
  generateId: () => string
  now: () => number
}

interface Request {
  session: Session
  threadId: string
  /** Stops work that has not started; what has started is finished and saved */
  signal?: AbortSignal
}

interface ActionRequest extends Request {
  /**
   * Set it for what the user did in the Flow themselves, as the endpoints for clients do
   *
   * While an agent answers in the same thread, what it does through another connection is part of its
   * answer. What the user does is not.
   */
  byUser?: boolean
}

export interface InvokeInput extends ActionRequest {
  intentId: string
  entities?: Record<string, unknown>
  /** Defaults to the Flow's own */
  displayMode?: DisplayMode
  /** Starts it as a child of this instance, which must be active */
  parentInstanceId?: string
  /** A repeated one returns the instance it started before */
  eventId?: string
}

/** `expectedRevision` is checked when the event's turn comes, which is after a handler that is still at work */
export interface SendInput extends ActionRequest, SeenInstance {
  instanceId: string
  event: { type: string } & Record<string, unknown>
  /** Chosen by the client, once for each user action */
  eventId: string
}

export interface DismissInput extends ActionRequest, SeenInstance {
  instanceId: string
  eventId: string
  /** Defaults to `user_cancelled` */
  reason?: DismissRequestReason
}

export interface SyncInput extends Request {
  /** Only these instances and the child Flows below them. The others are not waited for */
  instanceIds?: readonly string[]
}

/** What a user had before them when they wrote */
export interface ShownFlows {
  /** By instanceId. A Flow that is not named counts as not seen */
  shownRevisions?: Readonly<Record<string, number>>
  /** The eventIds of what they had done before, and the server had not answered yet */
  pendingEventIds?: readonly string[]
}

/** What is on the user's screen in one thread */
export interface OpenFlows {
  active: FlowSnapshot[]
  waiting: FlowSnapshot[]
  finished: FlowSnapshot[]
  /** The instanceIds of those that are as the user had them before them when they wrote */
  asShown: ReadonlySet<string>
}

/** One call to the Flow server, which may touch several instances */
interface Operation extends ErrorInfo {
  session: Session
  signal?: AbortSignal
  emit: Emit
  startedChildren: number
  /** Steps for other Flow families, run after this one's lock is released so that two never wait for each other */
  followingSteps: (() => Promise<void>)[]
}

interface StartRequest {
  registration: RegisteredFlow
  instanceId: string
  entities: Record<string, unknown>
  displayMode?: DisplayMode
  parent?: InstanceRecord
  /** The parent's state already waits for this child */
  isAwaited?: boolean
  eventId?: string
}

/** Machine event with its handler, and whether it tells that the child Flow has ended */
interface Step {
  event: UntypedEvent
  handler?: RegisteredHandler
  isChildEnd: boolean
  /** Tells this event from another one of its type in the same instance: its eventId, or the child that ended */
  occurrence: string
  seen?: SeenInstance
}

/** A child that ended, or never started, without its parent being told */
interface LostChild {
  instanceId: string
  record?: InstanceRecord
}

const maximumProcessedEvents = 50
const maximumStartedChildren = 10

const dismissReasons: Record<DismissRequestReason, DismissReason> = {
  user_cancelled: 'cancelled',
  navigation: 'cancelled',
  timeout: 'expired',
}

/** The rules by which Flow instances start, change and end */
export type Engine = ReturnType<typeof createEngine>

export function createEngine(options: EngineOptions) {
  const { registry, debug, generateId, now, handlerTimeoutMs } = options
  // Another process may still be starting the child, or handling its end
  const childIsLostAfterMs = Math.min(2 * handlerTimeoutMs, options.instanceTtlMs)
  const instances = createInstances({ ...options, ttl: options.instanceTtlMs })
  const lock = createLock()

  // Errors

  function report(error: FlowError, info: ErrorInfo): void {
    const { operation, threadId, intentId, instanceId, eventId } = info
    try {
      options.onError(error, { operation, threadId, intentId, instanceId, eventId })
    } catch {
      // A failing logger must not fail the request
    }
  }

  function toPayload(operation: Operation, error: FlowError, instanceId?: string) {
    const payload = error.toPayload({ debug })
    payload.instanceId ??= instanceId ?? operation.instanceId
    payload.eventId ??= operation.eventId
    if (payload.instanceId === undefined) delete payload.instanceId
    if (payload.eventId === undefined) delete payload.eventId
    if (error instanceof HydrationError && error.suggest !== undefined) {
      const suggested = registry.getFlow(error.suggest)
      if (suggested && registry.checkPermissions(error.suggest, operation.session).allowed) {
        const { intentId, meta } = suggested
        payload.recovery ??= [{ type: 'invoke', label: meta.title, intentId }]
      }
    }
    return payload
  }

  function emitError(operation: Operation, thrown: unknown, instanceId?: string): void {
    if (operation.signal?.aborted && thrown === operation.signal.reason) return
    const error = FlowError.from(thrown)
    const payload = toPayload(operation, error, instanceId)
    // A refusal is the caller's business; a fault, or anything with a cause, is the application's
    if (
      error.cause !== undefined ||
      error.category === 'internal' ||
      error.code === 'INVALID_PROPS'
    ) {
      report(error, { ...operation, ...(payload.instanceId && { instanceId: payload.instanceId }) })
    }
    operation.emit({ type: 'error', error: payload })
  }

  /** Runs an operation to its end; a failure becomes an error output */
  async function run(
    input: OperationInput,
    name: ErrorInfo['operation'],
    emit: Emit,
    work: (operation: Operation) => Promise<void>,
  ): Promise<void> {
    const operation = toOperation(input, name, emit)
    try {
      await work(operation)
    } catch (error) {
      emitError(operation, error)
    }
    await follow(operation)
  }

  async function follow(operation: Operation): Promise<void> {
    for (
      let step = operation.followingSteps.shift();
      step;
      step = operation.followingSteps.shift()
    ) {
      try {
        // Each step may add another, and they depend on each other's result
        // oxlint-disable-next-line no-await-in-loop
        await step()
      } catch (error) {
        emitError(operation, error)
      }
    }
  }

  // Access

  function authorize({ flow }: RegisteredFlow, session: Session): void {
    const check = registry.checkPermissions(flow.intentId, session)
    if (check.allowed) return
    throw new FlowError(
      check.code,
      check.code === 'AUTH_REQUIRED'
        ? 'Please sign in to continue.'
        : `You do not have access to ${flow.meta.title}.`,
      { details: { reason: check.reason } },
    )
  }

  /** Runs work on an instance while nothing else in this process changes it, its parents or its children */
  async function withInstance(
    instanceId: string,
    caller: Caller & { signal?: AbortSignal },
    work: (record: InstanceRecord) => Promise<void>,
  ): Promise<void> {
    const found = await instances.find(instanceId, caller)
    await lock(await familyOf(found), async () => {
      caller.signal?.throwIfAborted()
      await work(await instances.find(instanceId, caller))
    })
  }

  /** The instance at the top names the lock, because an event in a child can change its parents */
  async function familyOf(record: InstanceRecord): Promise<string> {
    return (await instances.lineage(record)).at(-1)?.instanceId ?? record.instanceId
  }

  // Starting

  async function prepareProps(
    operation: Operation,
    { registration, entities, parent, isAwaited }: StartRequest,
  ): Promise<Record<string, unknown>> {
    const { flow, hydrator } = registration
    const parsedEntities = core.safeParse(flow.entities, dropNullOptionals(flow.entities, entities))
    if (!parsedEntities.success) {
      throw new FlowError('INVALID_ENTITIES', 'Some of the details are missing or not valid.', {
        details: { issues: toIssues(parsedEntities.error) },
      })
    }

    let hydrated: unknown = parsedEntities.data
    if (hydrator) {
      const { session, threadId } = operation
      // A parent already waits for its child, so that one is always started
      const caller = isAwaited ? undefined : operation.signal
      const limit = {
        milliseconds: handlerTimeoutMs,
        name: `Flow "${flow.intentId}": the hydrator`,
        signal: caller,
      }
      operation.emit({ type: 'step', name: 'hydrate', phase: 'start' })
      try {
        hydrated = await withTimeLimit(limit, (signal) =>
          hydrator.hydrate({
            entities: parsedEntities.data,
            session,
            threadId,
            ...(parent && { parent: instances.snapshotOf(parent) }),
            signal,
          }),
        )
      } catch (error) {
        caller?.throwIfAborted()
        if (error instanceof FlowError) throw error
        throw new FlowError(
          'HYDRATION_FAILED',
          `${flow.meta.title} could not be opened. Please try again.`,
          { cause: error },
        )
      } finally {
        operation.emit({ type: 'step', name: 'hydrate', phase: 'end' })
      }
    }

    const props = core.safeParse(flow.schema, hydrated)
    if (!props.success) {
      throw new FlowError('INVALID_PROPS', `${flow.meta.title} could not be opened.`, {
        details: { issues: toIssues(props.error) },
      })
    }
    return props.data as Record<string, unknown>
  }

  async function create(operation: Operation, request: StartRequest): Promise<InstanceRecord> {
    const { registration, instanceId, parent, isAwaited, eventId } = request
    const { flow } = registration
    authorize(registration, operation.session)
    const props = await prepareProps(operation, request)
    if (!isAwaited) operation.signal?.throwIfAborted()

    const state = startMachine(flow, props)
    const displayMode = request.displayMode ?? flow.meta.displayMode
    const childInstanceId = childOf(flow, state, props) && generateId()
    const place = placeOf(registration, { displayMode, props }, parent !== undefined)
    const { record, snapshot } = await makeRoom(operation, place, parent, () =>
      instances.create({
        instanceId,
        intentId: flow.intentId,
        ...(flow.version !== undefined && { flowVersion: flow.version }),
        threadId: operation.threadId,
        ...(operation.session.userId && { ownerId: operation.session.userId }),
        machine: state.persisted,
        props,
        status: state.status,
        displayMode,
        dismissable: flow.meta.dismissable,
        ...(parent && { parentInstanceId: parent.instanceId }),
        ...(childInstanceId !== undefined && { childInstanceId }),
        processedEvents: eventId === undefined ? [] : [{ eventId, revision: 1 }],
      }),
    )
    operation.emit({ type: 'flow', snapshot })
    return record
  }

  function isAt(place: string, record: InstanceRecord): boolean {
    // An instance of a Flow that a deploy removed keeps the place its display mode gives it
    if (record.displayMode !== 'inline') return record.displayMode === place
    const registration = registry.getRegistration(record.intentId)
    if (!registration || instances.faultOf(record)) return false
    return placeOf(registration, record, record.parentInstanceId !== undefined) === place
  }

  /**
   * Closes the instance that has the place a new one takes, and then creates that one
   *
   * It closes that one under its own lock, so a mutation that runs in it is finished first. A child
   * starts while its family is locked, and two families that wait for each other would never end, so
   * there the other one closes afterwards.
   */
  async function makeRoom(
    operation: Operation,
    place: string | undefined,
    parent: InstanceRecord | undefined,
    createInstance: () => Promise<Change>,
  ): Promise<Change> {
    if (place === undefined) return createInstance()
    const above = parent ? await instances.lineage(parent) : []
    const spared = new Set(above.map(({ instanceId }) => instanceId))
    const findOthers = async () =>
      (await instances.list(operation)).filter(
        (record) =>
          record.status !== 'dismissed' && isAt(place, record) && !spared.has(record.instanceId),
      )
    // Two Flows started at once must not both find the place free
    const placeInThread = `${place} of ${operation.threadId}`

    if (!parent) {
      while (true) {
        // oxlint-disable-next-line no-await-in-loop
        const { others, created } = await lock(placeInThread, async () => {
          const found = await findOthers()
          return { others: found, created: found.length > 0 ? undefined : await createInstance() }
        })
        if (created) return created
        for (const other of others) {
          // oxlint-disable-next-line no-await-in-loop
          await replace(operation, other)
          spared.add(other.instanceId)
        }
        operation.signal?.throwIfAborted()
      }
    }

    const { others, created } = await lock(placeInThread, async () => ({
      others: await findOthers(),
      created: await createInstance(),
    }))
    const ownFamily = above.at(-1)?.instanceId
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop
      if ((await familyOf(other)) === ownFamily) await closeReplaced(operation, other)
      else operation.followingSteps.push(() => replace(operation, other))
    }
    return created
  }

  async function replace(operation: Operation, record: InstanceRecord): Promise<void> {
    await lock(await familyOf(record), async () => {
      const current = await instances.read(record.instanceId)
      if (current && current.status !== 'dismissed') await closeReplaced(operation, current)
    })
  }

  async function closeReplaced(operation: Operation, record: InstanceRecord): Promise<void> {
    await close(operation, record, 'replaced')
    operation.followingSteps.push(async () => {
      const waiting = await instances.read(record.parentInstanceId)
      if (!waiting) return
      await lock(await familyOf(waiting), () =>
        tellParent(operation, record, { type: 'done.dismissed' }),
      )
    })
  }

  // Children

  /** The child an instance waits for after a change: the same one, a new one, or none */
  function nextChildId(
    flow: FlowDefinition,
    before: InstanceRecord,
    after: { state: MachineState; props: Record<string, unknown> },
    hasChildEnded: boolean,
  ): string | undefined {
    const wanted = childOf(flow, after.state, after.props)
    if (!wanted) return undefined
    if (before.childInstanceId === undefined || hasChildEnded) return generateId()
    const current = childOf(flow, instances.stateOf(before), before.props)
    return JSON.stringify(current) === JSON.stringify(wanted)
      ? before.childInstanceId
      : generateId()
  }

  /** Follows up on a change: closes the child it left, starts the child it entered, tells the parent it ended */
  async function settle(
    operation: Operation,
    before: InstanceRecord | undefined,
    after: InstanceRecord,
  ): Promise<void> {
    if (before?.childInstanceId !== after.childInstanceId) {
      const left = await instances.read(before?.childInstanceId)
      if (left) await close(operation, left, 'cancelled')
      if (after.childInstanceId !== undefined) await startChild(operation, after)
    }
    if (after.status !== 'done') return
    const parent = await instances.read(after.parentInstanceId)
    if (parent?.status !== 'active') return
    await close(operation, after, 'completed')
    await tellParent(operation, after, endOf(instances.stateOf(after)))
  }

  async function startChild(operation: Operation, parent: InstanceRecord): Promise<void> {
    const { flow } = instances.registrationOf(parent)
    const wanted = childOf(flow, instances.stateOf(parent), parent.props)
    const instanceId = parent.childInstanceId
    if (!wanted || instanceId === undefined) return

    operation.startedChildren += 1
    if (operation.startedChildren > maximumStartedChildren) {
      const root = (await instances.lineage(parent)).at(-1) ?? parent
      await close(operation, root, 'error')
      throw new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
        instanceId: root.instanceId,
        cause: new Error(
          `Flow "${flow.intentId}": one event started more than ${maximumStartedChildren} child Flows`,
        ),
      })
    }

    let child: InstanceRecord
    try {
      const registration = registry.getRegistration(wanted.intentId)
      if (!registration) {
        throw new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
          cause: new Error(`Flow "${flow.intentId}": child "${wanted.intentId}" is not registered`),
        })
      }
      child = await create(operation, {
        registration,
        instanceId,
        entities: wanted.entities ?? {},
        displayMode: wanted.displayMode,
        parent,
        isAwaited: true,
      })
    } catch (error) {
      emitError(operation, error, parent.instanceId)
      await tellParent(
        operation,
        { instanceId, parentInstanceId: parent.instanceId },
        { type: 'done.dismissed' },
      )
      return
    }
    await settle(operation, undefined, child)
  }

  /** Sends a parent the end of its child, through the same path as a client event */
  async function tellParent(
    operation: Operation,
    child: Pick<InstanceRecord, 'instanceId' | 'parentInstanceId'>,
    event: UntypedEvent,
  ): Promise<void> {
    const parent = await instances.read(child.parentInstanceId)
    if (parent?.status !== 'active') return
    const isAwaited = parent.childInstanceId === child.instanceId
    if (!isAwaited && parent.childInstanceId !== undefined) return
    try {
      const registration = instances.registrationOf(parent)
      authorize(registration, operation.session)
      if (!canAccept(registration.flow, instances.stateOf(parent), event)) {
        if (!isAwaited) return
        throw new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
          cause: new Error(
            `Flow "${parent.intentId}": the state that waits for a child does not handle "${event.type}"`,
          ),
        })
      }
      await advance(operation, parent, registration, {
        event,
        handler: registration.handlers.get(event.type) ?? registration.handlers.get(CHILD_ENDS),
        isChildEnd: true,
        occurrence: child.instanceId,
      })
    } catch (error) {
      emitError(operation, error, parent.instanceId)
    }
  }

  /** The child that an instance waits for in vain, because it expired or a process stopped halfway */
  async function findLostChild(record: InstanceRecord): Promise<LostChild | undefined> {
    const { childInstanceId: instanceId, status, updatedAt } = record
    if (status !== 'active' || instanceId === undefined) return undefined
    const child = await instances.read(instanceId)
    if (child && child.status !== 'dismissed') {
      return instances.faultOf(child) && { instanceId, record: child }
    }
    const lastChange = Math.max(Date.parse(updatedAt), child ? Date.parse(child.updatedAt) : 0)
    return now() - lastChange > childIsLostAfterMs ? { instanceId, record: child } : undefined
  }

  /** Tells an instance that the child it waits for is gone. True when there was something to tell */
  async function releaseFromLostChild(
    operation: Operation,
    record: InstanceRecord,
  ): Promise<boolean> {
    const lost = await findLostChild(record)
    if (!lost) return false
    const { flow } = instances.registrationOf(record)
    const state = instances.stateOf(record)
    const child = lost.record
    const isReadable = child && !instances.faultOf(child)
    const childState = isReadable ? instances.stateOf(child) : undefined
    const event = childState?.status === 'done' ? endOf(childState) : { type: 'done.dismissed' }
    if (!childOf(flow, state, record.props) || !canAccept(flow, state, event)) return false

    // What goes wrong here is not the fault of the event that is being handled
    const upkeep = { ...operation, eventId: undefined }
    if (child) await close(upkeep, child, 'error')
    const { instanceId } = lost
    await tellParent(upkeep, { instanceId, parentInstanceId: record.instanceId }, event)
    return true
  }

  async function releaseThread(
    operation: Operation,
    instanceIds?: readonly string[],
  ): Promise<void> {
    for (const record of await listLive(operation, instanceIds)) {
      try {
        // oxlint-disable-next-line no-await-in-loop
        if (!(await findLostChild(record))) continue
        // oxlint-disable-next-line no-await-in-loop
        await lock(await familyOf(record), async () => {
          const current = await instances.read(record.instanceId)
          if (current && !instances.faultOf(current)) {
            await releaseFromLostChild(operation, current)
          }
        })
      } catch (error) {
        report(FlowError.from(error), { ...operation, instanceId: record.instanceId })
      }
    }
  }

  // Events

  /** Answers a repeated event: the instance as it is now, and why the event failed if it did */
  function emitProcessed(operation: Operation, record: InstanceRecord): void {
    operation.emit({ type: 'flow', snapshot: instances.snapshotOf(record) })
    const error = record.processedEvents.find(
      ({ eventId, isIndirect }) => eventId === operation.eventId && !isIndirect,
    )?.error
    if (error) operation.emit({ type: 'error', error })
  }

  /**
   * Takes an instance one event further: applies it, saves and emits, then does the same with its handler's result
   *
   * When the handler fails, the instance goes back to where it was before the event. Only the end of a
   * child that was dismissed stands: going back would open the child again each time it is closed.
   */
  async function advance(
    operation: Operation,
    record: InstanceRecord,
    registration: RegisteredFlow,
    step: Step,
  ): Promise<void> {
    const { flow } = registration
    const { event, handler, isChildEnd, seen } = step
    let before = record

    const taken = await instances.change(record, (current) => {
      if (!isChildEnd && hasProcessed(current, operation.eventId)) return undefined
      if (seen && (!isAsSeen(current, seen) || hasPendingFailed(current, seen))) throw outdated()
      before = current
      const state = instances.stateOf(current)
      if (current.status !== 'active' || !canAccept(flow, state, event)) {
        throw new FlowError('INVALID_TRANSITION', 'This is not possible right now.', {
          details: {
            state: state.value,
            allowed: current.status === 'active' ? acceptedEvents(flow, state) : [],
          },
        })
      }
      const next = applyEvent(flow, state, event).state
      return {
        ...current,
        ...withState(next),
        // With a handler, the state to settle on is the one after it
        ...(!handler && {
          childInstanceId: nextChildId(
            flow,
            current,
            { state: next, props: current.props },
            isChildEnd,
          ),
        }),
        processedEvents: isChildEnd
          ? withIndirect(current, operation.eventId)
          : withProcessed(current, operation.eventId),
      }
    })
    if (!taken.changed) {
      emitProcessed(operation, taken.record)
      return
    }
    operation.emit({ type: 'flow', snapshot: taken.snapshot })
    await instances.keepFamily(taken.record).catch((error: unknown) => {
      // Upkeep only: the event is saved, so its handler has to run
      report(FlowError.from(error), { ...operation, instanceId: taken.record.instanceId })
    })
    if (!handler) {
      await settle(operation, before, taken.record)
      return
    }

    let handled: Change
    try {
      const result = await callHandler(operation, taken.record, step, handler)
      handled = await instances.change(taken.record, (current) => {
        const next = {
          ...applyResult(registration, before, current, result, step),
          processedEvents: withFollowing(current, operation.eventId),
        }
        if (current.status !== 'dismissed') return next
        // Another process closed it in the meantime; what the handler did is kept and shown all the same
        return { ...next, status: 'dismissed', childInstanceId: undefined }
      })
    } catch (error) {
      await fail(operation, registration, step, {
        before,
        taken: taken.record,
        error: handlerError(flow, error),
      })
      return
    }
    operation.emit({ type: 'flow', snapshot: handled.snapshot })
    if (handled.record.status !== 'dismissed') await settle(operation, before, handled.record)
  }

  async function callHandler(
    operation: Operation,
    record: InstanceRecord,
    { event, occurrence }: Step,
    handler: RegisteredHandler,
  ): Promise<unknown> {
    const { instanceId, intentId, threadId, parentInstanceId } = record
    const limit = {
      milliseconds: handlerTimeoutMs,
      name: `Flow "${intentId}": the handler of ${event.type}`,
      onLate: (error: FlowError) => report(error, { ...operation, instanceId }),
    }
    const state = instances.stateOf(record)
    operation.emit({ type: 'step', name: 'handle', phase: 'start' })
    try {
      return await withTimeLimit(limit, (signal) =>
        handler({
          event,
          props: structuredClone(record.props),
          context: state.context,
          state: state.value,
          instance: {
            instanceId,
            intentId,
            threadId,
            ...(parentInstanceId !== undefined && { parentInstanceId }),
          },
          session: operation.session,
          idempotencyKey: `${instanceId}:${event.type}:${occurrence}`,
          ...(operation.eventId !== undefined && { eventId: operation.eventId }),
          signal,
        }),
      )
    } finally {
      operation.emit({ type: 'step', name: 'handle', phase: 'end' })
    }
  }

  function applyResult(
    { flow }: RegisteredFlow,
    before: InstanceRecord,
    current: InstanceRecord,
    returned: unknown,
    { event: { type }, isChildEnd }: Step,
  ): InstanceRecord {
    const result = parseHandlerResult(flow, returned)
    if (!result.ok) throw handlerFault(flow, type, result.reason)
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
        throw handlerFault(
          flow,
          type,
          `raised ${raised.type}, which the state ${JSON.stringify(state.value)} does not accept`,
        )
      }
      state = applyEvent(flow, state, raised).state
    }
    return {
      ...current,
      ...withState(state),
      props,
      childInstanceId: nextChildId(flow, before, { state, props }, isChildEnd),
    }
  }

  /** Undoes an event whose handler failed, and tells the client */
  async function fail(
    operation: Operation,
    registration: RegisteredFlow,
    step: Step,
    { before, taken, error }: { before: InstanceRecord; taken: InstanceRecord; error: FlowError },
  ): Promise<void> {
    const { flow } = registration
    const { event, isChildEnd } = step
    const { instanceId } = taken
    let isUndone = false
    let undone: InstanceRecord | undefined
    try {
      const { record, snapshot } = await instances.change(taken, (current) => {
        // Another process may have taken it further, and that is not this event's to undo
        isUndone = current.status !== 'dismissed' && isSameJson(current.machine, taken.machine)
        const failed: InstanceRecord = {
          ...current,
          processedEvents: withFailure(withFollowing(current, operation.eventId), {
            eventId: operation.eventId,
            // An event that was taken here and started the child stands when the end of that child fails
            isIndirect: isChildEnd,
            error: toPayload(operation, error, instanceId),
          }),
        }
        if (!isUndone) return isChildEnd ? undefined : failed
        if (event.type === 'done.dismissed') {
          return applyResult(registration, before, failed, undefined, step)
        }
        const after = { state: instances.stateOf(before), props: failed.props }
        return {
          ...failed,
          machine: before.machine,
          status: before.status,
          childInstanceId: nextChildId(flow, before, after, isChildEnd),
        }
      })
      undone = record
      operation.emit({ type: 'flow', snapshot })
    } catch (failure) {
      emitError(operation, failure, instanceId)
    }
    emitError(operation, error, instanceId)
    // The child is gone, but the state that waits for it is back, or the parent has moved on
    if (isChildEnd && isUndone && undone) await settle(operation, before, undone)
  }

  // Ending

  /** An instance that has ended, for a session that may not be allowed to see what it holds */
  function closedSnapshot(operation: Operation, record: InstanceRecord): FlowSnapshot {
    const { intentId, instanceId } = record
    const isKnown = registry.hasFlow(intentId)
    if (isKnown && !registry.checkPermissions(intentId, operation.session).allowed) {
      return instances.endOnlySnapshotOf(record)
    }
    const fault = instances.faultOf(record)
    if (!fault) return instances.snapshotOf(record)
    report(fault, { ...operation, instanceId })
    return instances.endOnlySnapshotOf(record)
  }

  /** Ends an instance and those it started. No machine or handler is asked */
  async function close(
    operation: Operation,
    record: InstanceRecord,
    dismissReason: DismissReason,
    eventId?: string,
  ): Promise<void> {
    const children = (await instances.list(operation)).filter(
      ({ parentInstanceId, status }) =>
        parentInstanceId === record.instanceId && status !== 'dismissed',
    )
    for (const child of children) {
      // oxlint-disable-next-line no-await-in-loop
      await close(operation, child, dismissReason)
    }
    const { snapshot, changed } = await instances.change(
      record,
      (current) =>
        current.status === 'dismissed'
          ? undefined
          : {
              ...current,
              status: 'dismissed',
              dismissReason,
              processedEvents: withProcessed(current, eventId),
            },
      (closed) => closedSnapshot(operation, closed),
    )
    if (changed) operation.emit({ type: 'flow', snapshot })
  }

  return {
    report,

    /** Starts a Flow. Returns the instanceId, unless it could not start */
    async invoke(input: InvokeInput, emit: Emit): Promise<string | undefined> {
      let startedId: string | undefined

      const start = async (operation: Operation) => {
        operation.signal?.throwIfAborted()
        const registration = registry.getRegistration(input.intentId)
        if (!registration) {
          throw new FlowError('FLOW_NOT_FOUND', 'This is not available.', {
            details: { intentId: input.intentId },
          })
        }
        const instanceId = generateId()
        const startAs = async (parent?: InstanceRecord) => {
          if (parent && parent.status !== 'active') {
            throw new FlowError('INVALID_TRANSITION', 'This is not possible right now.', {
              instanceId: parent.instanceId,
            })
          }
          const record = await create(operation, {
            registration,
            instanceId,
            entities: input.entities ?? {},
            displayMode: input.displayMode,
            parent,
            eventId: input.eventId,
          })
          startedId = instanceId
          await settle(operation, undefined, record)
        }
        // The new instance is locked under its own id, or with the family it joins
        if (input.parentInstanceId === undefined) await lock(instanceId, () => startAs())
        else await withInstance(input.parentInstanceId, operation, startAs)
      }

      await run(input, 'invoke', emit, async (operation) => {
        const { eventId, intentId, threadId } = input
        if (eventId === undefined) {
          await start(operation)
          return
        }
        await lock(`invoke ${eventId} in ${threadId}`, async () => {
          const started = (await instances.list(input)).find(
            (record) => record.intentId === intentId && hasProcessed(record, eventId),
          )
          if (!started) {
            await start(operation)
            return
          }
          authorize(instances.registrationOf(started), input.session)
          startedId = started.instanceId
          emit({ type: 'flow', snapshot: instances.snapshotOf(started) })
        })
      })
      return startedId
    },

    /** Applies a client's event to an instance */
    async send(input: SendInput, emit: Emit): Promise<void> {
      await run(input, 'send', emit, (operation) =>
        withInstance(input.instanceId, input, async (found) => {
          let record = found
          const registration = instances.registrationOf(record)
          authorize(registration, input.session)
          if (hasProcessed(record, input.eventId)) {
            emitProcessed(operation, record)
            return
          }
          if (await releaseFromLostChild(operation, record)) {
            record = await instances.find(input.instanceId, input)
          }
          const parsed = parseClientEvent(registration.flow, input.event)
          if (!parsed.ok) {
            throw new FlowError(
              parsed.code,
              parsed.code === 'INVALID_EVENT'
                ? 'This is not possible here.'
                : 'Some of the details are missing or not valid.',
              {
                details: {
                  event: input.event.type,
                  ...(parsed.issues.length > 0 && { issues: parsed.issues }),
                },
              },
            )
          }
          const event = parsed.event as UntypedEvent
          const handler = registration.handlers.get(event.type)
          try {
            await advance(operation, record, registration, {
              event,
              handler,
              isChildEnd: false,
              occurrence: input.eventId,
              seen: input,
            })
          } catch (error) {
            // The client showed something else than what is stored
            const isOutdated =
              error instanceof FlowError &&
              (error.code === 'INVALID_TRANSITION' ||
                (error.code === 'STATE_CONFLICT' && input.expectedRevision !== undefined))
            if (isOutdated) {
              const current = (await instances.read(record.instanceId)) ?? record
              emit({ type: 'flow', snapshot: instances.snapshotOf(current) })
            }
            throw error
          }
        }),
      )
    },

    /** Closes an instance for the user. Allowed without the Flow's permission, so nobody is stuck with it */
    async dismiss(input: DismissInput, emit: Emit): Promise<void> {
      const { instanceId, eventId, reason = 'user_cancelled' } = input
      await run(input, 'dismiss', emit, (operation) =>
        withInstance(instanceId, input, async (record) => {
          if (record.status === 'dismissed') {
            emit({ type: 'flow', snapshot: closedSnapshot(operation, record) })
            return
          }
          if (hasProcessed(record, eventId)) {
            authorize(instances.registrationOf(record), input.session)
            emit({ type: 'flow', snapshot: instances.snapshotOf(record) })
            return
          }
          const isDone = record.status === 'done'
          // One that cannot be read can never be finished either
          const isReadable = !instances.faultOf(record)
          if (isReadable && !isAsSeen(record, input)) {
            emit({ type: 'flow', snapshot: closedSnapshot(operation, record) })
            throw outdated()
          }
          if (!isDone && !record.dismissable && isReadable) {
            throw new FlowError('INVALID_EVENT', 'This cannot be closed before it is finished.')
          }
          await close(operation, record, isDone ? 'completed' : dismissReasons[reason], eventId)
          const event =
            isDone && isReadable ? endOf(instances.stateOf(record)) : { type: 'done.dismissed' }
          await tellParent(operation, record, event)
        }),
      )
    },

    /**
     * Emits every live instance of the thread that the session may see, or those that were asked for
     *
     * Waits for handlers that are at work, and emits what they changed: the run that started them may
     * be gone with the page that asked for it, and nothing else would tell the new page how it ended.
     */
    async sync(input: SyncInput, emit: Emit): Promise<void> {
      await run(input, 'sync', emit, async (operation) => {
        const sent = new Map<string, number>()
        const emitChanged = async (): Promise<InstanceRecord[]> => {
          const records = (await listWithin(input, input.instanceIds)).filter(
            (record) =>
              isLive(record, input.session) ||
              (record.status === 'dismissed' && sent.has(record.instanceId)),
          )
          for (const record of records) {
            const { instanceId, revision } = record
            if (sent.get(instanceId) === revision) continue
            sent.set(instanceId, revision)
            try {
              const isClosed = record.status === 'dismissed'
              const snapshot = isClosed
                ? closedSnapshot(operation, record)
                : instances.snapshotOf(record)
              emit({ type: 'flow', snapshot })
            } catch (error) {
              // One that the current definition cannot read must not hide the others
              report(FlowError.from(error), { ...operation, instanceId })
            }
          }
          return records
        }

        await releaseThread(operation, input.instanceIds)
        const families = new Set(await Promise.all((await emitChanged()).map(familyOf)))
        await Promise.all([...families].map((family) => lock(family, async () => {})))
        await emitChanged()
      })
    },

    /** Throws a FlowError when the caller may not read the instance */
    async get(input: Caller & { instanceId: string }): Promise<FlowSnapshot> {
      const record = await instances.find(input.instanceId, input)
      authorize(instances.registrationOf(record), input.session)
      return instances.snapshotOf(record)
    },

    /**
     * The instances the user can be talking about, the last one changed first
     *
     * One that waits for its child is apart: the user has to finish with the child before it. So is
     * one that is done and still on the screen.
     */
    async findOpen(input: Request & ShownFlows, emit: Emit): Promise<OpenFlows> {
      const operation = toOperation(input, 'prompt', emit)
      await releaseThread(operation)
      await follow(operation)
      const live = (await listLive(input)).filter((record) => {
        const fault = instances.faultOf(record)
        if (fault) report(fault, { ...operation, instanceId: record.instanceId })
        return !fault
      })
      const isWaiting = ({ childInstanceId }: InstanceRecord) =>
        live.some((other) => other.instanceId === childInstanceId)
      const latestFirst = live
        .toReversed()
        .toSorted((first, second) => Date.parse(second.updatedAt) - Date.parse(first.updatedAt))
      const open = latestFirst.filter((record) => record.status === 'active')
      return {
        active: open.filter((record) => !isWaiting(record)).map(instances.snapshotOf),
        waiting: open.filter(isWaiting).map(instances.snapshotOf),
        finished: latestFirst
          .filter((record) => record.status === 'done')
          .map(instances.snapshotOf),
        asShown: new Set(
          live.filter((record) => isAsShown(record, input)).map(({ instanceId }) => instanceId),
        ),
      }
    },
  }

  async function listLive(
    caller: Caller & { threadId: string },
    instanceIds?: readonly string[],
  ): Promise<InstanceRecord[]> {
    return (await listWithin(caller, instanceIds)).filter((record) =>
      isLive(record, caller.session),
    )
  }

  /** The caller's instances in a thread: all, or the named ones with the children below them */
  async function listWithin(
    caller: Caller & { threadId: string },
    instanceIds?: readonly string[],
  ): Promise<InstanceRecord[]> {
    const records = await instances.list(caller)
    if (!instanceIds) return records
    const byId = new Map(records.map((record) => [record.instanceId, record]))
    const isWithin = ({ instanceId, parentInstanceId }: InstanceRecord): boolean => {
      if (instanceIds.includes(instanceId)) return true
      const parent = parentInstanceId === undefined ? undefined : byId.get(parentInstanceId)
      return parent !== undefined && isWithin(parent)
    }
    return records.filter(isWithin)
  }

  function isLive({ status, intentId }: InstanceRecord, session: Session): boolean {
    return (
      status !== 'dismissed' &&
      registry.hasFlow(intentId) &&
      registry.checkPermissions(intentId, session).allowed
    )
  }
}

type OperationInput = Request & { eventId?: string; intentId?: string; instanceId?: string }

function toOperation(
  { session, threadId, eventId, intentId, instanceId, signal }: OperationInput,
  operation: ErrorInfo['operation'],
  emit: Emit,
): Operation {
  return {
    operation,
    session,
    threadId,
    eventId,
    intentId,
    instanceId,
    signal,
    emit,
    startedChildren: 0,
    followingSteps: [],
  }
}

function childOf(
  flow: FlowDefinition,
  state: MachineState,
  props: Record<string, unknown>,
): ChildFlow | undefined {
  return stateMeta(flow, state, props).child
}

function withState(state: MachineState): Pick<InstanceRecord, 'machine' | 'status'> {
  return { machine: state.persisted, status: state.status }
}

function hasProcessed({ processedEvents }: InstanceRecord, eventId: string | undefined): boolean {
  return processedEvents.some((processed) => processed.eventId === eventId && !processed.isIndirect)
}

function withProcessed(
  { processedEvents, revision }: InstanceRecord,
  eventId: string | undefined,
): InstanceRecord['processedEvents'] {
  if (eventId === undefined) return processedEvents
  return [...processedEvents, { eventId, revision: revision + 1 }].slice(-maximumProcessedEvents)
}

/** Notes that the change after this one still comes from an event, such as the result of its handler */
function withFollowing(
  { processedEvents, revision }: InstanceRecord,
  eventId: string | undefined,
): ProcessedEvent[] {
  return processedEvents.map((processed) =>
    processed.eventId === eventId && lastRevisionOf(processed) === revision
      ? { ...processed, lastRevision: revision + 1 }
      : processed,
  )
}

/** Notes a change that comes from an event for another instance, unless it follows one that was taken here */
function withIndirect(
  record: InstanceRecord,
  eventId: string | undefined,
): InstanceRecord['processedEvents'] {
  const { processedEvents, revision } = record
  if (eventId === undefined) return processedEvents
  const isFollowing = processedEvents.some(
    (processed) => processed.eventId === eventId && lastRevisionOf(processed) === revision,
  )
  if (isFollowing) return withFollowing(record, eventId)
  const indirect: ProcessedEvent = { eventId, revision: revision + 1, isIndirect: true }
  return [...processedEvents, indirect].slice(-maximumProcessedEvents)
}

const lastRevisionOf = ({ revision, lastRevision = revision }: ProcessedEvent) => lastRevision

/** Whether nothing but the user's own pending actions has changed an instance since they saw it */
function isAsSeen(
  { revision, processedEvents }: InstanceRecord,
  { expectedRevision, pendingEventIds = [] }: SeenInstance,
): boolean {
  if (expectedRevision === undefined) return true
  let accountedFor = expectedRevision
  for (const processed of processedEvents) {
    const isNext = processed.revision <= accountedFor + 1
    if (isNext && pendingEventIds.includes(processed.eventId)) {
      accountedFor = Math.max(accountedFor, lastRevisionOf(processed))
    }
  }
  return accountedFor === revision
}

/** Whether an event the user counted on has failed since: "Confirm" was meant for the payment they chose before */
function hasPendingFailed(
  { processedEvents }: InstanceRecord,
  { expectedRevision = Infinity, pendingEventIds = [] }: SeenInstance,
): boolean {
  return processedEvents.some(
    (processed) =>
      processed.error !== undefined &&
      lastRevisionOf(processed) > expectedRevision &&
      pendingEventIds.includes(processed.eventId),
  )
}

/** Whether an instance is as the user had it before them when they wrote */
function isAsShown(
  record: InstanceRecord,
  { shownRevisions, pendingEventIds = [] }: ShownFlows,
): boolean {
  const expectedRevision = shownRevisions?.[record.instanceId]
  if (expectedRevision === undefined) return false
  const seen = { expectedRevision, pendingEventIds: [...pendingEventIds] }
  return isAsSeen(record, seen) && !hasPendingFailed(record, seen)
}

function outdated(): FlowError {
  return new FlowError(
    'STATE_CONFLICT',
    'This changed in the meantime. Please check it and try again.',
  )
}

/** Marks an event as failed, so that a repeat gets the same answer and nothing is built on it */
function withFailure(
  processedEvents: ProcessedEvent[],
  {
    eventId,
    isIndirect,
    error,
  }: { eventId: string | undefined; isIndirect: boolean; error: FlowErrorPayload },
): InstanceRecord['processedEvents'] {
  return processedEvents.map((processed) =>
    processed.eventId === eventId && (processed.isIndirect ?? false) === isIndirect
      ? { ...processed, error }
      : processed,
  )
}

/** Whether two JSON values are equal; a store may return the keys of an object in another order */
function isSameJson(first: unknown, second: unknown): boolean {
  if (first === second) return true
  if (typeof first !== 'object' || typeof second !== 'object' || !first || !second) return false
  const [firstEntries, secondEntries] = [Object.entries(first), Object.entries(second)]
  return (
    Array.isArray(first) === Array.isArray(second) &&
    firstEntries.length === secondEntries.length &&
    firstEntries.every(
      ([key, value]) =>
        Object.hasOwn(second, key) && isSameJson(value, (second as Record<string, unknown>)[key]),
    )
  )
}

/** What a finished child sends its parent: `done.` and the name of its final state */
function endOf({ value, output }: MachineState): UntypedEvent {
  const finalState = typeof value === 'string' ? value : (Object.keys(value)[0] ?? '')
  return { type: `done.${finalState}`, ...(output !== undefined && { output }) }
}

function handlerFault(flow: FlowDefinition, type: string, reason: string): FlowError {
  return new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
    cause: new Error(`Flow "${flow.intentId}": the handler of ${type} ${reason}`),
  })
}

function handlerError(flow: FlowDefinition, thrown: unknown): FlowError {
  if (thrown instanceof FlowError) return thrown
  return new FlowError('MUTATION_FAILED', `${flow.meta.title} did not work. Please try again.`, {
    cause: thrown,
  })
}

/**
 * What only one instance of a thread can have: the screen, the modal, the sheet, or the key of a Flow
 *
 * Undefined for an inline instance without a key, of which there can be any number.
 */
function placeOf(
  { flow, hydrator }: RegisteredFlow,
  { displayMode, props }: Pick<InstanceRecord, 'displayMode' | 'props'>,
  isChild: boolean,
): string | undefined {
  if (displayMode !== 'inline') return displayMode
  if (isChild || !hydrator?.instanceKey) return undefined
  return JSON.stringify([flow.intentId, hydrator.instanceKey(props)])
}
