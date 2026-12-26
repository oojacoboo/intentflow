import {
  acceptedEvents,
  applyEvent,
  applyPatch,
  FlowError,
  parseClientEvent,
  parseHandlerResult,
  restoreFromSnapshot,
  SNAPSHOT_VERSION,
  startMachine,
  stateMeta,
  type BareEvent,
  type ErrorCode,
  type FlowContext,
  type FlowDefinition,
  type FlowEvent,
  type FlowInternalEvent,
  type FlowProps,
  type FlowPropsInput,
  type FlowSnapshot,
  type FlowStateValue,
  type MachineState,
  type StateValue,
  type UntypedEvent,
} from '@intentflow/core'
import type { FlowClient, FlowTransport, TransportOutput } from '../client.ts'
import { createFlowClient } from '../flow-client.ts'

/** An internal event, or its name when it needs no payload */
type RaisedEvent<Flow extends FlowDefinition> =
  | FlowInternalEvent<Flow>
  | BareEvent<FlowInternalEvent<Flow>>

/** What a server handler may answer: an internal event to raise, changed props, or both */
export interface TestHandlerResult<Flow extends FlowDefinition = FlowDefinition> {
  event?: RaisedEvent<Flow>
  props?: Partial<FlowProps<Flow>>
}

/** Plays the server's part after the machine accepted an event; one that throws rolls the event back */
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
  /**
   * Shows the result of an event before it is answered. Defaults to false
   *
   * Set it when the application gives this Flow's definition to `createAgUiClient` as one of its `flows`.
   */
  predict?: boolean
}

export interface TestFlowClient<Flow extends FlowDefinition = FlowDefinition> extends FlowClient {
  /** The one instance this client holds */
  readonly instanceId: string
  /** Raises an internal event, as the server does when a child Flow ends or its own data changes */
  raise: (event: RaisedEvent<Flow>) => Promise<void>
}

interface Instance {
  machine: MachineState
  props: Record<string, unknown>
}

