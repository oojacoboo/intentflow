import { AbstractAgent, type AgentConfig, type BaseEvent } from '@ag-ui/client'
import {
  EventType,
  PROTOCOL_VERSION,
  type Event,
  type Message,
  type RunAgentInput,
} from '@ag-ui/core'
import { RunAgentInputSchema } from '@ag-ui/core/schemas'
import {
  CLARIFY_EVENT,
  CLIENT_MESSAGE_KEY,
  clientMessageSchema,
  errorStatus,
  FLOW_ACTIVITY_TYPE,
  FLOW_ERROR_EVENT,
  FlowError,
  PENDING_EVENT_IDS_KEY,
  pendingEventIdsSchema,
  SHOWN_REVISIONS_KEY,
  shownRevisionsSchema,
  toIssues,
  type ClientMessage,
  type FlowErrorPayload,
  type Session,
  type StateValue,
} from '@intentflow/core'
import { Observable } from 'rxjs'
import * as core from 'zod/v4/core'
import type { FlowServer } from './flow-server.ts'
import type { ConversationMessage } from './matching/types.ts'
import type { FlowOutput } from './output.ts'
import type { PromptInput } from './prompt.ts'
import { assertDelay } from './time-limit.ts'

/** An AG-UI event, as it is sent to the client */
export type AgUiEvent = Event

interface RunOptions {
  /** Aborted when nobody reads the run any more: what has not started then never does */
  signal?: AbortSignal
  /** Receives what breaks a run. Defaults to `console.error` */
  onError?: (error: unknown) => void
}

type PromptAction = { type: 'prompt' } & Pick<
  PromptInput,
  'text' | 'messages' | 'shownRevisions' | 'pendingEventIds'
>

/** What a run asks for: a client's action on a Flow, or a prompt */
interface RunRequest {
  threadId: string
  runId: string
  action: ClientMessage | PromptAction
}

/**
 * Runs one AG-UI run and yields its events, for transports other than HTTP
 *
 * Throws a FlowError before the first event when the input is not valid.
 */
export async function* runAgent(
  flows: FlowServer,
  input: RunAgentInput,
  session: Session,
  options: RunOptions = {},
): AsyncGenerator<AgUiEvent, void, undefined> {
  yield* streamRun(flows, readRequest(input), session, options)
}

async function* streamRun(
  flows: FlowServer,
  { threadId, runId, action }: RunRequest,
  session: Session,
  { signal, onError = logError }: RunOptions,
): AsyncGenerator<AgUiEvent, void, undefined> {
  yield { type: EventType.RUN_STARTED, threadId, runId, protocolVersion: PROTOCOL_VERSION }
  try {
    const encoder = createEncoder(runId)
    for await (const output of startAction(flows, action, { session, threadId, signal })) {
      yield* encoder.encode(output)
    }
    yield* encoder.finish()
  } catch (error) {
    reportTo(onError, error)
    yield runError(error)
    return
  }
  yield {
    type: EventType.RUN_FINISHED,
    threadId,
    runId,
    outcome: signal?.aborted ? { type: 'cancelled' } : { type: 'success' },
  }
}

function startAction(
  flows: FlowServer,
  action: RunRequest['action'],
  request: { session: Session; threadId: string; signal?: AbortSignal },
): AsyncIterable<FlowOutput> {
  const click = { ...request, byUser: true }
  switch (action.type) {
    case 'prompt': {
      const { text, messages, shownRevisions, pendingEventIds } = action
      return flows.prompt({ text, messages, shownRevisions, pendingEventIds, ...request })
    }
    case 'invoke': {
      const { eventId, intentId, entities, displayMode } = action
      return flows.invoke({ eventId, intentId, entities, displayMode, ...click })
    }
    case 'event': {
      const { eventId, instanceId, event, expectedRevision, pendingEventIds } = action
      const seen = { expectedRevision, pendingEventIds }
      return flows.send({ eventId, instanceId, event, ...seen, ...click })
    }
    case 'dismiss': {
      const { eventId, instanceId, reason, expectedRevision, pendingEventIds } = action
      const seen = { expectedRevision, pendingEventIds }
      return flows.dismiss({ eventId, instanceId, reason, ...seen, ...click })
    }
    case 'sync':
      return flows.sync(request)
    default:
      return action satisfies never
  }
}

function* toolCall(toolCallId: string, toolCallName: string, input: unknown): Generator<AgUiEvent> {
  yield { type: EventType.TOOL_CALL_START, toolCallId, toolCallName }
  yield { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: JSON.stringify(input ?? {}) }
  yield { type: EventType.TOOL_CALL_END, toolCallId }
}

