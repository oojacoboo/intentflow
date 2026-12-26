import { HttpAgent, type AbstractAgent, type AgentSubscriber, type Message } from '@ag-ui/client'
import {
  CLARIFY_EVENT,
  CLIENT_MESSAGE_KEY,
  ERROR_CODES,
  FLOW_ACTIVITY_TYPE,
  FLOW_ERROR_EVENT,
  FlowError,
  flowErrorPayloadSchema,
  PENDING_EVENT_IDS_KEY,
  SHOWN_REVISIONS_KEY,
  type ErrorCode,
  type FlowDefinition,
} from '@intentflow/core'
import type { FlowClient, FlowTransport, TransportOutput } from './client.ts'
import { warnInDevelopment } from './development.ts'
import { createFlowClient } from './flow-client.ts'

interface AgUiConnection {
  /** The agent endpoint itself; redirects are not followed */
  url: string
  headers?: Record<string, string>
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  /**
   * Declares that `fetch` returns a redirect instead of following it
   *
   * React Native's own fetch follows redirects, and would send the headers and the body along to
   * wherever they lead. Nothing is sent there until another `fetch` is given and this is set.
   */
  fetchHonorsManualRedirect?: boolean
}

export type AgUiClientOptions = {
  /** Generated when left out. Keep it to find the same Flows after a reload */
  threadId?: string
  /**
   * Definitions of the Flows whose events should show their result at once
   *
   * Their machines run here as well as on the server, so guards and actions must be pure.
   */
  flows?: readonly FlowDefinition[]
} & (
  | (AgUiConnection & { agent?: undefined })
  /**
   * Any AG-UI agent, which has its own connection. The client must be the only one that runs it
   *
   * It answers the prompts and keeps the conversation. Everything else runs on copies from its `clone()`,
   * so that it can go out while a prompt is being answered.
   */
  | ({ [Option in keyof AgUiConnection]?: undefined } & { agent: AbstractAgent })
)

export interface AgUiClient extends FlowClient {
  readonly threadId: string
}

/** A FlowClient for an AG-UI agent, over HTTP or in the same process */
export function createAgUiClient(options: AgUiClientOptions): AgUiClient {
  const { threadId, flows } = options
  const agent = options.agent ? options.agent : createHttpAgent(options)
  if (threadId !== undefined) agent.threadId = threadId
  const { client } = createFlowClient(createAgentTransport(agent), { flows })
  return {
    ...client,
    get threadId() {
      return agent.threadId
    },
  }
}

function createHttpAgent({
  url,
  headers,
  fetch,
  fetchHonorsManualRedirect,
}: AgUiConnection): AbstractAgent {
  return new HttpAgent({ url, headers, fetch, fetchHonorsManualRedirect })
}

/** How much of what was said goes along with a prompt */
const maximumHistory = 100

function createAgentTransport(agent: AbstractAgent): FlowTransport {
  /** What was said in answer to something other than a prompt */
  let saidBeside: Message[] = []

  return async (request, receive, signal) => {
    if (request.type !== 'prompt') {
      const runner = agent.clone() as AbstractAgent
      runner.messages = []
      try {
        return await run(runner, { [CLIENT_MESSAGE_KEY]: { ...request } }, receive)
      } finally {
        saidBeside.push(...toHistory(runner.messages))
      }
    }

    const { messageId, text, shownRevisions, pendingEventIds } = request
    agent.messages = toHistory([...agent.messages, ...saidBeside])
    saidBeside = []
    agent.addMessage({ id: messageId, role: 'user', content: text })
    const forwardedProps = {
      [SHOWN_REVISIONS_KEY]: shownRevisions,
      ...(pendingEventIds && { [PENDING_EVENT_IDS_KEY]: pendingEventIds }),
    }
    return run(agent, forwardedProps, receive, signal)
  }
}

async function run(
  agent: AbstractAgent,
  forwardedProps: Record<string, unknown>,
  receive: (output: TransportOutput) => void,
  signal?: AbortSignal,
): Promise<{ isCancelled: boolean }> {
  const abort = () => {
    agent.abortRun()
    // An agent of another kind may have no way to abort
    void agent.detachActiveRun()
  }
  const { subscriber, outcome } = observeRun(receive)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await agent.runAgent(
      { forwardedProps },
      {
        ...subscriber,
        onRunStartedEvent() {
          // Aborted before there was anything to abort
          if (signal?.aborted) abort()
        },
      },
    )
  } catch (error) {
    if (!signal?.aborted) throw toConnectionError(error)
  } finally {
    signal?.removeEventListener('abort', abort)
  }
  if (signal?.aborted) return { isCancelled: true }
  // An agent resolves whether its run finished, failed, was aborted or just stopped
  if (outcome.error) throw outcome.error
  if (!outcome.isOver) throw toConnectionError(new Error('The stream ended before the run did'))
  return { isCancelled: outcome.isCancelled }
}

/**
 * The words of a conversation, without the calls of tools and what they returned
 *
 * The server knows the Flows as they are now, and results would make each request larger than the last.
 */
