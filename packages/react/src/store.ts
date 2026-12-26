import type {
  ClarifyPayload,
  FlowDefinition,
  FlowErrorPayload,
  FlowSnapshot,
  UntypedEvent,
} from '@intentflow/core'
import type { ChatMessage, FlowClientState, ToolCall } from './client.ts'
import { predictSnapshot, type PredictedEvent } from './prediction.ts'

/** An event or dismissal on its way to one instance */
export interface InstanceAction {
  instanceId: string
  eventId: string
}

export type StoreAction =
  /** The user, or a sync, asked for something; it may still wait for earlier runs */
  | {
      type: 'runQueued'
      isUserAct: boolean
      action?: InstanceAction
      /** Set when the event's result is shown before the server answers */
      predicted?: UntypedEvent
      prompt?: { id: string; text: string }
    }
  /** A prompt goes to the server, and what is said from now on comes after it */
  | { type: 'promptStarted'; id: string }
  | { type: 'runFailed'; error: FlowErrorPayload }
  | {
      type: 'runEnded'
      isPrompt?: boolean
      action?: InstanceAction
      /** The tool calls that were made in it */
      toolCallIds?: ReadonlySet<string>
      /** The server neither acknowledged nor refused the action, so nobody can tell whether it arrived */
      isUnanswered?: boolean
    }
  | { type: 'flowReceived'; snapshot: FlowSnapshot; run: number }
  /** The server no longer has the instance, or this user may not see it any more */
  | { type: 'flowLost'; instanceId: string }
  /** `run` is the last one that was queued when the error came */
  | { type: 'errorReceived'; error: FlowErrorPayload; run: number }
  | { type: 'clarifyReceived'; clarify: ClarifyPayload }
  | { type: 'messageReceived'; id: string; role: 'user' | 'assistant'; text: string }
  | { type: 'toolCallReceived'; call: ToolCall }
  | { type: 'toolResultReceived'; id: string; result: unknown }

interface Instance {
  /** The newest snapshot the server sent */
  server: FlowSnapshot
  /** Oldest first */
  predicted: readonly PredictedEvent[]
  /** What the user sees: the server's snapshot with the predicted events applied */
  shown: FlowSnapshot
}

export interface StoreState {
  client: FlowClientState
  /** In arrival order */
  instances: ReadonlyMap<string, Instance>
  /** Last revision of each instance that is gone, so that a late snapshot cannot bring it back */
  endedRevisions: ReadonlyMap<string, number>
  /** The last run that was queued when each instance's error came; only a later one can clear it */
  errorRuns: ReadonlyMap<string, number>
  /** Pending events that are not to be sent, because the one they built on failed */
  droppedEventIds: ReadonlySet<string>
  /** Runs that are queued or under way */
  openRuns: number
  /** Those of them that are prompts */
  openPrompts: number
  /** The message ids of prompts that wait for the answer before them */
  waitingPrompts: ReadonlySet<string>
}

export type FlowDefinitions = ReadonlyMap<string, FlowDefinition>

export const initialStoreState: StoreState = {
  client: {
    flows: [],
    messages: [],
    toolCalls: [],
    status: 'idle',
    isAnswering: false,
    errors: {},
    pending: {},
  },
  instances: new Map(),
  endedRevisions: new Map(),
  errorRuns: new Map(),
  droppedEventIds: new Set(),
  openRuns: 0,
  openPrompts: 0,
  waitingPrompts: new Set(),
}

/** Returns the same `client` object when nothing a user could see has changed */
export function reduceStore(
  state: StoreState,
  action: StoreAction,
  definitions: FlowDefinitions,
): StoreState {
  switch (action.type) {
    case 'runQueued':
      return queueRun(state, action, definitions)
    case 'promptStarted': {
      const waitingPrompts = new Set(state.waitingPrompts)
      waitingPrompts.delete(action.id)
      return { ...state, waitingPrompts }
    }
    case 'runFailed':
      return withClient(state, { errors: { ...state.client.errors, '': action.error } })
    case 'runEnded':
      return endRun(state, action)
    case 'flowReceived':
      return receiveFlow(state, action.snapshot, action.run, definitions)
    case 'flowLost': {
      const instance = state.instances.get(action.instanceId)
      // The same revision may come back, for example when the user has signed in again
      return instance
        ? removeInstance(state, action.instanceId, instance.server.revision - 1)
        : state
    }
    case 'errorReceived':
      return receiveError(state, action.error, action.run)
    case 'clarifyReceived':
      return withClient(state, { clarification: action.clarify })
    case 'messageReceived':
      return receiveMessage(state, action)
    case 'toolCallReceived': {
      const { toolCalls } = state.client
      // A run that is repeated after a lost connection sends the same call again
      const others = toolCalls.filter(({ id }) => id !== action.call.id)
      return withClient(state, { toolCalls: [...others, action.call] })
    }
    case 'toolResultReceived':
      return receiveToolResult(state, action)
    default:
      return action satisfies never
  }
}

