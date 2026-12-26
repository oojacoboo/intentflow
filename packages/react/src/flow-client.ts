import {
  clarifyPayloadSchema,
  FlowError,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  parseClientEvent,
  toIssues,
  type ClientMessage,
  type FlowDefinition,
  type FlowErrorPayload,
  type FlowSnapshot,
  type SeenInstance,
  type UntypedEvent,
} from '@intentflow/core'
import type { FlowClient, FlowTransport, TransportOutput, TransportRequest } from './client.ts'
import { warnInDevelopment } from './development.ts'
import { predictAcceptance } from './prediction.ts'
import { createFlowStore, type InstanceAction } from './store.ts'

export interface FlowClientOptions {
  /** Definitions of the Flows whose events should show their result before the server answers */
  flows?: readonly FlowDefinition[]
  /** Instances that are already live */
  snapshots?: readonly FlowSnapshot[]
}

export interface ConnectedFlowClient {
  client: FlowClient
  /** Takes what the server sends without being asked */
  receive: (output: TransportOutput) => void
}

interface Run {
  /** Runs are numbered in the order they were asked for */
  number: number
  /** What its answer said the server's agent did */
  toolCallIds: Set<string>
  /** Not set for what the server sends without being asked */
  request?: TransportRequest
  action?: InstanceAction
}

/** What the server said in one run */
interface Answer {
  /** It has the event or dismissal */
  isAcknowledged: boolean
  isRefused: boolean
  hasErrors: boolean
  /** Something in it did not validate */
  isUnreadable: boolean
  instanceIds: Set<string>
}

/** A prompt that has not been answered to its end */
interface OpenPrompt {
  controller: AbortController
  /** Resolves when nothing of it is under way any more */
  ended: Promise<unknown>
  isSent: boolean
}

