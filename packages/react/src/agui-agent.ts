import { HttpAgent, type AbstractAgent, type AgentSubscriber, type Message } from '@ag-ui/client'
import { ERROR_CODES, FlowError, flowErrorPayloadSchema, type ErrorCode } from '@intentflow/core'
import type { AgentTurn, FlowAgent } from '@intentflow/core/runtime'
import { warnInDevelopment } from './development.ts'

interface AgUiConnection {
  /** The endpoint itself; redirects are not followed */
  url: string
  /** A function makes them anew for each request, such as with a token that expires */
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>)
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  /**
   * Set it only with a `fetch` that returns a redirect instead of following it, such as Expo's
   *
   * React Native's own fetch follows redirects, and would send the headers and the body along to
   * wherever they lead. Nothing is sent there until another `fetch` is given and this is set.
   */
  fetchHonorsManualRedirect?: boolean
}

export type AgUiAgentOptions = (
  | (AgUiConnection & { agent?: undefined })
  /**
   * Any AG-UI agent, which has its own connection. Each request is made with a copy from its `clone()`
   *
   * Its `threadId` is for the conversation that the client starts with. After `clear` there is a new one.
   */
  | ({ [Option in keyof AgUiConnection]?: undefined } & { agent: AbstractAgent })
) & {
  /** How often the endpoint may be asked for one message. Defaults to 8 */
  maxSteps?: number
}

/** How much of what was said goes along with a message */
const maximumHistory = 100

/**
 * Asks a model behind an AG-UI endpoint, and lets the client carry out what it calls
 *
 * Works with `createAgentHandler` of `@intentflow/server`, and with any AG-UI agent that leaves calls of the
 * client's tools to the client.
 */
export function agUiAgent(options: AgUiAgentOptions): FlowAgent {
  const { maxSteps = 8 } = options
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new RangeError('maxSteps must be a whole number from 1')
  }
  const connect = options.agent
    ? () => options.agent.clone() as AbstractAgent
    : createConnector(options)
  /** Of the last conversation that was answered. An endpoint may keep things by its id */
  let thread: { conversation: number; id: string | undefined } | undefined

  function threadOf({ conversation, messages }: AgentTurn): string | undefined {
    // One that serves another client by now is given a message with nothing before it
    if (thread?.conversation !== conversation || messages.length === 0) {
      // An agent that was given has its own for the conversation that the client started with
      const isOwn = options.agent !== undefined && !thread && conversation === 1
      thread = { conversation, id: isOwn ? undefined : createThreadId() }
    }
    return thread.id
  }

  return {
    async run(turn) {
      const { signal, tools } = turn
      const threadId = threadOf(turn)
      const said = [...turn.messages, { role: 'user' as const, content: turn.text }]
      let messages: Message[] = said
        .slice(-maximumHistory - 1)
        .map((message, position) => ({ id: `said-${position}`, ...message }))
      const request = {
        tools: tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          parameters: inputSchema,
        })),
        context: [{ description: 'flows', value: JSON.stringify(turn.flows) }],
      }

      for (let step = 0; step < maxSteps; step += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each request needs the results of the one before
        const agent = await connect()
        if (threadId !== undefined) agent.threadId = threadId
        agent.messages = messages
        // oxlint-disable-next-line no-await-in-loop
        const openCalls = await askOnce(agent, request, turn)
        if (signal.aborted || openCalls.length === 0) return

        // Its own are kept as they are, because the endpoint may have put something in them for itself
        messages = agent.messages.filter(({ role }) => isTaken(role))
        for (const { id, name, input } of openCalls) {
          const tool = tools.find((candidate) => candidate.name === name)
          if (!tool)
            throw new Error(`The endpoint called "${name}", which is no tool of this client`)
          // oxlint-disable-next-line no-await-in-loop -- a call may depend on what the one before it did
          const result = await tool.execute(input)
          // The user was asked something, and answers with their next message
          if (result.endsTurn || signal.aborted) return
          messages.push({
            id: `result-${id}`,
            role: 'tool',
            toolCallId: id,
            content: JSON.stringify(result),
          })
        }
      }
      throw new FlowError(
        'SERVICE_UNAVAILABLE',
        'This takes more steps than I can do at once. Tell me to go on, or ask for less.',
        { cause: new Error(`The model did not finish within ${maxSteps} requests (maxSteps)`) },
      )
    },
  }
}

