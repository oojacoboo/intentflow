import {
  EventType,
  PROTOCOL_VERSION,
  type AssistantMessage,
  type Event,
  type Message,
  type RunAgentInput,
} from '@ag-ui/core'
import { RunAgentInputSchema } from '@ag-ui/core/schemas'
import {
  errorStatus,
  FlowError,
  toIssues,
  type JsonObjectSchema,
  type Session,
} from '@intentflow/core'
import {
  assertDelay,
  untilAborted,
  withTimeLimit,
  type FlowDescription,
} from '@intentflow/core/runtime'
import * as core from 'zod/v4/core'
import type { ModelAgent, ModelStep, StepMessage } from './model-agent.ts'

/** What one request asks for, once it has been read */
interface StepRequest extends Pick<ModelStep, 'messages' | 'flows' | 'tools'> {
  threadId: string
  runId: string
}

/** Throws INVALID_MESSAGE when the text is no RunAgentInput */
function parseInput(text: string): RunAgentInput {
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw invalidMessage('The body is not valid JSON.')
  }
  const parsed = core.safeParse(RunAgentInputSchema, body)
  if (!parsed.success) throw invalidMessage('This is not a valid AG-UI run input.', parsed.error)
  return parsed.data as RunAgentInput
}

/** Throws INVALID_MESSAGE for a conversation that a model cannot be given */
function readRequest({ threadId, runId, messages, tools, context }: RunAgentInput): StepRequest {
  if (threadId === '' || runId === '') throw invalidMessage('A run needs a threadId and a runId.')
  return {
    threadId,
    runId,
    messages: readMessages(messages),
    flows: readFlows(context?.find(({ description }) => description === 'flows')?.value),
    tools: (tools ?? []).map(({ name, description, parameters }) => ({
      name,
      description,
      inputSchema: readInputSchema(name, parameters),
    })),
  }
}

function readMessages(given: readonly Message[]): StepMessage[] {
  const messages: StepMessage[] = []
  /** The names of the tools whose calls have no result yet, by the id of the call */
  const open = new Map<string, string>()
  for (const message of given) {
    // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the endpoint takes no other role
    switch (message.role) {
      case 'user': {
        const content = textOf(message)
        if (content !== '') messages.push({ role: 'user', content })
        break
      }
      case 'assistant': {
        const { toolCalls = [] } = message
        for (const { id, function: called } of toolCalls) open.set(id, called.name)
        const content = textOf(message)
        if (content !== '' || toolCalls.length > 0) {
          messages.push({ role: 'assistant', content, ...readCalls(toolCalls) })
        }
        break
      }
      case 'tool': {
        const { toolCallId } = message
        const toolName = open.get(toolCallId)
        if (toolName === undefined) {
          throw invalidMessage(`There is a result for "${toolCallId}", and no call waits for it.`)
        }
        open.delete(toolCallId)
        messages.push({ role: 'tool', toolCallId, toolName, result: fromJson(textOf(message)) })
        break
      }
      default:
        // One of the system or the developer would be instructions that did not come from the application
        throw invalidMessage(`A message may not have the role "${message.role}" here.`)
    }
  }
  const [unanswered] = open.keys()
  if (unanswered !== undefined) throw invalidMessage(`The call "${unanswered}" has no result.`)
  if (!messages.some(({ role }) => role === 'user')) {
    throw invalidMessage('A run without a user message has nothing to answer.')
  }
  return messages
}

function readCalls(
  toolCalls: NonNullable<AssistantMessage['toolCalls']>,
): Pick<StepMessage & { role: 'assistant' }, 'toolCalls' | 'kept'> {
  if (toolCalls.length === 0) return {}
  const kept = toolCalls.find(({ encryptedValue }) => encryptedValue !== undefined)?.encryptedValue
  return {
    toolCalls: toolCalls.map(({ id, function: { name, arguments: input } }) => ({
      id,
      name,
      input: fromJson(input),
    })),
    ...(kept !== undefined && { kept: fromJson(kept) }),
  }
}

function readFlows(value: string | undefined): FlowDescription[] {
  if (value === undefined) return []
  const flows = fromJson(value)
  if (Array.isArray(flows) && flows.every(isFlowDescription)) return flows
  throw invalidMessage('The context "flows" is not a list of Flows.')
}

const isFlowDescription = (flow: unknown): flow is FlowDescription =>
  isRecord(flow) &&
  ['instanceId', 'title', 'tool', 'status'].every((key) => typeof flow[key] === 'string') &&
  flow['state'] !== undefined

function readInputSchema(toolName: string, parameters: unknown): JsonObjectSchema {
  if (parameters === undefined) return { type: 'object', properties: {} }
  if (isRecord(parameters) && parameters['type'] === 'object') {
    const { properties = {} } = parameters
    return { ...parameters, properties } as JsonObjectSchema
  }
  throw invalidMessage(`The tool "${toolName}" needs a JSON Schema of an object.`)
}

function textOf({ content }: Message): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .trim()
}

