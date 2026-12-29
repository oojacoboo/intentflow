import {
  acceptedEvents,
  FlowError,
  restoreMachine,
  SNAPSHOT_VERSION,
  stateMeta,
  type FlowDefinition,
  type FlowSnapshot,
  type MachineState,
} from '../index.ts'
import type { FlowRecord } from './records.ts'

export interface InstancesOptions {
  getFlow: (intentId: string) => FlowDefinition | undefined
  now: () => number
}

export type Instances = ReturnType<typeof createInstances>

/** Keeps the live Flows of one user, in the order of the feed. A record is never changed, only replaced */
export function createInstances({ getFlow, now }: InstancesOptions) {
  let records: readonly FlowRecord[] = []
  const snapshots = new WeakMap<FlowRecord, FlowSnapshot>()

  const find = (instanceId: string | undefined): FlowRecord | undefined =>
    records.find((record) => record.instanceId === instanceId)

  function flowOf({ intentId, instanceId }: FlowRecord): FlowDefinition {
    const flow = getFlow(intentId)
    if (flow) return flow
    throw new FlowError('FLOW_NOT_FOUND', 'This is no longer available.', { instanceId })
  }

  /** One of another version than its definition may hold what this definition knows nothing of */
  function assertVersion(record: FlowRecord): void {
    const { version } = flowOf(record)
    if (version === undefined || version === record.flowVersion) return
    const found = record.flowVersion === undefined ? 'no version' : `version ${record.flowVersion}`
    throw new Error(`it has ${found}, and its definition version ${version}`)
  }

  const stateOf = (record: FlowRecord): MachineState =>
    restoreMachine(flowOf(record), record.machine)

  /** The same object for the same record */
  function snapshotOf(record: FlowRecord): FlowSnapshot {
    const known = snapshots.get(record)
    if (known) return known
    const flow = flowOf(record)
    const state = stateOf(record)
    const recordId = flow.about?.id({ props: record.props, context: state.context })
    const { followUp } = state.status === 'done' ? stateMeta(flow, state, record.props) : {}
    const snapshot: FlowSnapshot = {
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
      ...(flow.meta.collapseOn !== 'same-flow' && { collapseOn: flow.meta.collapseOn }),
      ...(flow.about && recordId && { about: { record: flow.about.record, id: recordId } }),
      ...(record.parentInstanceId !== undefined && { parentInstanceId: record.parentInstanceId }),
      ...(followUp && { followUp }),
      ...(record.dismissReason !== undefined && { dismissReason: record.dismissReason }),
      updatedAt: record.updatedAt,
    }
    snapshots.set(record, snapshot)
    return snapshot
  }

  /** The Flow and those it was started by, nearest first */
  function lineage(record: FlowRecord): FlowRecord[] {
    const parent = find(record.parentInstanceId)
    return parent ? [record, ...lineage(parent)] : [record]
  }

  return {
    list: () => records,
    find,
    flowOf,
    stateOf,
    snapshotOf,
    lineage,

    /** Puts a Flow at the end of the feed; throws when its definition cannot read it */
    add(record: FlowRecord): void {
      assertVersion(record)
      snapshotOf(record)
      records = [...records, record]
    },

    /** Changes a Flow where it stands, or takes one out that is dismissed */
    change(record: FlowRecord, changes: Partial<FlowRecord>): FlowRecord {
      const next: FlowRecord = {
        ...record,
        ...changes,
        revision: record.revision + 1,
        updatedAt: new Date(now()).toISOString(),
      }
      // Built first, so that one that cannot be shown leaves nothing changed
      snapshotOf(next)
      records = records.flatMap((other) => {
        if (other.instanceId !== next.instanceId) return [other]
        return next.status === 'dismissed' ? [] : [next]
      })
      return next
    },

    clear(): void {
      records = []
    },

    /** Moves a Flow to the end of the feed, with those that it started */
    moveToEnd({ instanceId }: FlowRecord): void {
      const isWithin = (record: FlowRecord) =>
        lineage(record).some((other) => other.instanceId === instanceId)
      records = [...records.filter((record) => !isWithin(record)), ...records.filter(isWithin)]
    },
  }
}