/** Turns Flow outputs into events; every message, tool call and step it opens is closed by `finish` */
function createEncoder(runId: string) {
  const states = new Map<string, StateValue>()
  let openToolCall: { toolCallId: string; confidence?: number } | undefined
  /** The message an agent is writing */
  let openMessageId: string | undefined
  /** Calls of an agent without a result yet */
  const openAgentCalls = new Set<string>()
  let failure: string | undefined
  let count = 0
  const nextId = (kind: string) => `${runId}-${kind}-${(count += 1)}`

  function* text(content: string): Generator<AgUiEvent> {
    if (content === '') return
    const messageId = nextId('message')
    yield { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' }
    yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: content }
    yield { type: EventType.TEXT_MESSAGE_END, messageId }
  }

  function* endMessage(): Generator<AgUiEvent> {
    if (openMessageId === undefined) return
    yield { type: EventType.TEXT_MESSAGE_END, messageId: openMessageId }
    openMessageId = undefined
  }

  function toolResult(toolCallId: string, result: unknown): AgUiEvent {
    return {
      type: EventType.TOOL_CALL_RESULT,
      messageId: nextId('result'),
      toolCallId,
      content: JSON.stringify(result ?? null),
      role: 'tool',
    }
  }

  function* selectionResult(result: object): Generator<AgUiEvent> {
    if (openToolCall === undefined) return
    const { toolCallId, confidence } = openToolCall
    openToolCall = undefined
    yield toolResult(toolCallId, { ...result, confidence })
  }

  function* encode(output: FlowOutput): Generator<AgUiEvent> {
    switch (output.type) {
      case 'flow': {
        const { snapshot } = output
        states.set(snapshot.instanceId, snapshot.state)
        yield {
          type: EventType.ACTIVITY_SNAPSHOT,
          messageId: snapshot.instanceId,
          activityType: FLOW_ACTIVITY_TYPE,
          content: snapshot,
          replace: true,
        }
        break
      }
      case 'error':
        failure = output.error.code
        yield { type: EventType.CUSTOM, name: FLOW_ERROR_EVENT, value: output.error }
        break
      case 'text':
        yield* endMessage()
        yield* text(output.text)
        break
      case 'textDelta': {
        const { messageId, delta } = output
        if (delta === '') break
        if (openMessageId !== messageId) {
          yield* endMessage()
          openMessageId = messageId
          yield { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' }
        }
        yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta }
        break
      }
      case 'toolCall':
        yield* endMessage()
        openAgentCalls.add(output.toolCallId)
        yield* toolCall(output.toolCallId, output.toolName, output.input)
        break
      case 'toolResult':
        if (!openAgentCalls.delete(output.toolCallId)) break
        yield toolResult(output.toolCallId, output.result)
        break
      case 'clarify':
        yield* endMessage()
        yield { type: EventType.CUSTOM, name: CLARIFY_EVENT, value: output.clarify }
        yield* text(output.clarify.message)
        break
      case 'step':
        yield {
          type: output.phase === 'start' ? EventType.STEP_STARTED : EventType.STEP_FINISHED,
          stepName: output.name,
        }
        break
      case 'selection': {
        const { instanceId, entities, confidence } = output
        if (instanceId !== undefined) {
          yield* selectionResult({ instanceId, state: states.get(instanceId) })
          break
        }
        yield* finish()
        const toolCallId = nextId('call')
        openToolCall = { toolCallId, confidence }
        yield* toolCall(toolCallId, output.toolName, entities)
      }
    }
  }

  /** A model that reads the history later must find an answer to each call, a failed one too */
  function* finish(): Generator<AgUiEvent> {
    yield* endMessage()
    yield* selectionResult({ error: failure ?? 'not opened' })
    for (const toolCallId of openAgentCalls) {
      yield toolResult(toolCallId, {
        error: { code: 'SERVICE_UNAVAILABLE', message: 'It was not finished in this turn.' },
      })
    }
    openAgentCalls.clear()
  }

  return { encode, finish }
}

/** Throws INVALID_MESSAGE when the body is not a RunAgentInput that asks for something */
function readRequest(body: unknown): RunRequest {
  const parsed = core.safeParse(RunAgentInputSchema, body)
  if (!parsed.success) throw invalidMessage('This is not a valid AG-UI run input.', parsed.error)
  const { threadId, runId, messages, forwardedProps } = parsed.data as RunAgentInput
  if (threadId === '' || runId === '') throw invalidMessage('A run needs a threadId and a runId.')

  const forwarded = isRecord(forwardedProps) ? forwardedProps : {}
  const message = readForwarded(forwarded, CLIENT_MESSAGE_KEY, clientMessageSchema)
  if (message) return { threadId, runId, action: message }

  const position = messages.findLastIndex(({ role }) => role === 'user')
  const text = position < 0 ? '' : textOf(messages[position] as Message)
  if (text === '') throw invalidMessage('A run without a user message has nothing to answer.')
  return {
    threadId,
    runId,
    action: {
      type: 'prompt',
      text,
      messages: historyOf(messages.slice(0, position)),
      shownRevisions: readForwarded(forwarded, SHOWN_REVISIONS_KEY, shownRevisionsSchema),
      pendingEventIds: readForwarded(forwarded, PENDING_EVENT_IDS_KEY, pendingEventIdsSchema),
    },
  }
}

