import type { DismissReason, DisplayMode } from '../index.ts'

/**
 * One Flow as a client keeps it or passes it on. Plain JSON
 *
 * It holds the props and the context, so it belongs to the user whose Flow it is.
 */
export interface FlowRecord {
  instanceId: string
  intentId: string
  flowVersion?: string
  /** Grows by 1 on every change that can be seen */
  revision: number
  /** The machine's persisted snapshot */
  machine: unknown
  props: Record<string, unknown>
  status: 'active' | 'done' | 'dismissed'
  displayMode: DisplayMode
  dismissable: boolean
  parentInstanceId?: string
  /** The child Flow that the machine's current state waits for */
  childInstanceId?: string
  dismissReason?: DismissReason
  /** What the hydrator's `instanceKey` said */
  instanceKey?: string
  /** How often the handler of each event has answered, by the event's type. Part of the idempotency key */
  answered: Record<string, number>
  /** The event whose handler was at work when this was written down, or had failed without saying what was done */
  unfinished?: string
  /** ISO 8601, as is the one below */
  openedAt: string
  updatedAt: string
}

/** 128 random bits as text. An instanceId is part of an idempotency key, so no two may ever be the same */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}
