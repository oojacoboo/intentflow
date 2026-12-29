import {
  createActor,
  initialTransition,
  matchesState,
  transition,
  type AnyMachineSnapshot,
  type AnyStateMachine,
  type AnyStateNode,
  type AnyTransitionDefinition,
  type StateValue,
} from 'xstate'
import { FlowError } from './errors.ts'
import { findUnsafeValue } from './json.ts'
import type { AnyEvent, FlowDefinition, FlowProps, FlowStateMeta } from './flow.ts'
import type { DisplayMode, FlowSnapshot, FollowUp } from './protocol.ts'
import { takesPayload } from './schema.ts'

export { matchesState }
export type { StateValue }

/** Where a Flow instance's machine stands. Plain JSON; no live actor exists behind it */
export interface MachineState {
  value: StateValue
  context: Record<string, unknown>
  status: 'active' | 'done'
  output?: unknown
  tags: string[]
  /** What to store, and what `restoreMachine` takes */
  persisted: unknown
}

/** A Flow that the current state wants to run as a child */
export interface ChildFlow {
  intentId: string
  entities?: Record<string, unknown>
  displayMode?: DisplayMode
}

export interface ResolvedStateMeta {
  followUp?: FollowUp
  child?: ChildFlow
}

/** Starts the Flow's machine with the hydrated props as its input */
export function startMachine<Flow extends FlowDefinition>(
  flow: Flow,
  props: FlowProps<Flow>,
): MachineState {
  const step = initialTransition(flow.machine, props) as MachineStep
  refuseEffects(flow, step)
  return toMachineState(flow, step[0])
}

/**
 * Applies one event; an event the machine does not accept leaves the state as it was
 *
 * Guards and actions see the event as it is given, and internal events are taken too, so an event
 * from a client must go through `parseClientEvent` first.
 */
export function applyEvent(
  flow: FlowDefinition,
  state: MachineState,
  event: AnyEvent,
): { state: MachineState; changed: boolean } {
  const before = restoreSnapshot(flow, state.persisted)
  if (!accepts(before, event)) return { state, changed: false }
  const step = transition(flow.machine, before, event) as MachineStep
  refuseEffects(flow, step)
  return { state: toMachineState(flow, step[0]), changed: true }
}

/**
 * The client events the machine can take now, in the order the Flow declares them
 *
 * An event without a payload is decided exactly. One with a payload is listed when a transition
 * for it exists, because its guard may depend on the payload.
 */
export function acceptedEvents(flow: FlowDefinition, state: MachineState): string[] {
  if (state.status !== 'active') return []
  const snapshot = restoreSnapshot(flow, state.persisted)
  return Object.entries(flow.events)
    .filter(([type, payload]) =>
      takesPayload(payload) ? listensTo(snapshot, type) : accepts(snapshot, { type }),
    )
    .map(([type]) => type)
}

/** Whether the machine takes this event now, guards included; true for internal events as well */
export function canAccept(flow: FlowDefinition, state: MachineState, event: AnyEvent): boolean {
  return accepts(restoreSnapshot(flow, state.persisted), event)
}

/** Reads back a stored `MachineState.persisted`; throws STATE_CONFLICT when the machine cannot hold it */
export function restoreMachine(flow: FlowDefinition, persisted: unknown): MachineState {
  return toMachineState(flow, restoreSnapshot(flow, persisted))
}

/**
 * Rebuilds the machine from a FlowSnapshot, such as one that a test puts together
 *
 * A FlowSnapshot has no history, so a history target resolves to its default state.
 */
export function restoreFromSnapshot(
  flow: FlowDefinition,
  { state, context, output }: Pick<FlowSnapshot, 'state' | 'context' | 'output'>,
): MachineState {
  const snapshot = orConflict(flow, () => {
    const resolved = flow.machine.resolveState({ value: state, context, output })
    assertSameState(state, resolved.value)
    return resolved
  })
  return toMachineState(flow, snapshot)
}