/** A FlowClient over any transport */
export function createFlowClient(
  transport: FlowTransport,
  { flows = [], snapshots = [] }: FlowClientOptions = {},
): ConnectedFlowClient {
  const definitions = new Map(flows.map((flow) => [flow.intentId, flow]))
  const store = createFlowStore(definitions)
  // Actions do not wait for an answer in words, which can take minutes
  let lastAction: Promise<unknown> = Promise.resolve()
  let lastPrompt: Promise<unknown> = Promise.resolve()
  /** Oldest first */
  const openPrompts = new Set<OpenPrompt>()
  /** The eventIds of what the user did and the server has not answered to its end, oldest first */
  const openEventIds = new Set<string>()
  let lastRun = 0
  /** The last run with which the user went on to something else */
  let lastTopic = 0

  /** Validates what the server sent, puts it in the store and notes it in the run's answer */
  function accept(output: TransportOutput, run: Run, answer: Answer): void {
    switch (output.type) {
      case 'message':
        store.dispatch({ ...output, type: 'messageReceived' })
        return
      case 'toolCall': {
        const { id, name, input } = output
        run.toolCallIds.add(id)
        const messageId = run.request?.type === 'prompt' ? run.request.messageId : undefined
        store.dispatch({
          type: 'toolCallReceived',
          call: { id, name, input, status: 'running', ...(messageId && { messageId }) },
        })
        return
      }
      case 'toolResult':
        store.dispatch({ ...output, type: 'toolResultReceived' })
        return
      case 'flow': {
        const { data: snapshot, error } = flowSnapshotSchema.safeParse(output.snapshot)
        if (!snapshot) {
          reportUnreadable('a Flow snapshot', error, answer)
          return
        }
        answer.instanceIds.add(snapshot.instanceId)
        if (run.action && snapshot.ackEventIds?.includes(run.action.eventId)) {
          answer.isAcknowledged = true
        }
        store.dispatch({ type: 'flowReceived', snapshot, run: run.number })
        return
      }
      case 'clarify': {
        const { data: clarify, error } = clarifyPayloadSchema.safeParse(output.clarify)
        if (!clarify) reportUnreadable('a clarification', error, answer)
        // Clicking in a Flow while a question is on its way does not answer it
        else if (run.number >= lastTopic) store.dispatch({ type: 'clarifyReceived', clarify })
        return
      }
      case 'error': {
        const { data: payload, error } = flowErrorPayloadSchema.safeParse(output.error)
        if (payload) acceptError(payload, run, answer)
        else reportUnreadable('an error', error, answer)
        return
      }
      default:
        output satisfies never
    }
  }

  function acceptError(error: FlowErrorPayload, { request, action }: Run, answer: Answer): void {
    answer.hasErrors = true
    const isAnswer = action !== undefined && error.eventId === action.eventId
    if (isAnswer) answer.isRefused = true
    const instanceId = error.instanceId ?? (isAnswer ? action.instanceId : undefined)

    // Once the event is acknowledged the instance exists, whatever its handler could not find
    const isLost =
      action !== undefined &&
      instanceId === action.instanceId &&
      !answer.isAcknowledged &&
      (error.code === 'INSTANCE_NOT_FOUND' || error.code === 'INSTANCE_EXPIRED')
    if (isLost) store.dispatch({ type: 'flowLost', instanceId })
    // Nothing is left to dismiss, which is what the user wanted
    if (isLost && request?.type === 'dismiss') return
    store.dispatch({ type: 'errorReceived', error: { ...error, instanceId }, run: lastRun })
  }

  /** Tells the application, because the user would otherwise see nothing happen */
  function reportUnreadable(
    subject: string,
    error: Parameters<typeof toIssues>[0],
    answer: Answer,
  ): void {
    answer.isUnreadable = true
    warnInDevelopment(`Ignored ${subject} that is not valid`, error)
    const failure = new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
      details: { issues: toIssues(error) },
      cause: `The server sent ${subject} that is not valid`,
    })
    store.dispatch({
      type: 'errorReceived',
      error: failure.toPayload({ debug: true }),
      run: lastRun,
    })
  }

  /** Asks for every live instance and removes the others */
  async function synchronize(run: Run): Promise<Answer> {
    const held = store.getState().flows.map(({ instanceId }) => instanceId)
    const answer = createAnswer()
    const outcome = await transport({ type: 'sync' }, (output) => accept(output, run, answer))
    // Only a whole answer proves that an instance is missing from it
    if (outcome?.isCancelled || answer.hasErrors || answer.isUnreadable) return answer
    for (const instanceId of held) {
      if (!answer.instanceIds.has(instanceId)) store.dispatch({ type: 'flowLost', instanceId })
    }
    return answer
  }

  /**
   * Replaces the client's guess with the server's state after a run that broke off
   *
   * An event that did arrive is sent again: the server applies an eventId only once, and answers the
   * repeated one when the handler that was still at work has finished.
   */
  async function recover(run: Run & { request: TransportRequest }, answer: Answer): Promise<void> {
    if (run.request.type === 'sync') return
    if (!answer.isAcknowledged) {
      answer.isAcknowledged = (await synchronize(run)).isAcknowledged
      if (!answer.isAcknowledged) return
    }
    const repeated = createAnswer()
    await transport(run.request, (output) => accept(output, run, repeated))
    await synchronize(run)
  }

  async function carryOut(
    run: Run & { request: TransportRequest },
    signal?: AbortSignal,
  ): Promise<boolean> {
    const { request, action, toolCallIds } = run
    const answer = createAnswer()
    // While it waited, the instance may have gone, or an event this one built on may have failed
    const isObsolete =
      signal?.aborted ||
      (action !== undefined &&
        (!store.getFlow(action.instanceId) ||
          (request.type === 'event' && store.isDropped(action))))
    let hasFailed = false
    try {
      if (isObsolete) return false
      if (request.type === 'sync') await synchronize(run)
      else await transport(request, (output) => accept(output, run, answer), signal)
    } catch (error) {
      hasFailed = true
      if (signal?.aborted) return false
      store.dispatch({ type: 'runFailed', error: toRunError(error) })
      // When this fails too, the first failure has already been reported
      await recover(run, answer).catch(() => {})
    } finally {
      const isUnanswered = !isObsolete && !answer.isAcknowledged && !answer.isRefused
      const isPrompt = request.type === 'prompt'
      store.dispatch({ type: 'runEnded', isPrompt, action, isUnanswered, toolCallIds })
    }
    return answer.isAcknowledged && !answer.isRefused && !answer.isUnreadable && !hasFailed
  }

  /** Sends what the user does in the Flows, one after the other */
  function perform({
    request,
    action,
    predicted,
  }: {
    request: ClientMessage
    action?: InstanceAction
    predicted?: UntypedEvent
  }): Promise<boolean> {
    const run = { number: ++lastRun, toolCallIds: new Set<string>(), request, action }
    if (request.type === 'invoke') lastTopic = run.number
    const isUserAct = request.type !== 'sync'
    if (request.type !== 'sync') openEventIds.add(request.eventId)
    store.dispatch({ type: 'runQueued', isUserAct, action, predicted })

    const result = lastAction
      .then(() => carryOut(run))
      .finally(() => {
        if (request.type !== 'sync') openEventIds.delete(request.eventId)
      })
    lastAction = result.catch(() => {})
    return result
  }

  /** Sends what the user wrote, after what they wrote and did before it */
  async function ask(text: string): Promise<void> {
    const { flows: shown } = store.getState()
    const request = {
      type: 'prompt',
      messageId: createId('message'),
      text,
      shownRevisions: Object.fromEntries(shown.map((flow) => [flow.instanceId, flow.revision])),
      ...pendingEvents(),
    } as const
    const run = { number: ++lastRun, toolCallIds: new Set<string>(), request }
    lastTopic = run.number
    store.dispatch({ type: 'runQueued', isUserAct: true, prompt: { id: request.messageId, text } })

    const controller = new AbortController()
    const { signal } = controller
    const isStopped = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    })
    const isNext = Promise.all([lastPrompt, lastAction])
    const result = Promise.race([isNext, isStopped]).then(() => {
      open.isSent = !signal.aborted
      store.dispatch({ type: 'promptStarted', id: request.messageId })
      return carryOut(run, signal)
    })
    const open: OpenPrompt = { controller, ended: result.catch(() => {}), isSent: false }
    // `stop` takes the oldest first, so those before this one are over when it ends
    lastPrompt = open.ended
    openPrompts.add(open)
    try {
      await result
    } finally {
      openPrompts.delete(open)
    }
  }

  /** What the user has before them: the server's last state, and what they did since */
  function seen({ revision }: FlowSnapshot): SeenInstance {
    return { expectedRevision: revision, ...pendingEvents() }
  }

  /** Those in other instances as well, because one Flow can change another */
  function pendingEvents(): Pick<SeenInstance, 'pendingEventIds'> {
    return openEventIds.size > 0 ? { pendingEventIds: [...openEventIds] } : {}
  }

  const client: FlowClient = {
    getState: store.getState,
    subscribe: store.subscribe,

    async prompt(text) {
      if (text.trim() === '') return
      await ask(text)
    },

    async stop() {
      const [prompt] = openPrompts
      if (!prompt) return
      prompt.controller.abort()
      await prompt.ended
      // What the server was doing when the connection closed still counts, and nothing else tells of it
      if (prompt.isSent) await client.sync()
    },

    async invoke(intentId, entities, { displayMode } = {}) {
      await perform({
        request: {
          type: 'invoke',
          eventId: createId('event'),
          intentId,
          ...(entities && { entities: { ...entities } }),
          ...(displayMode && { displayMode }),
        },
      })
    },

    async send(instanceId, input) {
      const event: UntypedEvent = typeof input === 'string' ? { type: input } : { ...input }
      const snapshot = store.getFlow(instanceId)
      if (!snapshot) return refuse(event, `no live Flow has the instanceId "${instanceId}"`)

      const action = { instanceId, eventId: createId('event') }
      const request = { type: 'event', ...action, ...seen(snapshot) } as const
      const flow = definitions.get(snapshot.intentId)
      if (!flow) return perform({ request: { ...request, event }, action })

      const parsed = parseClientEvent(flow, event)
      if (!parsed.ok) {
        if (parsed.code === 'INVALID_PAYLOAD') {
          const error = new FlowError(parsed.code, 'Something in this request is not valid.', {
            ...action,
            details: { issues: parsed.issues },
          }).toPayload()
          store.dispatch({ type: 'errorReceived', error, run: lastRun })
        }
        return refuse(event, `${parsed.code} ${JSON.stringify(parsed.issues)}`)
      }
      const acceptance = snapshot.events.includes(event.type)
        ? predictAcceptance(flow, snapshot, parsed.event)
        : false
      if (acceptance === false) {
        return refuse(event, `${snapshot.intentId} does not accept it in its current state`)
      }
      return perform({
        request: { ...request, event: parsed.event },
        action,
        ...(acceptance && { predicted: parsed.event }),
      })
    },

    async dismiss(instanceId, reason) {
      const snapshot = store.getFlow(instanceId)
      if (!snapshot) return
      const action = { instanceId, eventId: createId('event') }
      await perform({
        request: { type: 'dismiss', ...action, ...seen(snapshot), ...(reason && { reason }) },
        action,
      })
    },

    async sync() {
      await perform({ request: { type: 'sync' } })
    },
  }

  const receive = (output: TransportOutput) => {
    accept(output, { number: ++lastRun, toolCallIds: new Set() }, createAnswer())
  }
  for (const snapshot of snapshots) receive({ type: 'flow', snapshot })
  return { client, receive }
}

function refuse(event: UntypedEvent, reason: string): false {
  warnInDevelopment(`Did not send ${JSON.stringify(event.type)}: ${reason}`)
  return false
}

function createAnswer(): Answer {
  return {
    isAcknowledged: false,
    isRefused: false,
    hasErrors: false,
    isUnreadable: false,
    instanceIds: new Set(),
  }
}

/** A run that failed belongs to no instance, whatever it carried */
function toRunError(error: unknown): FlowErrorPayload {
  const { instanceId: _instanceId, ...payload } = FlowError.from(error).toPayload({ debug: true })
  return payload
}

let createdIds = 0

/** Must be unique, not secret: crypto.randomUUID is missing in React Native and on plain http pages */
function createId(prefix: string): string {
  createdIds += 1
  const random = Math.random().toString(36).slice(2, 12)
  return `${prefix}_${Date.now().toString(36)}_${random}_${createdIds.toString(36)}`
}
