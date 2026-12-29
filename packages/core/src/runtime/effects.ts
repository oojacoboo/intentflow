import {
  applyEvent,
  canAccept,
  restoreFromSnapshot,
  stateMeta,
  takesPayload,
  type FlowSnapshot,
  type FlowStateMeta,
  type StateValue,
  type UntypedEvent,
} from '../index.ts'
import type { RegisteredFlow } from './registry.ts'

type StateNode = RegisteredFlow['flow']['machine']['root']

/** What may become of an instance, in one step or in those that its handler and its machine add to it */
export interface Effect {
  ends: boolean
  startsChild: boolean
}

/**
 * What a client event may do to its instance
 *
 * The machine is pure, so its own answer is exact. What a handler raises is not known before it runs, so
 * any event that a client cannot send may follow.
 */
export function effectOfEvent(
  registration: RegisteredFlow,
  snapshot: FlowSnapshot,
  event: UntypedEvent,
): Effect {
  const { flow, handlers } = registration
  const { root } = flow.machine
  // A snapshot does not tell which state a history target returns to
  if (hasHistory(root)) return unknownEffect(registration)
  try {
    const { state, changed } = applyEvent(flow, restoreFromSnapshot(flow, snapshot), event)
    if (!changed) return { ends: false, startsChild: false }
    const direct = {
      ends: state.status === 'done',
      startsChild: stateMeta(flow, state, snapshot.props).child !== undefined,
    }
    if (!handlers.has(event.type)) return direct
    if (mayRaise(root)) return unknownEffect(registration)
    return either(direct, effectOf(reach(activeNodes(root, state.value), isInternal(registration))))
  } catch {
    return unknownEffect(registration)
  }
}

/**
 * Whether what an event does to its instance may be another thing with another payload
 *
 * No when the machine only keeps the payload. In doubt the answer is true.
 */
export function dependsOnPayload(
  { flow }: RegisteredFlow,
  snapshot: FlowSnapshot,
  type: string,
): boolean {
  const { root } = flow.machine
  // With history, any event counts as one that may do everything
  if (!takesPayload(flow.events[type]) || hasHistory(root)) return false
  const payload = watchPayload(type)
  try {
    const before = restoreFromSnapshot(flow, snapshot)
    // Asks the guards alone
    canAccept(flow, before, payload.event)
    if (payload.wasRead()) return true
    applyEvent(flow, before, payload.event)
    if (!payload.wasRead()) return false
    // Kept in the context, where the guards of what follows by itself can read it
    const active = activeNodes(root, snapshot.state)
    const takes = (descriptor: string) => descriptor === type || descriptor.endsWith('.*')
    return mayRaise(root) || [...active, ...reach(active, takes)].some(decidesByItself)
  } catch {
    // The machine cannot go on without the payload
    return true
  }
}

/** An event without its payload, and whether anybody has looked for that */
function watchPayload(type: string): { event: UntypedEvent; wasRead: () => boolean } {
  let isRead = false
  const note = <Result>(result: Result): Result => {
    isRead = true
    return result
  }
  const event = new Proxy<UntypedEvent>(
    { type },
    {
      get: (target, key) => (key === 'type' ? target.type : note(undefined)),
      has: (_, key) => key === 'type' || note(false),
      ownKeys: () => note(['type']),
    },
  )
  return { event, wasRead: () => isRead }
}

/** Whether a state has a guard on a way out of it that needs no event of a client */
function decidesByItself({ always = [], transitions }: StateNode): boolean {
  const ofInnerStates = [...transitions].flatMap(([descriptor, taken]) =>
    descriptor.startsWith('xstate.') ? taken : [],
  )
  return [...always, ...ofInnerStates].some(({ guard }) => guard !== undefined)
}

/** What the end of its child may do to an instance that waits for it */
export function effectOfChildEnd(registration: RegisteredFlow, parent: FlowSnapshot): Effect {
  const { root } = registration.flow.machine
  if (hasHistory(root) || mayRaise(root)) return unknownEffect(registration)
  try {
    const before = activeNodes(root, parent.state)
    const after = reach(before, (type) => type === 'done' || isChildEnd(type))
    if (!handlesChildEnd(registration)) return effectOf(after)
    return either(effectOf(after), effectOf(reach([...before, ...after], isInternal(registration))))
  } catch {
    return unknownEffect(registration)
  }
}