/** The follow-up of a finished machine, or the child Flow an active state asks for */
export function stateMeta<Flow extends FlowDefinition>(
  flow: Flow,
  state: MachineState,
  props: FlowProps<Flow>,
): ResolvedStateMeta {
  const metaByNode = restoreSnapshot(flow, state.persisted).getMeta() as Record<
    string,
    FlowStateMeta | undefined
  >
  // Outer states come first; the innermost one decides
  const metas = Object.values(metaByNode)
  const parameters = { context: state.context, props: props as Record<string, unknown> }

  if (state.status === 'done') {
    const followUp = metas.findLast((meta) => meta?.followUp)?.followUp
    if (!followUp) return {}
    if (typeof followUp === 'string') return { followUp: { intentId: followUp } }
    const { intentId, label, entities } = followUp
    return {
      followUp: {
        intentId,
        ...(label !== undefined && { label }),
        ...(entities && { entities: { ...entities(parameters) } }),
      },
    }
  }

  const child = metas.findLast((meta) => meta?.child)?.child
  if (!child) return {}
  const { intentId, displayMode, entities } = child
  return {
    child: {
      intentId,
      ...(displayMode && { displayMode }),
      ...(entities && { entities: { ...entities(parameters) } }),
    },
  }
}

/** Whether any state of the machine handles this event type */
export function machineKnows(machine: AnyStateMachine, type: string): boolean {
  const handles = (node: AnyStateNode): boolean =>
    [...node.transitions].some(
      ([descriptor, transitions]) =>
        matchesDescriptor(type, descriptor) && transitions.some(hasEffect),
    ) || Object.values(node.states).some(handles)
  return handles(machine.root)
}

/** Keys of the final states whose output is lost, because the machine's root declares none */
export function findLostOutputs(machine: AnyStateMachine): string[] {
  if (machine.root.output !== undefined) return []
  return Object.values(machine.root.states)
    .filter((node) => node.type === 'final' && node.output !== undefined)
    .map((node) => node.key)
}

/** Paths of every `invoke` and `after`, which the pure model never runs */
export function findEffects(machine: AnyStateMachine): string[] {
  const visit = (node: AnyStateNode, path: string): string[] => [
    ...(node.invoke.length > 0 ? [`${path}.invoke`] : []),
    ...(node.after.length > 0 ? [`${path}.after`] : []),
    ...Object.entries(node.states).flatMap(([key, child]) => visit(child, `${path}.states.${key}`)),
  ]
  return visit(machine.root, 'machine')
}

interface ReturnedAction {
  type: string
  params?: unknown
}
type MachineStep = [AnyMachineSnapshot, ReturnedAction[]]

/** Delayed raises and spawned actors can hide inside actions, so they only show when they happen */
function refuseEffects(flow: FlowDefinition, [snapshot, actions]: MachineStep): void {
  const effect = actions.find(
    ({ type, params }) =>
      type === 'xstate.spawnChild' ||
      (type.startsWith('xstate.') &&
        (params as { delay?: unknown } | undefined)?.delay !== undefined),
  )?.type
  // `spawn` in assign or in the context factory returns no action, only a child
  const used = effect ?? (Object.keys(snapshot.children ?? {}).length > 0 ? 'spawn' : undefined)
  if (used) {
    throw machineFault(
      flow,
      `the machine used ${used}, but IntentFlow runs no timers or child actors`,
    )
  }
}

function machineFault(flow: FlowDefinition, reason: string): FlowError {
  return new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
    cause: new Error(`Flow "${flow.intentId}": ${reason}`),
  })
}

function toMachineState(flow: FlowDefinition, snapshot: AnyMachineSnapshot): MachineState {
  if (snapshot.status === 'error') throw snapshot.error
  const { context, output } = snapshot
  const unsafe =
    findUnsafeValue(context, 'context') ??
    (output === undefined ? undefined : findUnsafeValue(output, 'output'))
  if (unsafe) {
    throw machineFault(
      flow,
      `${unsafe.path} is not JSON-safe (${unsafe.found}); a machine's context and output are stored and sent as JSON`,
    )
  }

  // XState rewrites any context value that resembles an actor, so the context is persisted as it is
  const persisted = JSON.parse(
    JSON.stringify({ ...flow.machine.getPersistedSnapshot(snapshot), context }),
  ) as {
    value: StateValue
    context: Record<string, unknown>
    output?: unknown
  }
  return {
    value: persisted.value,
    context: persisted.context,
    status: snapshot.status === 'done' ? 'done' : 'active',
    ...(persisted.output !== undefined && { output: persisted.output }),
    tags: [...snapshot.tags],
    persisted,
  }
}

