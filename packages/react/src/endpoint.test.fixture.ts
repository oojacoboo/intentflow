import { EventType, type Event, type RunAgentInput } from '@ag-ui/core'
import type { AgentTurn } from '@intentflow/core/runtime'

export type Answer = readonly Event[] | Response | Error

/** Of every request, what went out */
export interface SentRequest {
  url: string
  headers: Record<string, string>
  body: RunAgentInput
}

/** An AG-UI endpoint that gives these answers in turn, and the last one again after that */
export function createEndpoint(...answers: readonly Answer[]) {
  const sent: SentRequest[] = []
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(init.body as string) as RunAgentInput
    sent.push({ url, headers: Object.fromEntries(new Headers(init.headers)), body })
    const answer = answers[Math.min(sent.length, answers.length) - 1] ?? []
    if (answer instanceof Error) throw answer
    if (answer instanceof Response) return answer.clone()
    return streamOf([
      { type: EventType.RUN_STARTED, threadId: body.threadId, runId: body.runId },
      ...answer,
    ])
  }
  return { fetch, sent }
}

const streamOf = (events: readonly Event[]): Response =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

export const says = (text: string, messageId = 'said'): Event[] => [
  { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text },
  { type: EventType.TEXT_MESSAGE_END, messageId },
]

export const thinks = (text: string, messageId: string): Event[] => [
  { type: EventType.REASONING_MESSAGE_START, messageId, role: 'reasoning' },
  { type: EventType.REASONING_MESSAGE_CONTENT, messageId, delta: text },
  { type: EventType.REASONING_MESSAGE_END, messageId },
]

export const calls = (
  toolCallId: string,
  name: string,
  input: unknown = {},
  parentMessageId = 'step',
): Event[] => [
  { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: name, parentMessageId },
  {
    type: EventType.TOOL_CALL_ARGS,
    toolCallId,
    delta: typeof input === 'string' ? input : JSON.stringify(input),
  },
  { type: EventType.TOOL_CALL_END, toolCallId },
]

export const answers = (toolCallId: string, content: string): Event => ({
  type: EventType.TOOL_CALL_RESULT,
  messageId: `result-of-${toolCallId}`,
  toolCallId,
  content,
})

/** Names the calls that it leaves open, unless none are given */
export const finishes = (...pendingToolCallIds: string[]): Event => ({
  type: EventType.RUN_FINISHED,
  threadId: 'thread-1',
  runId: 'run-1',
  outcome: {
    type: 'success',
    ...(pendingToolCallIds.length > 0 && { pendingToolCallIds }),
  },
})

export const fails = (message: string, code?: string): Event => ({
  type: EventType.RUN_ERROR,
  message,
  ...(code !== undefined && { code }),
})

/** A turn whose tools note what they were given, and what the user is shown of the rest */
export function createTurn(changes: Partial<AgentTurn> = {}) {
  const written: string[] = []
  const executed: [string, unknown][] = []
  const shown: { name: string; input: unknown; result: unknown }[] = []
  const toolNamed = (name: string): AgentTurn['tools'][number] => ({
    name,
    description: `Does ${name}`,
    inputSchema: { type: 'object', properties: {} },
    execute: async (input) => {
      executed.push([name, input])
      return { notice: `${name} ${executed.length}` }
    },
  })
  const turn: AgentTurn = {
    text: 'A large latte, please',
    messages: [],
    conversation: 1,
    signal: new AbortController().signal,
    tools: ['order_place', 'send_event'].map(toolNamed),
    flows: [],
    write: (text) => void written.push(text),
    runTool: async (name, input, work) => {
      const result = await work()
      shown.push({ name, input, result })
      return result
    },
    ...changes,
  }
  return { turn, toolNamed, written, executed, shown }
}