function queueRun(
  state: StoreState,
  { isUserAct, action, predicted, prompt }: Extract<StoreAction, { type: 'runQueued' }>,
  definitions: FlowDefinitions,
): StoreState {
  const { client } = state
  let next: StoreState = {
    ...state,
    openRuns: state.openRuns + 1,
    openPrompts: state.openPrompts + (prompt ? 1 : 0),
    ...(prompt && { waitingPrompts: new Set([...state.waitingPrompts, prompt.id]) }),
    client: {
      ...client,
      status: 'running',
      isAnswering: client.isAnswering || prompt !== undefined,
      errors: without(client.errors, ''),
      ...(isUserAct && { clarification: undefined }),
      ...(prompt && { messages: [...client.messages, { ...prompt, role: 'user' }] }),
    },
  }
  if (action) {
    const { instanceId, eventId } = action
    const eventIds = [...(client.pending[instanceId] ?? []), eventId]
    next = withClient(next, { pending: { ...client.pending, [instanceId]: eventIds } })
    const instance = next.instances.get(instanceId)
    if (predicted && instance) {
      const events = [...instance.predicted, { eventId, event: predicted }]
      next = withInstance(next, instance.server, events, definitions)
    }
  }
  return next
}

function endRun(
  state: StoreState,
  { isPrompt, action, isUnanswered, toolCallIds }: Extract<StoreAction, { type: 'runEnded' }>,
): StoreState {
  const openRuns = state.openRuns - 1
  const openPrompts = state.openPrompts - (isPrompt ? 1 : 0)
  let next: StoreState = { ...state, openRuns, openPrompts }
  if (openRuns === 0) next = withClient(next, { status: 'idle' })
  if (isPrompt && openPrompts === 0) next = withClient(next, { isAnswering: false })
  const isLeft = ({ id, status }: ToolCall) => status === 'running' && toolCallIds?.has(id) === true
  if (next.client.toolCalls.some(isLeft)) {
    const toolCalls = next.client.toolCalls.map((call) =>
      isLeft(call) ? { ...call, status: 'failed' as const } : call,
    )
    next = withClient(next, { toolCalls })
  }
  if (!action) return next

  const { instanceId, eventId } = action
  if (isUnanswered) next = rollBack(next, instanceId)
  if (next.droppedEventIds.has(eventId)) {
    const others = [...next.droppedEventIds].filter((droppedId) => droppedId !== eventId)
    next = { ...next, droppedEventIds: new Set(others) }
  }
  const eventIds = next.client.pending[instanceId]
  if (eventIds) {
    const remaining = eventIds.filter((pendingId) => pendingId !== eventId)
    const others = without(next.client.pending, instanceId)
    next = withClient(next, {
      pending: remaining.length > 0 ? { ...others, [instanceId]: remaining } : others,
    })
  }
  return next
}

function receiveFlow(
  state: StoreState,
  snapshot: FlowSnapshot,
  run: number,
  definitions: FlowDefinitions,
): StoreState {
  const { instanceId, revision, status, displayMode, ackEventIds = [] } = snapshot
  const held = state.instances.get(instanceId)
  const knownRevision = held?.server.revision ?? state.endedRevisions.get(instanceId) ?? -1
  const isNewer = revision > knownRevision

  if (status === 'dismissed') {
    return isNewer ? removeInstance(state, instanceId, revision) : state
  }
  if (!isNewer) {
    // A repeated event is answered with the current snapshot, which acknowledges it all the same
    const predicted = held?.predicted.filter(({ eventId }) => !ackEventIds.includes(eventId))
    return held && predicted && predicted.length < held.predicted.length
      ? withInstance(state, held.server, predicted, definitions)
      : state
  }

  const predicted = held?.predicted.filter(({ eventId }) => !ackEventIds.includes(eventId)) ?? []
  let next = withInstance(state, snapshot, predicted, definitions)
  if (!held && displayMode === 'inline') {
    next = addMessage(next, { id: instanceId, role: 'flow', instanceId })
  }
  const errorRun = next.errorRuns.get(instanceId)
  if (errorRun !== undefined && run > errorRun) {
    const errorRuns = new Map(next.errorRuns)
    errorRuns.delete(instanceId)
    next = { ...next, errorRuns }
    next = withClient(next, { errors: without(next.client.errors, instanceId) })
  }
  return next
}

function receiveError(state: StoreState, error: FlowErrorPayload, run: number): StoreState {
  const { instanceId, eventId } = error
  if (instanceId === undefined || !state.instances.has(instanceId)) {
    return withClient(state, { errors: { ...state.client.errors, '': error } })
  }
  const next: StoreState = {
    ...withClient(state, { errors: { ...state.client.errors, [instanceId]: error } }),
    errorRuns: new Map(state.errorRuns).set(instanceId, run),
  }
  const isPending =
    eventId !== undefined && state.client.pending[instanceId]?.includes(eventId) === true
  return isPending ? rollBack(next, instanceId) : next
}

function receiveMessage(
  state: StoreState,
  { id, role, text }: Extract<StoreAction, { type: 'messageReceived' }>,
): StoreState {
  const { messages } = state.client
  const index = messages.findIndex((message) => message.id === id)
  const existing = messages[index]
  if (!existing) {
    return text === '' ? state : addMessage(state, { id, role, text })
  }
  if (existing.role === 'flow' || existing.text === text) return state
  return withClient(state, { messages: messages.with(index, { ...existing, text }) })
}