function restoreSnapshot(flow: FlowDefinition, persisted: unknown): AnyMachineSnapshot {
  return orConflict(flow, () => {
    const stored = persisted as AnyMachineSnapshot | null | undefined
    // XState starts afresh when it is given no snapshot
    if (stored?.status !== 'active' && stored?.status !== 'done') {
      throw new Error('Not a persisted snapshot')
    }
    const { context } = stored
    if (typeof context !== 'object' || context === null) {
      throw new Error('The persisted snapshot has no context')
    }
    // Never started, so no entry action, timer or invoke runs. The context stays out of it, because
    // XState replaces, in place, any value in it that resembles an actor reference
    const withoutContext = { ...stored, context: {} } as AnyMachineSnapshot
    const actor = createActor(flow.machine, { snapshot: withoutContext })
    const snapshot = actor.getSnapshot() as AnyMachineSnapshot
    // XState reports a failed restore in the snapshot instead of throwing
    if (snapshot.status === 'error') throw snapshot.error
    assertSameState(stored.value, snapshot.value)
    return { ...snapshot, context }
  })
}

/** XState resolves a state value it cannot read to the initial state, which would restart the Flow */
function assertSameState(stored: unknown, restored: StateValue): void {
  const isSame = isEmptyValue(stored) ? isEmptyValue(restored) : isPartOf(stored, restored)
  if (!isSame) throw new Error(`The machine has no state ${JSON.stringify(stored)}`)
}

/** Whether XState only completed the stored value, as it does when a newer machine has more states */
function isPartOf(stored: unknown, restored: StateValue | undefined): boolean {
  if (typeof stored === 'string') {
    return stored === restored || (typeof restored === 'object' && Object.hasOwn(restored, stored))
  }
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return false
  // A parallel region without states; a newer machine may have given it some
  if (isEmptyValue(stored)) return true
  return (
    typeof restored === 'object' &&
    Object.entries(stored).every(
      ([key, inner]) => Object.hasOwn(restored, key) && isPartOf(inner, restored[key]),
    )
  )
}

/** The value of a machine or a parallel region that has no states */
function isEmptyValue(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  )
}

function orConflict<Result>(flow: FlowDefinition, restore: () => Result): Result {
  try {
    return restore()
  } catch (error) {
    throw new FlowError('STATE_CONFLICT', 'This is out of date. Please start again.', {
      details: { intentId: flow.intentId },
      cause: error,
    })
  }
}

/** XState's own events must never come from outside, and it throws on a bare wildcard */
function isReserved(type: string): boolean {
  return type === '' || type === '*' || type.startsWith('xstate.')
}

function accepts(snapshot: AnyMachineSnapshot, event: AnyEvent): boolean {
  // XState's can() ignores the status, so a root transition would still fire on a finished machine
  return snapshot.status === 'active' && !isReserved(event.type) && snapshot.can(event)
}

function listensTo(snapshot: AnyMachineSnapshot, type: string): boolean {
  return (
    snapshot.status === 'active' &&
    !isReserved(type) &&
    probe(snapshot.machine.root, snapshot.value, type).live
  )
}

interface Probe {
  /** Some transition for the event could do something */
  live: boolean
  /** The event stops here and never reaches the parent state */
  handled: boolean
}

/** Follows XState's transition selection order, treating every guard as "might pass" */
function probe(node: AnyStateNode, value: StateValue | undefined, type: string): Probe {
  const childValues = typeof value === 'string' ? { [value]: undefined } : (value ?? {})
  const children = Object.entries(childValues).flatMap(([key, childValue]) => {
    const child = node.states[key]
    return child ? [probe(child, childValue, type)] : []
  })
  let live = children.some((child) => child.live)
  if (children.some((child) => child.handled)) return { live, handled: true }

  for (const descriptor of descriptorsFor(node, type)) {
    for (const candidate of node.transitions.get(descriptor) ?? []) {
      if (hasEffect(candidate)) live = true
      if (!candidate.guard) return { live, handled: true }
    }
  }
  return { live, handled: false }
}

/** A transition with neither target nor actions forbids the event */
function hasEffect({ target, actions }: Pick<AnyTransitionDefinition, 'target' | 'actions'>) {
  return target !== undefined || actions.length > 0
}

/** The exact event type first, then wildcards from the most specific */
function descriptorsFor(node: AnyStateNode, type: string): string[] {
  const wildcards = [...node.transitions.keys()]
    .filter((descriptor) => descriptor !== type && matchesDescriptor(type, descriptor))
    .sort((first, second) => second.length - first.length)
  return [type, ...wildcards]
}

function matchesDescriptor(type: string, descriptor: string): boolean {
  if (descriptor === type || descriptor === '*') return true
  if (!descriptor.endsWith('.*')) return false
  const prefix = descriptor.slice(0, -2)
  return type === prefix || type.startsWith(`${prefix}.`)
}
