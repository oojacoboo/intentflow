import {
  applyPatch,
  canAccept,
  parseHandlerResult,
  restoreFromSnapshot,
  startMachine,
  type BareEvent,
  type FlowContext,
  type FlowDefinition,
  type FlowEvent,
  type FlowInternalEvent,
  type FlowProps,
  type FlowPropsInput,
  type FlowSnapshot,
  type FlowStateValue,
  type MachineState,
  type Session,
  type StateValue,
  type UntypedEvent,
} from '@intentflow/core'
import {
  createFlowClient,
  type FlowClient,
  type FlowRecord,
  type FlowRunner,
} from '@intentflow/core/runtime'
import * as z from 'zod'
import { createChildStandIns } from './child-flow.ts'

/** An internal event, or its name when it needs no payload */
type RaisedEvent<Flow extends FlowDefinition> =
  | FlowInternalEvent<Flow>
  | BareEvent<FlowInternalEvent<Flow>>

/** What an event handler may answer: an internal event to raise, changed props, or both */
export interface TestHandlerResult<Flow extends FlowDefinition = FlowDefinition> {
  event?: RaisedEvent<Flow>
  props?: Partial<FlowProps<Flow>>
}

/** Runs in place of the application's event handler; one that throws takes the event back */
export type TestHandler<
  Flow extends FlowDefinition = FlowDefinition,
  Event = FlowEvent<Flow> | FlowInternalEvent<Flow>,
> = (parameters: {
  event: Event
  props: FlowProps<Flow>
  context: FlowContext<Flow>
  state: FlowStateValue<Flow>
}) => TestHandlerResult<Flow> | void | Promise<TestHandlerResult<Flow> | void>

type ChildEventType<Type extends string> = string extends Type
  ? `done.${string}`
  : Extract<Type, `done.${string}`>

/** By client event, and by the `done.*` event of a child Flow */
export type TestHandlers<Flow extends FlowDefinition = FlowDefinition> = {
  [Type in FlowEvent<Flow>['type']]?: TestHandler<Flow, Extract<FlowEvent<Flow>, { type: Type }>>
} & {
  [Type in ChildEventType<FlowInternalEvent<Flow>['type']>]?: TestHandler<
    Flow,
    Extract<FlowInternalEvent<Flow>, { type: Type }>
  >
}

export interface TestFlowState<Flow extends FlowDefinition = FlowDefinition> {
  value: FlowStateValue<Flow>
  /** Merged into the context the machine starts with */
  context?: Partial<FlowContext<Flow>>
  output?: unknown
}

export interface TestFlowOptions<Flow extends FlowDefinition = FlowDefinition> {
  flow: Flow
  props: FlowPropsInput<Flow>
  handlers?: TestHandlers<Flow>
  /** Starts somewhere else than in the machine's initial state */
  state?: TestFlowState<Flow>
  /** Who the user is, for a Flow whose `permissions` ask for one. Nobody is signed in without it */
  session?: Session
}

export interface TestFlowClient<Flow extends FlowDefinition = FlowDefinition> extends FlowClient {
  /** The Flow that the test is about */
  readonly instanceId: string
  /**
   * Raises an internal event, as the end of a child Flow or the answer of a handler does
   *
   * A state that opens a child Flow has a stand-in for it here, which ends with `done.<state>`.
   */
  raise: (event: RaisedEvent<Flow>) => Promise<void>
}