/** Puts a message where the conversation is: before the prompts that nobody has answered yet */
function addMessage(state: StoreState, message: ChatMessage): StoreState {
  const { messages } = state.client
  const position = messages.findIndex(({ id }) => state.waitingPrompts.has(id))
  const end = position < 0 ? messages.length : position
  return withClient(state, { messages: messages.toSpliced(end, 0, message) })
}

function receiveToolResult(
  state: StoreState,
  { id, result }: Extract<StoreAction, { type: 'toolResultReceived' }>,
): StoreState {
  const { toolCalls } = state.client
  const index = toolCalls.findIndex((call) => call.id === id)
  const call = toolCalls[index]
  if (!call) return state
  const hasError = typeof result === 'object' && result !== null && 'error' in result
  const answered = { ...call, status: hasError ? 'failed' : 'done', result } as const
  return withClient(state, { toolCalls: toolCalls.with(index, answered) })
}

/**
 * Undoes every predicted event of the instance, and drops the events that still wait
 *
 * Actions are serial, so the one that failed was the oldest. The later ones were chosen by a user who
 * counted on it: "Confirm" must not go out when the payment method picked before it was refused.
 */
function rollBack(state: StoreState, instanceId: string): StoreState {
  const eventIds = state.client.pending[instanceId] ?? []
  const next = { ...state, droppedEventIds: new Set([...state.droppedEventIds, ...eventIds]) }
  const instance = state.instances.get(instanceId)
  if (!instance || instance.predicted.length === 0) return next
  return withInstance(next, instance.server, [], new Map())
}

function withInstance(
  state: StoreState,
  server: FlowSnapshot,
  predicted: readonly PredictedEvent[],
  definitions: FlowDefinitions,
): StoreState {
  const shown = predictSnapshot(definitions.get(server.intentId), server, predicted)
  const instances = new Map(state.instances).set(server.instanceId, { server, predicted, shown })
  return withClient({ ...state, instances }, { flows: shownFlows(instances) })
}

function removeInstance(state: StoreState, instanceId: string, revision: number): StoreState {
  const endedRevisions = new Map(state.endedRevisions).set(instanceId, revision)
  if (!state.instances.has(instanceId)) return { ...state, endedRevisions }

  const instances = new Map(state.instances)
  instances.delete(instanceId)
  const errorRuns = new Map(state.errorRuns)
  errorRuns.delete(instanceId)
  const { messages, errors, pending } = state.client
  return withClient(
    { ...state, instances, endedRevisions, errorRuns },
    {
      flows: shownFlows(instances),
      messages: messages.filter(
        (message) => message.role !== 'flow' || message.instanceId !== instanceId,
      ),
      errors: without(errors, instanceId),
      pending: without(pending, instanceId),
    },
  )
}

function shownFlows(instances: ReadonlyMap<string, Instance>): FlowSnapshot[] {
  return [...instances.values()].map(({ shown }) => shown)
}

function withClient(state: StoreState, changes: Partial<FlowClientState>): StoreState {
  return { ...state, client: { ...state.client, ...changes } }
}

function without<Value>(record: Record<string, Value>, key: string): Record<string, Value> {
  if (!Object.hasOwn(record, key)) return record
  const { [key]: _removed, ...others } = record
  return others
}

export interface FlowStore {
  getState: () => FlowClientState
  /** What the user sees of an instance, with its predicted events applied */
  getFlow: (instanceId: string) => FlowSnapshot | undefined
  /** Whether a queued event must not be sent, because the one it built on failed */
  isDropped: (action: InstanceAction) => boolean
  subscribe: (listener: () => void) => () => void
  dispatch: (action: StoreAction) => void
}

/** The state behind a FlowClient; calls its listeners once for each change a user could see */
export function createFlowStore(definitions: FlowDefinitions = new Map()): FlowStore {
  let state = initialStoreState
  // Replaced, never changed, so that a listener may subscribe or unsubscribe while others are called
  let listeners: ReadonlySet<() => void> = new Set()
  return {
    getState: () => state.client,
    getFlow: (instanceId) => state.instances.get(instanceId)?.shown,
    isDropped: ({ eventId }) => state.droppedEventIds.has(eventId),
    subscribe(listener) {
      // Wrapped, so that the same function can subscribe twice
      const notify = () => listener()
      listeners = new Set([...listeners, notify])
      return () => {
        listeners = new Set([...listeners].filter((other) => other !== notify))
      }
    },
    dispatch(action) {
      const previous = state.client
      state = reduceStore(state, action, definitions)
      if (state.client === previous) return
      for (const notify of listeners) {
        try {
          notify()
        } catch (error) {
          reportListenerError(error)
        }
      }
    },
  }
}

/** Lets the application's error handling see it, without failing the run or the listeners that follow */
function reportListenerError(error: unknown): void {
  // Not every runtime has it
  if (typeof reportError === 'function') reportError(error)
  else {
    queueMicrotask(() => {
      throw error
    })
  }
}