/** A FlowClient that runs one Flow in memory, with handlers in place of the server's */
export function createTestClient<Flow extends FlowDefinition>({
  flow,
  props,
  handlers = {},
  state,
  predict = false,
}: TestFlowOptions<Flow>): TestFlowClient<Flow> {
  const instanceId = `${flow.intentId}#test`
  const initialProps = patchProps(flow, {}, props as Record<string, unknown>)
  let instance: Instance = {
    machine: startAt(flow, initialProps, state as TestFlowState | undefined),
    props: initialProps,
  }
  let revision = 1
  let isDismissed = false
  const acknowledged: string[] = []

  function currentSnapshot(): FlowSnapshot {
    const { machine, props: currentProps } = instance
    const { followUp } = stateMeta<FlowDefinition>(flow, machine, currentProps)
    return {
      v: SNAPSHOT_VERSION,
      instanceId,
      intentId: flow.intentId,
      title: flow.meta.title,
      ...(flow.version !== undefined && { flowVersion: flow.version }),
      revision,
      status: isDismissed ? 'dismissed' : machine.status,
      state: machine.value,
      context: machine.context,
      tags: machine.tags,
      events: acceptedEvents(flow, machine),
      props: currentProps,
      ...(machine.output !== undefined && { output: machine.output }),
      displayMode: flow.meta.displayMode,
      dismissable: flow.meta.dismissable,
      ...(followUp && { followUp }),
      ...(isDismissed && {
        dismissReason: machine.status === 'done' ? 'completed' : 'cancelled',
      }),
      ackEventIds: [...acknowledged],
      updatedAt: new Date().toISOString(),
    }
  }

  type Receive = (output: TransportOutput) => void

  function change(next: Partial<Instance>, receive: Receive) {
    instance = { ...instance, ...next }
    revision += 1
    receive({ type: 'flow', snapshot: currentSnapshot() })
  }

  async function runHandler(event: UntypedEvent, receive: Receive) {
    const handler = (handlers as Record<string, TestHandler | undefined>)[event.type]
    if (!handler) return
    const { machine, props: currentProps } = instance
    const returned: unknown = await handler({
      event,
      props: currentProps,
      context: machine.context,
      state: machine.value,
    })
    const result = readResult(flow, returned, `The handler of ${event.type}`)
    const next = { ...instance }
    if (result.event) {
      next.machine = applyInternalEvent(flow, instance.machine, result.event, event.type)
    }
    if (result.props) next.props = patchProps(flow, currentProps, result.props)
    change(next, receive)
  }

  async function handleEvent(sent: UntypedEvent, eventId: string, receive: Receive) {
    const refuse = (code: ErrorCode, message: string, details?: Record<string, unknown>) => {
      const error = new FlowError(code, message, { instanceId, eventId, details })
      receive({ type: 'error', error: error.toPayload() })
    }
    const parsed = parseClientEvent<FlowDefinition>(flow, sent)
    if (!parsed.ok) {
      if (parsed.code === 'INVALID_EVENT') refuse(parsed.code, 'This is not possible here.')
      else {
        const { issues } = parsed
        refuse(parsed.code, 'Some of the details are missing or not valid.', { issues })
      }
      return
    }
    const { event } = parsed
    const before = instance
    const step = applyEvent(flow, before.machine, event)
    if (!step.changed) {
      refuse('INVALID_TRANSITION', 'This is not possible right now.')
      return
    }
    acknowledged.push(eventId)
    change({ machine: step.state }, receive)
    try {
      await runHandler(event, receive)
    } catch (error) {
      change(before, receive)
      receive({ type: 'error', error: toHandlerError(error, instanceId, eventId) })
    }
  }

  function dismiss(eventId: string, receive: Receive) {
    if (instance.machine.status === 'active' && !flow.meta.dismissable) {
      const message = 'This cannot be closed before it is finished.'
      const error = new FlowError('INVALID_EVENT', message, { instanceId, eventId })
      receive({ type: 'error', error: error.toPayload() })
      return
    }
    isDismissed = true
    acknowledged.push(eventId)
    change({}, receive)
  }

  const transport: FlowTransport = async (request, receive) => {
    switch (request.type) {
      case 'event':
        await handleEvent(request.event, request.eventId, receive)
        return
      case 'dismiss':
        dismiss(request.eventId, receive)
        return
      case 'sync':
        receive({ type: 'flow', snapshot: currentSnapshot() })
        return
      case 'invoke': {
        const message = `The test client runs only ${flow.intentId}, not ${request.intentId}.`
        const error = new FlowError('FLOW_NOT_FOUND', message, { eventId: request.eventId })
        receive({ type: 'error', error: error.toPayload() })
        return
      }
      case 'prompt':
        // There is no matcher to answer it
        return
    }
  }

  const { client, receive } = createFlowClient(transport, {
    flows: predict ? [flow] : undefined,
    snapshots: [currentSnapshot()],
  })
  return {
    ...client,
    instanceId,
    async raise(raised) {
      const { event } = readResult(flow, { event: raised }, 'The test')
      if (!event) throw new TestSetupError('raise() needs an event')
      change({ machine: applyInternalEvent(flow, instance.machine, event) }, receive)
      await runHandler(event, receive)
    },
  }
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

function patchProps(
  flow: FlowDefinition,
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result = applyPatch(flow.schema, current, patch)
  if (!result.ok) {
    const issues = result.issues.map(({ path, message }) => `${path}: ${message}`).join('; ')
    throw new TestSetupError(`The props do not fit the schema of ${flow.intentId}: ${issues}`)
  }
  return result.props
}

/** Refuses what the server's engine refuses in the result of a handler */
function readResult(flow: FlowDefinition, returned: unknown, source: string) {
  const result = parseHandlerResult(flow, returned)
  if (!result.ok) throw new TestSetupError(`${source} ${result.reason}`)
  return result
}

function applyInternalEvent(
  flow: FlowDefinition,
  machine: MachineState,
  event: UntypedEvent,
  handledType?: string,
): MachineState {
  const step = applyEvent(flow, machine, event)
  if (!step.changed) {
    const state = JSON.stringify(machine.value)
    throw new TestSetupError(
      `${flow.intentId} does not accept ${event.type} in the state ${state}.${describeSource(handledType)}`,
    )
  }
  return step.state
}

const describeSource = (handledType: string | undefined) =>
  handledType === undefined ? '' : ` The handler of ${handledType} returned it.`

/** A mistake in the test itself, which no real server would answer with */
class TestSetupError extends Error {
  override readonly name = 'TestSetupError'
}

function toHandlerError(error: unknown, instanceId: string, eventId: string) {
  const action = { instanceId, eventId }
  if (error instanceof TestSetupError) {
    console.error(error)
    return new FlowError('INTERNAL_ERROR', error.message, action).toPayload()
  }
  if (error instanceof FlowError) return { ...error.toPayload(), ...action }
  const message = 'Something went wrong. Please try again.'
  return new FlowError('MUTATION_FAILED', message, action).toPayload()
}