/** Whether a new instance may open a child Flow before anybody has done anything in it */
export function startsChildAtOnce(registration: RegisteredFlow): boolean {
  const { root } = registration.flow.machine
  if (!registration.startsChildren || hasHistory(root) || mayRaise(root)) {
    return registration.startsChildren
  }
  return effectOf(reach([], () => false, root)).startsChild
}

export function handlesChildEnd({ handlers }: RegisteredFlow): boolean {
  return [...handlers.keys()].some(isChildEnd)
}

const isChildEnd = (type: string) => type.startsWith('done.')

const isInternal =
  ({ flow }: RegisteredFlow) =>
  (descriptor: string) =>
    !Object.hasOwn(flow.events, descriptor)

const unknownEffect = ({ startsChildren }: RegisteredFlow): Effect => ({
  ends: true,
  startsChild: startsChildren,
})

const either = (first: Effect, second: Effect): Effect => ({
  ends: first.ends || second.ends,
  startsChild: first.startsChild || second.startsChild,
})

function effectOf(nodes: Iterable<StateNode>): Effect {
  const all = [...nodes]
  return {
    ends: all.some(
      ({ type, parent }) =>
        type === 'final' && (parent?.parent === undefined || parent.parent.type === 'parallel'),
    ),
    startsChild: all.some(({ meta }) => (meta as FlowStateMeta | undefined)?.child !== undefined),
  }
}

/**
 * Every state that the machine may enter from these ones, when it takes one such event and all that
 * follows by itself
 *
 * Any guard may pass. A state that is on the way to one that is entered is in it too.
 */
function reach(
  active: readonly StateNode[],
  mayTake: (descriptor: string) => boolean,
  start?: StateNode,
): Set<StateNode> {
  const reached = new Set<StateNode>()
  const entered = new Set<StateNode>()

  function enter(node: StateNode): void {
    if (entered.has(node)) return
    entered.add(node)
    if (node.type === 'compound') for (const target of node.initial.target ?? []) arrive(target)
    pass(node)
  }
  /** Enters what is beside the way, and follows what needs no event */
  function pass(node: StateNode): void {
    if (reached.has(node)) return
    reached.add(node)
    if (node.type === 'parallel') for (const region of Object.values(node.states)) enter(region)
    follow(node, () => false)
  }
  function arrive(target: StateNode): void {
    for (let node = target.parent; node; node = node.parent) pass(node)
    enter(target)
  }
  function follow(node: StateNode, takes: (descriptor: string) => boolean): void {
    const taken = [...node.transitions].flatMap(([descriptor, transitions]) =>
      // XState's own events tell that an inner state is final, and a wildcard takes them as well
      descriptor === '*' || descriptor.startsWith('xstate.') || takes(descriptor)
        ? transitions
        : [],
    )
    for (const { target } of [...taken, ...(node.always ?? [])]) {
      for (const next of target ?? []) arrive(next)
    }
  }

  if (start) enter(start)
  for (const node of active) follow(node, mayTake)
  return reached
}

/** The states of a value, from the outside in; throws when the machine does not have one of them */
function activeNodes(node: StateNode, value: StateValue): StateNode[] {
  const inner = Object.entries(typeof value === 'string' ? { [value]: {} } : value)
  if (inner.length === 0 && node.type === 'compound') throw new Error('The value is not complete')
  return [
    node,
    ...inner.flatMap(([key, below]) => {
      const state = node.states[key]
      if (!state) throw new Error(`There is no state "${key}"`)
      return activeNodes(state, below ?? {})
    }),
  ]
}

function hasHistory({ type, states }: StateNode): boolean {
  return type === 'history' || Object.values(states).some(hasHistory)
}

/** Whether an action may raise an event, which the shape of the machine does not tell */
function mayRaise(node: StateNode): boolean {
  const { actions: named } = node.machine.implementations
  const raises = (action: unknown): boolean => {
    const type = typeof action === 'string' ? action : (action as { type?: unknown } | null)?.type
    if (type === 'xstate.raise' || type === 'xstate.enqueueActions') return true
    const implementation = typeof type === 'string' ? named[type] : undefined
    return implementation !== undefined && implementation !== action && raises(implementation)
  }
  const steps = [
    ...[...node.transitions.values(), node.always ?? []].flat(),
    ...(node.type === 'compound' ? [node.initial] : []),
  ]
  return (
    [...node.entry, ...node.exit, ...steps.flatMap(({ actions }) => actions)].some(raises) ||
    Object.values(node.states).some(mayRaise)
  )
}