/** Runs one Flow with the client of an application, and with the test's props and handlers */
export function createTestClient<Flow extends FlowDefinition>({
  flow,
  props,
  handlers = {},
  state,
  session,
}: TestFlowOptions<Flow>): TestFlowClient<Flow> {
  const { intentId } = flow
  const instanceId = `${intentId}#test`
  const initialProps = parseProps(flow, props as Record<string, unknown>)
  const machine = startAt(flow, initialProps, state as TestFlowState | undefined)
  let { events }: FlowDefinition = flow
  const own: FlowDefinition = {
    ...(flow as FlowDefinition),
    get events() {
      return events
    },
  }
  const standIns = createChildStandIns(own)

  const handlerOf = (type: string) => (handlers as Record<string, TestHandler | undefined>)[type]
  const runner: FlowRunner = {
    hydrate: async (request) => ({ props: request.intentId === intentId ? initialProps : {} }),
    handles: (id, type) => id === intentId && handlerOf(type) !== undefined,
    handle: async ({ event, props: current, context, state: value }) => {
      const answer = await handlerOf(event.type)?.({ event, props: current, context, state: value })
      return answer as Awaited<ReturnType<FlowRunner['handle']>>
    },
    isReadOnly: () => true,
  }
  const client = createFlowClient({
    registry: [own, ...[...standIns.values()].map((standIn) => standIn.flow)],
    runner,
    session,
    records: [createRecord(own, { instanceId, machine, props: initialProps })],
  })

  const find = (matches: (snapshot: FlowSnapshot) => boolean) =>
    client.getState().flows.find(matches)

  /** The child that the Flow waits for. It opens a moment after the state that names it */
  async function findChild(): Promise<FlowSnapshot | undefined> {
    // One that has ended stays for the handler of its end
    const child = find(
      ({ parentInstanceId, status }) => parentInstanceId === instanceId && status === 'active',
    )
    if (child || client.getState().status === 'idle') return child
    await nextChange(client)
    return findChild()
  }

  function assertAccepts(event: UntypedEvent): void {
    const snapshot = find((other) => other.instanceId === instanceId)
    if (!snapshot) throw new Error(`${intentId} is closed, so it does not accept ${event.type}`)
    if (canAccept(own, restoreFromSnapshot(own, snapshot), event)) return
    throw new Error(
      `${intentId} does not accept ${event.type} in the state ${JSON.stringify(snapshot.state)}`,
    )
  }

  return {
    ...client,
    instanceId,
    async raise(raised) {
      const event = readEvent(own, raised)
      assertAccepts(event)
      const ending = /^done\.(.+)$/.exec(event.type)?.[1]
      if (ending === undefined) {
        // It is taken as an event of the user, which is parsed before `send` returns
        events = withHidden(flow.events, event.type, flow.internalEvents[event.type])
        const sent = client.send(instanceId, event)
        ;({ events } = flow)
        await sent
        return
      }
      const child = await findChild()
      if (!child) throw new Error(`${intentId} has no child Flow open that could end`)
      if (ending === 'dismissed') {
        await client.dismiss(child.instanceId)
        return
      }
      standIns.get(child.intentId)?.endIn(ending)
      await client.send(child.instanceId, { type: 'END', output: event.output })
    },
  }
}

function createRecord(
  flow: FlowDefinition,
  {
    machine: { persisted, status },
    ...changes
  }: Pick<FlowRecord, 'instanceId' | 'props'> & { machine: MachineState },
): FlowRecord {
  const openedAt = new Date().toISOString()
  return {
    ...changes,
    intentId: flow.intentId,
    ...(flow.version !== undefined && { flowVersion: flow.version }),
    revision: 1,
    machine: persisted,
    status,
    displayMode: flow.meta.displayMode,
    dismissable: flow.meta.dismissable,
    answered: {},
    openedAt,
    updatedAt: openedAt,
  }
}

function nextChange(client: FlowClient): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = client.subscribe(() => {
      unsubscribe()
      resolve()
    })
  })
}

/** The events with one more that is found by its name but listed nowhere, such as in what the Flow accepts */
function withHidden(
  events: FlowDefinition['events'],
  type: string,
  // An event that only the machine knows has no schema
  schema: FlowDefinition['events'][string] = z.looseObject({}),
): FlowDefinition['events'] {
  return Object.defineProperty({ ...events }, type, { value: schema, enumerable: false })
}

function startAt(
  flow: FlowDefinition,
  props: Record<string, unknown>,
  state: TestFlowState | undefined,
): MachineState {
  const started = startMachine(flow, props)
  if (!state) return started
  return restoreFromSnapshot(flow, {
    state: state.value as StateValue,
    context: { ...started.context, ...(state.context as Record<string, unknown> | undefined) },
    output: state.output,
  })
}

function parseProps(flow: FlowDefinition, props: Record<string, unknown>): Record<string, unknown> {
  const result = applyPatch(flow.schema, {}, props)
  if (result.ok) return result.props
  const issues = result.issues.map(({ path, message }) => `${path}: ${message}`).join('; ')
  throw new Error(`The props do not fit the schema of ${flow.intentId}: ${issues}`)
}

/** Refuses what a handler could not raise either */
function readEvent(flow: FlowDefinition, raised: unknown): UntypedEvent {
  const result = parseHandlerResult(flow, { event: raised })
  if (!result.ok) throw new Error(`The test ${result.reason}`)
  if (!result.event) throw new Error('raise() needs an event')
  return result.event
}