const isTaken = (role: string): boolean =>
  role === 'user' || role === 'assistant' || role === 'tool'

/** An AG-UI agent makes one up when it is given none */
const createThreadId = (): string => new HttpAgent({ url: '' }).threadId

const createConnector =
  ({ url, headers, fetch, fetchHonorsManualRedirect }: AgUiConnection) =>
  async (): Promise<AbstractAgent> =>
    new HttpAgent({
      url,
      headers: typeof headers === 'function' ? await headers() : headers,
      fetch: fetch && rememberErrors(fetch),
      fetchHonorsManualRedirect,
    })

/** What a `fetch` of the application rejected with; only a browser's rejects with a TypeError */
const fetchErrors = new WeakSet<Error>()

function rememberErrors(fetch: NonNullable<AgUiConnection['fetch']>): typeof fetch {
  return async (url, init) => {
    try {
      return await fetch(url, init)
    } catch (error) {
      if (error instanceof Error) fetchErrors.add(error)
      throw error
    }
  }
}

/** A call that the endpoint left to the client */
interface OpenCall {
  id: string
  name: string
  input: unknown
}

/** Makes one request, shows what the endpoint writes and does itself, and returns what it left open */
async function askOnce(
  agent: AbstractAgent,
  request: Parameters<AbstractAgent['runAgent']>[0],
  turn: AgentTurn,
): Promise<OpenCall[]> {
  const { signal } = turn
  const { subscriber, outcome, endOwnCalls } = observeRun(turn, idsIn(agent.messages))
  const abort = () => {
    agent.abortRun()
    // An agent of another kind may have no way to abort
    void agent.detachActiveRun()
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (signal.aborted) return []
    await agent.runAgent(request, {
      ...subscriber,
      onRunStartedEvent() {
        // Aborted before there was anything to abort
        if (signal.aborted) abort()
      },
    })
  } catch (error) {
    if (!signal.aborted) throw toConnectionError(error)
  } finally {
    signal.removeEventListener('abort', abort)
    await endOwnCalls()
  }
  if (signal.aborted) return []
  // An agent resolves whether its run finished, failed, was aborted or just stopped
  if (outcome.error) throw outcome.error
  if (!outcome.openCalls) throw toConnectionError(new Error('The stream ended before the run did'))
  return outcome.openCalls
}

interface RunOutcome {
  /** Set once the run has finished */
  openCalls?: OpenCall[]
  error?: Error
}

/** The ids of the messages and calls that a run may not use again: the AG-UI client would put both into one */
const idsIn = (messages: readonly Message[]): ReadonlySet<string> =>
  new Set(
    messages.flatMap((message) => [
      message.id,
      ...(message.role === 'assistant' ? (message.toolCalls ?? []).map(({ id }) => id) : []),
    ]),
  )