function toHistory(messages: readonly Message[]): Message[] {
  const byId = new Map<string, Message>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      const { toolCalls: _toolCalls, ...said } = message
      if (said.content) byId.set(said.id, said)
    } else if (isWritten(message.role)) byId.set(message.id, message)
  }
  const history = [...byId.values()]
  const spoken = history.filter(({ role }) => isSpeaker(role))
  const forgotten = new Set(spoken.slice(0, -maximumHistory))
  return history.filter((message) => !forgotten.has(message))
}

interface RunOutcome {
  /** Finished or cancelled */
  isOver: boolean
  isCancelled: boolean
  error?: FlowError
}

function observeRun(receive: (output: TransportOutput) => void) {
  const outcome: RunOutcome = { isOver: false, isCancelled: false }
  const roles = new Map<string, string>()

  const subscriber: AgentSubscriber = {
    onTextMessageStartEvent({ event }) {
      roles.set(event.messageId, event.role ?? 'assistant')
    },
    onTextMessageContentEvent({ event, textMessageBuffer }) {
      const role = roles.get(event.messageId)
      if (!isSpeaker(role)) return
      const text = textMessageBuffer + event.delta
      receive({ type: 'message', id: event.messageId, role, text })
    },
    onToolCallEndEvent({ event, toolCallName, toolCallArgs }) {
      receive({ type: 'toolCall', id: event.toolCallId, name: toolCallName, input: toolCallArgs })
    },
    onToolCallResultEvent({ event: { toolCallId, content } }) {
      receive({ type: 'toolResult', id: toolCallId, result: readResult(content) })
    },
    onActivitySnapshotEvent({ event }) {
      if (event.activityType === FLOW_ACTIVITY_TYPE) {
        receive({ type: 'flow', snapshot: event.content })
      }
    },
    onCustomEvent({ event: { name, value } }) {
      if (name === FLOW_ERROR_EVENT) receive({ type: 'error', error: value })
      else if (name === CLARIFY_EVENT) receive({ type: 'clarify', clarify: value })
      else if (name.startsWith('intentflow.')) warnInDevelopment(`Ignored the event "${name}"`)
    },
    // How an agent that keeps the history restores a thread
    onMessagesSnapshotEvent({ event }) {
      for (const message of event.messages) {
        if (message.role === 'activity') {
          if (message.activityType === FLOW_ACTIVITY_TYPE) {
            receive({ type: 'flow', snapshot: message.content })
          }
        } else if (isSpeaker(message.role) && typeof message.content === 'string') {
          const { id, role, content } = message
          receive({ type: 'message', id, role, text: content })
        }
      }
    },
    onRunFinishedEvent({ event }) {
      outcome.isOver = true
      outcome.isCancelled = event.outcome?.type === 'cancelled'
    },
    onRunErrorEvent({ event: { code, message } }) {
      if (code === 'abort') outcome.isOver = outcome.isCancelled = true
      else outcome.error = toRunFailure(code, message)
    },
    // The agent rejects as well, except when the error means that the run was aborted
    onRunFailed() {
      outcome.isOver = outcome.isCancelled = true
    },
  }
  return { subscriber, outcome }
}

/** An IntentFlow server sends JSON; another agent may send plain text */
function readResult(content: unknown): unknown {
  if (typeof content !== 'string') return content
  try {
    return JSON.parse(content)
  } catch {
    return content
  }
}

function isWritten(role: string): boolean {
  return role === 'user' || role === 'system' || role === 'developer'
}

function isSpeaker(role: string | undefined): role is 'user' | 'assistant' {
  return role === 'user' || role === 'assistant'
}

function isErrorCode(code: string | undefined): code is ErrorCode {
  return ERROR_CODES.some((known) => known === code)
}

/** Only an IntentFlow server promises that the message of a RUN_ERROR is fit for a user */
function toRunFailure(code: string | undefined, message: string): FlowError {
  if (isErrorCode(code)) return new FlowError(code, message)
  return new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
    details: { ...(code !== undefined && { code }) },
    cause: message,
  })
}

/** An HTTP error keeps the FlowErrorPayload in its body, when it has one */
function toConnectionError(error: unknown): FlowError {
  const { payload, status } = (error ?? {}) as { payload?: unknown; status?: unknown }
  const { data: answer } = flowErrorPayloadSchema.safeParse(payload)
  if (answer) {
    const { code, message, details, ...rest } = answer
    return new FlowError(isErrorCode(code) ? code : 'INTERNAL_ERROR', message, {
      ...rest,
      details: isErrorCode(code) ? details : { ...details, code },
      cause: error,
    })
  }
  // Fetch rejects with a TypeError when there is no connection; anything else is a mistake worth seeing
  if (status === undefined && !(error instanceof TypeError)) {
    warnInDevelopment('The run did not go through', error)
  }
  return new FlowError('SERVICE_UNAVAILABLE', 'The service cannot be reached. Please try again.', {
    ...(typeof status === 'number' && { details: { status } }),
    cause: error,
  })
}