/** What the text says as JSON, or the text: a model may write arguments that are none */
function fromJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** The value as the client reads it. A tool may return what JSON cannot hold */
function toJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    return JSON.stringify(String(value))
  }
}

function invalidMessage(message: string, error?: core.$ZodError): FlowError {
  return new FlowError('INVALID_MESSAGE', message, {
    ...(error && { details: { issues: toIssues(error) } }),
  })
}

interface StepRun {
  agent: ModelAgent
  request: StepRequest
  session: Session
  /** Aborted when nobody reads the answer any more */
  signal: AbortSignal
  agentTimeoutMs: number
  send: (event: Event) => void
  report: (error: unknown) => void
}

/** Runs the agent for one request, and sends the events of the run in the order that AG-UI asks for */
async function runStep({
  agent,
  request: { threadId, runId, ...given },
  session,
  signal,
  agentTimeoutMs,
  send,
  report,
}: StepRun): Promise<void> {
  const clientTools = new Set(given.tools.map(({ name }) => name))
  let count = 0
  const nextId = (type: string) => `${runId}-${type}-${(count += 1)}`
  /** The assistant message that text and calls go into, until a call has been answered */
  let messageId: string | undefined
  let isWriting = false
  const pendingToolCallIds: string[] = []
  const running = new Set<string>()
  let kept: string | undefined
  /** What an agent still does after its run has ended reaches nobody */
  let isOver = false

  function endText(): void {
    if (isWriting) send({ type: EventType.TEXT_MESSAGE_END, messageId: messageId! })
    isWriting = false
  }

  function startCall(toolCallName: string, input: unknown): string {
    endText()
    messageId ??= nextId('message')
    const toolCallId = nextId('call')
    send({
      type: EventType.TOOL_CALL_START,
      toolCallId,
      toolCallName,
      parentMessageId: messageId,
    })
    send({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta: toJson(input ?? {}) })
    send({ type: EventType.TOOL_CALL_END, toolCallId })
    return toolCallId
  }

  function endCall(toolCallId: string, result: unknown): void {
    if (isOver || !running.delete(toolCallId)) return
    send({
      type: EventType.TOOL_CALL_RESULT,
      messageId: nextId('result'),
      toolCallId,
      content: toJson(result),
      role: 'tool',
    })
    if (!isWriting) messageId = undefined
  }

  const step: Omit<ModelStep, 'signal'> = {
    ...given,
    session,

    write(text) {
      if (isOver || text === '') return
      if (!isWriting) {
        messageId = nextId('message')
        isWriting = true
        send({ type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' })
      }
      send({ type: EventType.TEXT_MESSAGE_CONTENT, messageId: messageId!, delta: text })
    },

    call(toolName, input) {
      if (isOver) return
      if (!clientTools.has(toolName)) throw new Error(`The client has no tool "${toolName}"`)
      pendingToolCallIds.push(startCall(toolName, input))
    },

    async runTool(toolName, input, work) {
      if (isOver) throw new FlowError('SERVICE_UNAVAILABLE', 'This answer has ended.')
      const toolCallId = startCall(toolName, input)
      running.add(toolCallId)
      try {
        const result = await work()
        endCall(toolCallId, result)
        return result
      } catch (thrown) {
        const error =
          thrown instanceof FlowError
            ? thrown
            : new FlowError('MUTATION_FAILED', `${toolName} did not work.`, { cause: thrown })
        if (!isOver) report(error)
        endCall(toolCallId, { error: { code: error.code, message: error.message } })
        throw error
      }
    },

    keep(value) {
      kept = JSON.stringify(value)
    },
  }

  send({ type: EventType.RUN_STARTED, threadId, runId, protocolVersion: PROTOCOL_VERSION })
  let failure: FlowError | undefined
  try {
    const limit = { milliseconds: agentTimeoutMs, name: 'The agent', signal }
    await untilAborted(
      signal,
      withTimeLimit(limit, async (stepSignal) => {
        if (!stepSignal.aborted) await agent.run({ ...step, signal: stepSignal })
      }),
    )
  } catch (thrown) {
    if (!signal.aborted) {
      report(thrown)
      failure = FlowError.from(thrown)
    }
  }
  endText()
  // A model that reads this later has to find an answer to each call that the client does not carry out
  for (const toolCallId of running) {
    endCall(toolCallId, {
      error: { code: 'SERVICE_UNAVAILABLE', message: 'It was not finished in this turn.' },
    })
  }
  isOver = true

  if (failure) {
    send({ type: EventType.RUN_ERROR, message: failure.message, code: failure.code })
    return
  }
  const [firstCall] = pendingToolCallIds
  if (firstCall !== undefined && kept !== undefined) {
    send({
      type: EventType.REASONING_ENCRYPTED_VALUE,
      subtype: 'tool-call',
      entityId: firstCall,
      encryptedValue: kept,
    })
  }
  send({
    type: EventType.RUN_FINISHED,
    threadId,
    runId,
    outcome: signal.aborted
      ? { type: 'cancelled' }
      : { type: 'success', ...(firstCall !== undefined && { pendingToolCallIds }) },
  })
}

export interface CorsOptions {
  /** Origins that may call the endpoint from a browser */
  origin: string | string[] | ((origin: string) => boolean)
  /** Request headers to allow besides `content-type` */
  headers?: string[]
  /** Lets the browser send cookies. Needs named origins */
  credentials?: boolean
}

export interface AgentHandlerOptions {
  /**
   * Who asks. Throw a FlowError to refuse
   *
   * Each request costs you money, so do not leave it out in an application that others can reach.
   */
  resolveSession?: (request: Request) => Session | Promise<Session>
  /** Off by default */
  cors?: CorsOptions
  /** Of a request, in characters. Defaults to 1,000,000 */
  maximumInputLength?: number
  /** For one request. Defaults to 5 minutes; `Infinity` for no limit */
  agentTimeoutMs?: number
  /** Milliseconds of silence after which a comment keeps the connection open. Defaults to 15 seconds; `Infinity` for none */
  keepAliveMs?: number
  /** Receives what breaks a request or a run. Defaults to `console.error` */
  onError?: (error: unknown) => void
}

/**
 * The endpoint that a page or an app asks for the answer of a model, over AG-UI. It stores nothing
 *
 * It is for any server that speaks `Request` and `Response`. A call of a tool that the client gave ends
 * the run, and its result comes with the next request, which any process can answer.
 */
export function createAgentHandler(
  agent: ModelAgent,
  options: AgentHandlerOptions = {},
): (request: Request) => Promise<Response> {
  const {
    resolveSession = anonymous,
    cors,
    maximumInputLength = 1_000_000,
    agentTimeoutMs = 5 * 60_000,
    keepAliveMs = 15_000,
    onError = logError,
  } = options
  assertDelay('agentTimeoutMs', agentTimeoutMs)
  assertDelay('keepAliveMs', keepAliveMs)
  if (!(maximumInputLength > 0)) throw new RangeError('maximumInputLength must be more than 0')
  if (cors?.credentials && [cors.origin].flat().includes('*')) {
    throw new Error('cors: credentials need named origins, not "*"')
  }
  const report = (error: unknown) => reportTo(onError, error)

  async function answer(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return errorResponse(invalidMessage('Use POST.'), { status: 405, headers: { allow: 'POST' } })
    }
    // A cross-site form can post any body as text/plain, with the user's cookies and no preflight
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
      return errorResponse(invalidMessage('The body must be application/json.'), { status: 415 })
    }
    try {
      const text = await readText(request, maximumInputLength)
      if (text === undefined) {
        const error = invalidMessage(`The body has more than ${maximumInputLength} characters.`)
        return errorResponse(error, { status: 413 })
      }
      const input = parseInput(text)
      const session = await resolveSession(request)
      return streamStep(readRequest(input), session, request.signal)
    } catch (thrown) {
      if (!(thrown instanceof FlowError)) report(thrown)
      const error = FlowError.from(thrown)
      return errorResponse(error, { status: errorStatus(error.code) })
    }
  }

  function streamStep(step: StepRequest, session: Session, requestSignal: AbortSignal): Response {
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (requestSignal.aborted) abort()
    else requestSignal.addEventListener('abort', abort, { once: true })

    const encoder = new TextEncoder()
    let isCancelled = false
    let timer: ReturnType<typeof setInterval> | undefined

    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        const put = (text: string) => {
          if (isCancelled) return
          stream.enqueue(encoder.encode(text))
          clearInterval(timer)
          if (keepAliveMs === Infinity) return
          timer = setInterval(() => stream.enqueue(encoder.encode(': keep-alive\n\n')), keepAliveMs)
        }
        const work = runStep({
          agent,
          request: step,
          session,
          signal: controller.signal,
          agentTimeoutMs,
          send: (event) => put(`data: ${JSON.stringify(event)}\n\n`),
          report,
        })
        void work.catch(report).finally(() => {
          clearInterval(timer)
          requestSignal.removeEventListener('abort', abort)
          if (!isCancelled) stream.close()
        })
      },
      cancel() {
        isCancelled = true
        clearInterval(timer)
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

/** The body of a request, or undefined as soon as it is longer than allowed */
async function readText(request: Request, maximum: number): Promise<string | undefined> {
  const reader = request.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one piece after the other
    const { done, value } = await reader.read().catch(() => {
      throw invalidMessage('The body could not be read.')
    })
    text += decoder.decode(value, { stream: !done })
    if (text.length > maximum) {
      // Not waited for: a client that goes on sending would hold the answer up
      reader.cancel().catch(() => {})
      return undefined
    }
    if (done) return text
  }
}

const anonymous = (): Session => ({})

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

function reportTo(onError: (error: unknown) => void, error: unknown): void {
  try {
    onError(error)
  } catch {
    // A failing logger must not break the run
  }
}

function logError(error: unknown): void {
  console.error('IntentFlow could not answer a request', error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
