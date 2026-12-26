import { FlowError, type FlowSnapshot } from '../../index.ts'
import type { EngineWatcher } from '../engine.ts'

/** What one request did to the Flows, for an answer that has to tell of it */
export interface RequestOutcome {
  /** Every change, in order */
  changes: readonly FlowSnapshot[]
  /** The Flows that it changed, as it left them, by instanceId. A closed one is among them */
  changed: ReadonlyMap<string, FlowSnapshot>
  /** Why it was refused or failed */
  error?: FlowError
  /** What failed in it besides, such as a child Flow that could not open */
  failure?: FlowError
}

/** Runs one request to the engine, and keeps what it did instead of throwing */
export async function follow(
  request: (watcher: EngineWatcher) => Promise<unknown>,
): Promise<RequestOutcome> {
  const changes: FlowSnapshot[] = []
  let failure: FlowError | undefined
  const watcher: EngineWatcher = {
    onChange: (snapshot) => changes.push(snapshot),
    onFailure: (error) => {
      failure ??= error
    },
  }
  let error: FlowError | undefined
  try {
    await request(watcher)
  } catch (thrown) {
    error = FlowError.from(thrown)
  }
  const changed = new Map(changes.map((snapshot) => [snapshot.instanceId, snapshot]))
  return { changes, changed, error, failure }
}

/** What the Flows an agent acted on leave the user with at the end of its turn */
export interface TurnOutcome {
  note: (snapshot: FlowSnapshot) => void
  /** Whether there is a Flow that it opened or changed, or one of the user's own that it closed */
  hasFlow: () => boolean
}

export function createTurnOutcome(): TurnOutcome {
  const opened = new Set<string>()
  const left = new Set<string>()
  return {
    note({ instanceId, revision, status, dismissReason }) {
      if (revision === 1) opened.add(instanceId)
      const isNothing =
        status === 'dismissed' && (opened.has(instanceId) || dismissReason === 'replaced')
      if (isNothing) left.delete(instanceId)
      else left.add(instanceId)
    },
    hasFlow: () => left.size > 0,
  }
}
