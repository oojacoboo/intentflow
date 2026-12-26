import type { DisplayMode, FlowSnapshot, Session, UntypedEvent } from '../index.ts'
import type { ListedFlows } from './agent/describe.ts'
import type { ConsequentialEvents } from './agent/types.ts'
import { hasConsequences, mayStartChild } from './consequences.ts'
import { dependsOnPayload } from './effects.ts'
import { outdated, type Engine } from './engine.ts'
import type { FlowRegistry } from './registry.ts'

/** The revision of each Flow when the user wrote, by instanceId */
export type SeenRevisions = ReadonlyMap<string, number>

export const revisionsOf = (snapshots: readonly FlowSnapshot[]): SeenRevisions =>
  new Map(snapshots.map(({ instanceId, revision }) => [instanceId, revision]))

/** Sorts the user's Flows by what they can do with them, the last one in the feed first */
export function sortFlows(snapshots: readonly FlowSnapshot[]): ListedFlows {
  const isWaiting = ({ instanceId }: FlowSnapshot) =>
    snapshots.some(({ parentInstanceId }) => parentInstanceId === instanceId)
  const sorted: Record<keyof ListedFlows, FlowSnapshot[]> = {
    active: [],
    waiting: [],
    finished: [],
  }
  for (const snapshot of snapshots) {
    if (snapshot.status === 'done') sorted.finished.unshift(snapshot)
    else sorted[isWaiting(snapshot) ? 'waiting' : 'active'].unshift(snapshot)
  }
  return sorted
}

/** The live Flows that this user may use. For a model and a matcher, any other one is not there */
export const listPermitted = ({
  registry,
  engine,
  session,
}: {
  registry: FlowRegistry
  engine: Pick<Engine, 'getSnapshots'>
  session: Session
}): ListedFlows =>
  sortFlows(
    engine
      .getSnapshots()
      .filter(({ intentId }) => registry.checkPermissions(intentId, session).allowed),
  )

export interface ConsentOptions {
  registry: FlowRegistry
  consequentialEvents: ConsequentialEvents
  /** The live Flows as they are now */
  getFlows: () => readonly FlowSnapshot[]
  seen: SeenRevisions
}

export type Consent = ReturnType<typeof createConsent>

/**
 * What the words of the user are a yes to: what has consequences only in a Flow that they had before them
 *
 * The end of a child Flow acts on the Flows above it, so the user has to have seen those too.
 */
export function createConsent({ registry, consequentialEvents, getFlows, seen }: ConsentOptions) {
  const find = (instanceId: string) => getFlows().find((flow) => flow.instanceId === instanceId)

  function wasFamilySeen({ instanceId, parentInstanceId, revision }: FlowSnapshot): boolean {
    if (seen.get(instanceId) !== revision) return false
    if (parentInstanceId === undefined) return true
    const parent = find(parentInstanceId)
    return parent !== undefined && wasFamilySeen(parent)
  }

  /**
   * The Flow for which an event may not be sent, or its Flow not be closed without one; undefined when it may
   *
   * That is another one than the event's own when a child Flow can take its place: it closes, and its
   * parent hears of a dismissal. `passed` are the Flows that were looked at before.
   */
  function findHeldBack(
    snapshot: FlowSnapshot,
    event?: UntypedEvent,
    passed: ReadonlySet<string> = new Set(),
  ): FlowSnapshot | undefined {
    if (consequentialEvents === 'always') return undefined
    const flows = { registry, get: find }
    const asked = { snapshot, event }
    if (consequentialEvents === 'never' || !wasFamilySeen(snapshot)) {
      return hasConsequences(flows, asked) ? snapshot : undefined
    }
    if (!mayStartChild(flows, asked)) return undefined
    // Which place the child takes is not known before it starts
    return findNotClosable(
      ({ displayMode }) => displayMode !== 'inline',
      new Set([...passed, snapshot.instanceId]),
    )
  }

  function findNotClosable(
    isMeant: (snapshot: FlowSnapshot) => boolean,
    passed: ReadonlySet<string> = new Set(),
  ): FlowSnapshot | undefined {
    for (const snapshot of getFlows()) {
      if (snapshot.status !== 'active' || !isMeant(snapshot)) continue
      if (passed.has(snapshot.instanceId)) continue
      const heldBack = findHeldBack(snapshot, undefined, passed)
      if (heldBack) return heldBack
    }
    return undefined
  }

  return {
    findHeldBack,

    /** Asks the same when the turn of a request comes, for the Flows as they are then */
    assertAllowed: (snapshot: FlowSnapshot, event?: UntypedEvent): void => {
      if (findHeldBack(snapshot, event)) throw outdated()
    },

    /** A Flow that may not close, although a new one would take its place */
    findHeldBackByOpening: (displayMode: DisplayMode, replaces?: string) =>
      findNotClosable(
        (other) =>
          other.instanceId === replaces ||
          (displayMode !== 'inline' && other.displayMode === displayMode),
      ),

    /** Whether an event would be held back, as far as that can be told without its payload */
    isOnlyForUser(snapshot: FlowSnapshot, type: string): boolean {
      const registration = registry.getRegistration(snapshot.intentId)
      if (!registration) return true
      const runsHandler = registration.handlers.has(type) && !registration.isReadOnly
      // A payload can decide what the machine does, but a handler runs whatever that holds
      if (!runsHandler && dependsOnPayload(registration, snapshot, type)) return false
      return findHeldBack(snapshot, { type }) !== undefined
    },
  }
}