function readForwarded<Schema extends core.$ZodType>(
  forwarded: Record<string, unknown>,
  key: string,
  schema: Schema,
): core.output<Schema> | undefined {
  if (forwarded[key] === undefined) return undefined
  const parsed = core.safeParse(schema, forwarded[key])
  if (!parsed.success) throw invalidMessage(`forwardedProps.${key} is not valid.`, parsed.error)
  return parsed.data
}

function historyOf(messages: Message[]): ConversationMessage[] {
  return messages.flatMap((message): ConversationMessage[] => {
    if (message.role !== 'user' && message.role !== 'assistant') return []
    const content = textOf(message)
    return content === '' ? [] : [{ role: message.role, content }]
  })
}

function textOf({ content }: Message): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .trim()
}

function invalidMessage(message: string, error?: core.$ZodError): FlowError {
  return new FlowError('INVALID_MESSAGE', message, {
    ...(error && { details: { issues: toIssues(error) } }),
  })
}

function runError(thrown: unknown): AgUiEvent {
  const { message, code } = FlowError.from(thrown)
  return { type: EventType.RUN_ERROR, message, code }
}

export interface CorsOptions {
  /** Origins that may call the agent from a browser */
  origin: string | string[] | ((origin: string) => boolean)
  /** Request headers to allow besides `content-type` */
  headers?: string[]
  /** Lets the browser send cookies. Needs named origins */
  credentials?: boolean
}

export interface AgentHandlerOptions {
  /** Who is asking, from the request's own credentials. Defaults to an anonymous session */
  resolveSession?: (request: Request) => Session | Promise<Session>
  /** Off by default */
  cors?: CorsOptions
  /** Milliseconds of silence after which a comment keeps the connection open. Defaults to 15 seconds; `Infinity` for none */
  keepAliveMs?: number
  /** Receives what breaks a request or a run. Defaults to `console.error` */
  onError?: (error: unknown) => void
}

/** An AG-UI endpoint for any server that speaks `Request` and `Response` */
export function createAgentHandler(
  flows: FlowServer,
  options: AgentHandlerOptions = {},
): (request: Request) => Promise<Response> {
  const { resolveSession = anonymous, cors, keepAliveMs = 15_000, onError = logError } = options
  assertDelay('keepAliveMs', keepAliveMs)
  if (cors?.credentials && [cors.origin].flat().includes('*')) {
    throw new Error('cors: credentials need named origins, not "*"')
  }

  async function answer(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return errorResponse(invalidMessage('Use POST.'), { status: 405, headers: { allow: 'POST' } })
    }
    // A cross-site form can post any body as text/plain, with the user's cookies and no preflight
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
      return errorResponse(invalidMessage('The body must be application/json.'), { status: 415 })
    }
    try {
      const body: unknown = await request.json().catch(() => {
        throw invalidMessage('The body is not valid JSON.')
      })
      const run = readRequest(body)
      const session = await resolveSession(request)
      return streamResponse(run, session, request.signal)
    } catch (thrown) {
      if (!(thrown instanceof FlowError)) reportTo(onError, thrown)
      const error = FlowError.from(thrown)
      return errorResponse(error, { status: errorStatus(error.code) })
    }
  }

  function streamResponse(run: RunRequest, session: Session, requestSignal: AbortSignal): Response {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (requestSignal.aborted) abort()
    else requestSignal.addEventListener('abort', abort, { once: true })

    const events = streamRun(flows, run, session, { signal: controller.signal, onError })
    const encoder = new TextEncoder()
    const frame = (event: AgUiEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
    let next: ReturnType<typeof events.next> | undefined
    let isCancelled = false

    const body = new ReadableStream<Uint8Array>({
      async pull(stream) {
        next ??= events.next()
        try {
          const result = await orSilence(next, keepAliveMs)
          // Nobody reads any more; the mutation that was running is saved by now
          if (isCancelled) return
          if (result === undefined) {
            stream.enqueue(encoder.encode(': keep-alive\n\n'))
            return
          }
          next = undefined
          if (!result.done) {
            stream.enqueue(frame(result.value))
            return
          }
        } catch (error) {
          if (isCancelled) return
          // Such as an event that JSON cannot hold
          reportTo(onError, error)
          abort()
          stream.enqueue(frame(runError(error)))
        }
        requestSignal.removeEventListener('abort', abort)
        stream.close()
      },
      cancel() {
        isCancelled = true
        abort()
      },
    })
    return new Response(body, {
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        // Asks nginx not to hold the events back
        'x-accel-buffering': 'no',
      },
    })
  }

  return async (request) => {
    const allowed = cors && corsHeaders(cors, request.headers.get('origin'), onError)
    if (cors && request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: allowed })
    }
    const response = await answer(request)
    for (const [name, value] of Object.entries(allowed ?? {})) response.headers.set(name, value)
    return response
  }
}

