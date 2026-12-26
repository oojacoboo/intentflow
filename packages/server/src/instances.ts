import {
  acceptedEvents,
  FlowError,
  restoreMachine,
  SNAPSHOT_VERSION,
  stateMeta,
  type FlowSnapshot,
  type MachineState,
  type Session,
  type StateValue,
} from '@intentflow/core'
import type { FlowRegistry, RegisteredFlow } from './registry.ts'
import type { InstanceRecord, InstanceStore } from './store.ts'

/** Who asks. Without a threadId, only the owner is checked */
export interface Caller {
  session: Session
  threadId?: string
}

export interface Change {
  record: InstanceRecord
  snapshot: FlowSnapshot
  /** False when there was nothing to change */
  changed: boolean
}

export interface InstancesOptions {
  registry: FlowRegistry
  store: InstanceStore
  ttl: number
  now: () => number
}

/** Reads and changes stored instances: ownership, expiry, compare-and-set and the wire form */
export type Instances = ReturnType<typeof createInstances>

export function createInstances({ registry, store, ttl, now }: InstancesOptions) {
  const isExpired = ({ expiresAt }: InstanceRecord) => Date.parse(expiresAt) <= now()
  const timestamp = () => new Date(now()).toISOString()
  const expiry = () => new Date(now() + ttl).toISOString()

  /** Any instance, for the server's own use */
  async function read(instanceId: string | undefined): Promise<InstanceRecord | undefined> {
    const record = instanceId === undefined ? undefined : await store.get(instanceId)
    return record && !isExpired(record) ? record : undefined
  }

  /** The caller's instance. One that belongs to somebody else is as unknown as one that never was */
  async function find(instanceId: string, caller: Caller): Promise<InstanceRecord> {
    const record = await store.get(instanceId)
    if (!record || !owns(caller, record)) {
      throw new FlowError('INSTANCE_NOT_FOUND', 'This is no longer available.', { instanceId })
    }
    if (isExpired(record)) {
      throw new FlowError('INSTANCE_EXPIRED', 'This has expired. Please start again.', {
        instanceId,
      })
    }
    return record
  }

  /** The caller's instances in a thread, oldest first */
  async function list(caller: Caller & { threadId: string }): Promise<InstanceRecord[]> {
    const records = await store.listByThread(caller.threadId)
    return records
      .filter((record) => owns(caller, record) && !isExpired(record))
      .toSorted((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt))
  }

  function registrationOf({ intentId, instanceId }: InstanceRecord): RegisteredFlow {
    const registration = registry.getRegistration(intentId)
    if (!registration) {
      throw new FlowError('FLOW_NOT_FOUND', 'This is no longer available.', { instanceId })
    }
    return registration
  }

  function stateOf(record: InstanceRecord): MachineState {
    return restoreMachine(registrationOf(record).flow, record.machine)
  }

  function snapshotOf(record: InstanceRecord): FlowSnapshot {
    const { flow } = registrationOf(record)
    const state = stateOf(record)
    const { followUp } = state.status === 'done' ? stateMeta(flow, state, record.props) : {}
    return {
      v: SNAPSHOT_VERSION,
      instanceId: record.instanceId,
      intentId: record.intentId,
      title: flow.meta.title,
      ...(record.flowVersion !== undefined && { flowVersion: record.flowVersion }),
      revision: record.revision,
      status: record.status,
      state: state.value,
      context: state.context,
      tags: state.tags,
      events: record.status === 'active' ? acceptedEvents(flow, state) : [],
      props: structuredClone(record.props),
      ...(state.output !== undefined && { output: state.output }),
      displayMode: record.displayMode,
      dismissable: record.dismissable,
      ...(record.parentInstanceId !== undefined && { parentInstanceId: record.parentInstanceId }),
      ...(followUp && { followUp }),
      ...(record.dismissReason !== undefined && { dismissReason: record.dismissReason }),
      ...acknowledged(record),
      updatedAt: record.updatedAt,
    }
  }

  /** An ended instance without anything it holds: for who may not see that, or when it cannot be read */
  function endOnlySnapshotOf(record: InstanceRecord): FlowSnapshot {
    const { instanceId, intentId, flowVersion, parentInstanceId, dismissReason } = record
    const { value } = (record.machine ?? {}) as { value?: StateValue }
    return {
      v: SNAPSHOT_VERSION,
      instanceId,
      intentId,
      title: registry.getFlow(intentId)?.meta.title ?? intentId,
      ...(flowVersion !== undefined && { flowVersion }),
      revision: record.revision,
      status: record.status,
      state: value ?? {},
      context: {},
      tags: [],
      events: [],
      props: {},
      displayMode: record.displayMode,
      dismissable: record.dismissable,
      ...(parentInstanceId !== undefined && { parentInstanceId }),
      ...(dismissReason !== undefined && { dismissReason }),
      ...acknowledged(record),
      updatedAt: record.updatedAt,
    }
  }

  /** The fault that keeps the current definitions from reading an instance, if there is one */
  function faultOf(record: InstanceRecord): FlowError | undefined {
    try {
      snapshotOf(record)
      return undefined
    } catch (error) {
      return FlowError.from(error)
    }
  }

  async function create(
    fields: Omit<InstanceRecord, 'revision' | 'createdAt' | 'updatedAt' | 'expiresAt'>,
  ): Promise<Change> {
    const createdAt = timestamp()
    const record: InstanceRecord = {
      ...fields,
      revision: 1,
      createdAt,
      updatedAt: createdAt,
      expiresAt: expiry(),
    }
    const snapshot = snapshotOf(record)
    await store.create(record)
    return { record, snapshot, changed: true }
  }

  /**
   * Applies `edit` to an instance and saves it, once more on the stored record when another process was faster
   *
   * `edit` returns undefined to leave the record as it is, and throws to refuse. It may run twice.
   */
  async function change(
    record: InstanceRecord,
    edit: (current: InstanceRecord) => InstanceRecord | undefined,
    toSnapshot = snapshotOf,
  ): Promise<Change> {
    let current = record
    for (const isLastAttempt of [false, true]) {
      const edited = edit(current)
      if (!edited) return { record: current, snapshot: toSnapshot(current), changed: false }
      const next: InstanceRecord = {
        ...edited,
        revision: current.revision + 1,
        updatedAt: timestamp(),
        expiresAt: expiry(),
      }
      // Built before saving, so a snapshot that cannot be built leaves nothing changed
      const snapshot = toSnapshot(next)
      // oxlint-disable-next-line no-await-in-loop
      if (await store.update(next, current.revision)) {
        return { record: next, snapshot, changed: true }
      }
      if (isLastAttempt) break
      // oxlint-disable-next-line no-await-in-loop
      const stored = await read(record.instanceId)
      if (!stored) break
      current = stored
    }
    throw new FlowError('STATE_CONFLICT', 'This changed in the meantime. Please try again.', {
      instanceId: record.instanceId,
    })
  }

  /** The instance and those it was started by, nearest first */
  async function lineage(record: InstanceRecord): Promise<InstanceRecord[]> {
    const parent = await read(record.parentInstanceId)
    return parent ? [record, ...(await lineage(parent))] : [record]
  }

  /** The child an instance waits for, the one that child waits for, and so on */
  async function awaited(record: InstanceRecord): Promise<InstanceRecord[]> {
    const child = await read(record.childInstanceId)
    return child ? [child, ...(await awaited(child))] : []
  }

  /** Keeps the instances above and below one alive while the user works in it */
  async function keepFamily(record: InstanceRecord): Promise<void> {
    const [, ...parents] = await lineage(record)
    const family = [...parents, ...(await awaited(record))]
    await Promise.all(
      // No client can see this, so the revision stays; losing the race means it was changed anyway
      family.map((member) => store.update({ ...member, expiresAt: expiry() }, member.revision)),
    )
  }

  return {
    read,
    find,
    list,
    lineage,
    registrationOf,
    stateOf,
    snapshotOf,
    endOnlySnapshotOf,
    faultOf,
    create,
    change,
    keepFamily,
  }
}

function owns({ session, threadId }: Caller, record: InstanceRecord): boolean {
  return (
    (threadId === undefined || record.threadId === threadId) &&
    (record.ownerId === undefined || record.ownerId === session.userId)
  )
}

/** An event whose handler failed was undone, and one sent to another instance is acknowledged there */
function acknowledged({ processedEvents }: InstanceRecord): Pick<FlowSnapshot, 'ackEventIds'> {
  const applied = processedEvents
    .filter(({ error, isIndirect }) => !error && !isIndirect)
    .map(({ eventId }) => eventId)
  return applied.length > 0 ? { ackEventIds: applied } : {}
}
