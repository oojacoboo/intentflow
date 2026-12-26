import type { DismissReason, DisplayMode, FlowErrorPayload } from '@intentflow/core'

/** A client event that has changed an instance */
export interface ProcessedEvent {
  eventId: string
  /** The one that taking the event, or what it did elsewhere, led to */
  revision: number
  /** The one that its handler, or a child Flow it started, led to, when nothing else came in between */
  lastRevision?: number
  /** Set when its handler failed */
  error?: FlowErrorPayload
  /** It was sent to another instance, such as a child Flow, whose end then changed this one */
  isIndirect?: true
}

/** One Flow instance as it is stored. Plain JSON */
export interface InstanceRecord {
  instanceId: string
  intentId: string
  flowVersion?: string
  threadId: string
  /** The session's userId when the instance started; absent for an anonymous session */
  ownerId?: string
  /** Grows by 1 on every change a client can see */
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
  /** The last client events that changed it, oldest first, so that a repeated one is not applied again */
  processedEvents: ProcessedEvent[]
  /** ISO 8601, as are the two below */
  createdAt: string
  updatedAt: string
  expiresAt: string
}

/** Where Flow instances live between requests */
export interface InstanceStore {
  /** May still return an expired record; the Flow server refuses it */
  get(instanceId: string): Promise<InstanceRecord | undefined>
  create(record: InstanceRecord): Promise<void>
  /**
   * Replaces the record only while the stored one has the expected revision; false when it has not
   *
   * The check and the write must be one atomic step.
   */
  update(record: InstanceRecord, expectedRevision: number): Promise<boolean>
  listByThread(threadId: string): Promise<InstanceRecord[]>
  delete(instanceId: string): Promise<void>
}

const sweepInterval = 60_000

/** Keeps instances in this process; they are lost when it stops and not shared with another one */
export function createMemoryStore({ now = Date.now }: { now?: () => number } = {}): InstanceStore {
  const records = new Map<string, InstanceRecord>()
  let sweptAt = now()

  function read(instanceId: string): InstanceRecord | undefined {
    const record = records.get(instanceId)
    if (!record || Date.parse(record.expiresAt) > now()) return record
    records.delete(instanceId)
    return undefined
  }

  return {
    async get(instanceId) {
      return structuredClone(read(instanceId))
    },
    async create(record) {
      if (now() - sweptAt >= sweepInterval) {
        sweptAt = now()
        for (const instanceId of records.keys()) read(instanceId)
      }
      if (read(record.instanceId)) throw new Error(`Instance ${record.instanceId} already exists`)
      records.set(record.instanceId, structuredClone(record))
    },
    async update(record, expectedRevision) {
      if (read(record.instanceId)?.revision !== expectedRevision) return false
      records.set(record.instanceId, structuredClone(record))
      return true
    },
    async listByThread(threadId) {
      return [...records.keys()]
        .map(read)
        .filter((record) => record !== undefined && record.threadId === threadId)
        .map((record) => structuredClone(record) as InstanceRecord)
    },
    async delete(instanceId) {
      records.delete(instanceId)
    },
  }
}