const anonymous = (): Session | Promise<Session> => ({})

function corsHeaders(
  { origin: allowed, headers = [], credentials }: CorsOptions,
  origin: string | null,
  onError: (error: unknown) => void,
): Record<string, string> {
  if (origin === null || !isAllowed(allowed, origin, onError)) return { vary: 'origin' }
  return {
    vary: 'origin',
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'POST',
    'access-control-allow-headers': ['content-type', ...headers].join(', '),
    ...(credentials && { 'access-control-allow-credentials': 'true' }),
  }
}

function isAllowed(
  allowed: CorsOptions['origin'],
  origin: string,
  onError: (error: unknown) => void,
): boolean {
  if (typeof allowed !== 'function') {
    return [allowed].flat().some((name) => name === '*' || name === origin)
  }
  try {
    return allowed(origin)
  } catch (error) {
    // Such as parsing "null", the origin of a sandboxed frame, as a URL
    reportTo(onError, error)
    return false
  }
}

function errorResponse(error: FlowError, { headers, ...init }: ResponseInit): Response {
  return Response.json(error.toPayload(), { ...init, headers })
}

/** The result, or undefined when nothing came for a while; the same promise can then be awaited again */
async function orSilence<Result>(
  result: Promise<Result>,
  milliseconds: number,
): Promise<Result | undefined> {
  if (milliseconds === Infinity) return result
  let timer: ReturnType<typeof setTimeout> | undefined
  const silence = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), milliseconds)
  })
  try {
    return await Promise.race([result, silence])
  } finally {
    clearTimeout(timer)
  }
}

export interface LocalAgentOptions extends AgentConfig {
  /** Defaults to an anonymous session */
  session?: Session | (() => Session | Promise<Session>)
  /** Receives what breaks a run. Defaults to `console.error` */
  onError?: (error: unknown) => void
}

/** An AG-UI agent that runs the Flow server in the same process, for a demo without a server and for tests */
export function createLocalAgent(
  flows: FlowServer,
  options: LocalAgentOptions = {},
): AbstractAgent {
  return new LocalAgent(flows, options)
}

class LocalAgent extends AbstractAgent {
  private flows: FlowServer
  private options: LocalAgentOptions
  private abortController = new AbortController()

  constructor(flows: FlowServer, options: LocalAgentOptions) {
    super(options)
    this.flows = flows
    this.options = options
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    const { session = {}, onError = logError } = this.options
    const controller = new AbortController()
    this.abortController = controller
    const { signal } = controller

    return new Observable((subscriber) => {
      // The same end that HttpAgent gives an aborted run
      const onAbort = () => {
        subscriber.next({
          type: EventType.RUN_ERROR,
          message: 'Request aborted',
          code: 'abort',
        } as BaseEvent)
        subscriber.complete()
      }
      signal.addEventListener('abort', onAbort, { once: true })

      const deliver = async () => {
        const request = readRequest(overTheWire(input))
        const resolved = typeof session === 'function' ? await session() : session
        for await (const event of streamRun(this.flows, request, resolved, { signal, onError })) {
          if (subscriber.closed) return
          subscriber.next(overTheWire(event))
        }
        subscriber.complete()
      }
      deliver().catch((error: unknown) => subscriber.error(asHttpError(error)))

      return () => {
        signal.removeEventListener('abort', onAbort)
        controller.abort()
      }
    })
  }

  override abortRun(): void {
    this.abortController.abort()
    super.abortRun()
  }

  override clone(): LocalAgent {
    const copy = super.clone() as LocalAgent
    copy.flows = this.flows
    copy.options = this.options
    copy.abortController = new AbortController()
    return copy
  }
}

/** Client and server must not share objects, and undefined fields must disappear, as over HTTP */
function overTheWire<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value
}

/** The error HttpAgent rejects with when the endpoint refuses a run */
function asHttpError(thrown: unknown): Error & { status: number; payload: FlowErrorPayload } {
  const error = FlowError.from(thrown)
  const status = errorStatus(error.code)
  const payload = error.toPayload()
  return Object.assign(new Error(`HTTP ${status}: ${JSON.stringify(payload)}`, { cause: thrown }), {
    status,
    payload,
  })
}

function reportTo(onError: (error: unknown) => void, error: unknown): void {
  try {
    onError(error)
  } catch {
    // A failing logger must not break the run
  }
}

function logError(error: unknown): void {
  console.error('IntentFlow could not finish a run', error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
