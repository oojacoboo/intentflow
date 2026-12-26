import type { FlowSnapshot } from '@intentflow/core'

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