function observeRun({ tools, write, runTool }: AgentTurn, usedIds: ReadonlySet<string>) {
  const outcome: RunOutcome = {}
  const calls = new Map<string, OpenCall>()
  /** The endpoint's own calls that have no result yet */
  const running = new Map<string, (result: unknown) => void>()
  const shown: Promise<unknown>[] = []
  let role = 'assistant'
  /** Whether what is written next would be added to an earlier message */
  let hasText = false

  function show({ id, name, input }: OpenCall): void {
    hasText = false
    const { promise, resolve } = createDeferred()
    running.set(id, resolve)
    // One past the limit of the client is not shown, and the endpoint has done it all the same
    shown.push(runTool(name, input, () => promise).catch(() => {}))
  }

  function assertNew(id: string): void {
    if (!usedIds.has(id) && !calls.has(id)) return
    outcome.error ??= new Error(
      `The endpoint used the id "${id}" again, for another message or call`,
    )
  }

  const subscriber: AgentSubscriber = {
    onTextMessageStartEvent({ event }) {
      assertNew(event.messageId)
      ;({ role = 'assistant' } = event)
      if (role === 'assistant' && hasText) write('\n\n')
    },
    onTextMessageContentEvent({ event }) {
      if (role !== 'assistant') return
      write(event.delta)
      hasText = true
    },
    onToolCallEndEvent({ event: { toolCallId: id } }) {
      const call = calls.get(id)
      // One of the client's is shown when it is carried out
      if (call && !tools.some(({ name }) => name === call.name)) show(call)
    },
    onToolCallStartEvent({ event }) {
      const { toolCallId: id, toolCallName: name, parentMessageId } = event
      assertNew(id)
      if (parentMessageId !== undefined) assertNew(parentMessageId)
      calls.set(id, { id, name, input: {} })
    },
    onToolCallArgsEvent({ event: { toolCallId, delta }, toolCallBuffer }) {
      const call = calls.get(toolCallId)
      if (call) call.input = fromJson(toolCallBuffer + delta)
    },
    onToolCallResultEvent({ event: { toolCallId, content } }) {
      const call = calls.get(toolCallId)
      // The endpoint may answer a call of the client's tool too, such as one with input that is no JSON
      if (call && !running.has(toolCallId)) show(call)
      running.get(toolCallId)?.(typeof content === 'string' ? fromJson(content) : content)
      running.delete(toolCallId)
    },
    onRunFinishedEvent(finished) {
      if (finished.outcome !== 'success') {
        outcome.error = new Error(`The run ended with the outcome "${finished.outcome}"`)
        return
      }
      const { pendingToolCallIds } = finished
      outcome.openCalls = [...calls.values()].filter(({ id }) => pendingToolCallIds.includes(id))
    },
    onRunErrorEvent({ event: { code, message } }) {
      outcome.error = toRunFailure(code, message)
    },
  }
  return {
    subscriber,
    outcome,
    /** Shows those without a result as failed */
    endOwnCalls: async (): Promise<void> => {
      for (const resolve of running.values()) resolve({ error: { message: 'It has no result.' } })
      await Promise.all(shown)
    },
  }
}

function createDeferred() {
  let resolve!: (value: unknown) => void
  const promise = new Promise<unknown>((onResolve) => {
    resolve = onResolve
  })
  return { promise, resolve }
}

/** An endpoint of IntentFlow sends JSON; another agent may send plain text, and a model broken input */
function fromJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const isErrorCode = (code: string | undefined): code is ErrorCode =>
  ERROR_CODES.some((known) => known === code)

/** Only an endpoint of IntentFlow promises that the message of a RUN_ERROR is fit for a user */
function toRunFailure(code: string | undefined, message: string): Error {
  if (isErrorCode(code) && code !== 'INTERNAL_ERROR') return new FlowError(code, message)
  return new Error(`The run failed${code === undefined ? '' : ` with ${code}`}: ${message}`)
}

/** An HTTP error keeps the FlowErrorPayload in its body, when it has one */
function toConnectionError(error: unknown): FlowError {
  const { payload, status } = (error ?? {}) as { payload?: unknown; status?: unknown }
  const { data: answer } = flowErrorPayloadSchema.safeParse(payload)
  if (answer) {
    const { code, message, details, recoverable, retryAfter, recovery } = answer
    return new FlowError(isErrorCode(code) ? code : 'INTERNAL_ERROR', message, {
      recoverable,
      retryAfter,
      recovery,
      details: isErrorCode(code) ? details : { ...details, code },
      cause: error,
    })
  }
  // AG-UI logs a missing connection itself; anything else is a mistake worth seeing. A TypeError is the one
  // of an agent that has its own connection
  const isDisconnected =
    error instanceof TypeError || (error instanceof Error && fetchErrors.has(error))
  if (status === undefined && !isDisconnected) {
    warnInDevelopment('The run did not go through', error)
  }
  return new FlowError('SERVICE_UNAVAILABLE', 'The service cannot be reached. Please try again.', {
    ...(typeof status === 'number' && { details: { status } }),
    cause: error,
  })
}
