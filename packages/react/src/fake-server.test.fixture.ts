import { EventType, PROTOCOL_VERSION, type Event, type RunAgentInput } from '@ag-ui/core'
import {
  CLARIFY_EVENT,
  FLOW_ACTIVITY_TYPE,
  FLOW_ERROR_EVENT,
  FlowError,
  type ClarifyPayload,
  type ClientMessage,
  type ErrorCode,
  type FlowErrorOptions,
  type FlowSnapshot,
} from '@intentflow/core'

export type FakeAnswer = (
  message: ClientMessage | undefined,
  input: RunAgentInput,
) => Iterable<Event> | AsyncIterable<Event>

/** An agent endpoint that answers each run with the scripted events, over the real event stream format */
export function createFakeServer(answer: FakeAnswer) {
  const inputs: RunAgentInput[] = []
  return {
    /** What each run sent, in order */
    inputs,
    messages: () =>
      inputs.map(({ forwardedProps }) => forwardedProps?.intentflow as ClientMessage | undefined),
    fetch: async (_url: string, { body, signal }: RequestInit): Promise<Response> => {
      const input = JSON.parse(body as string) as RunAgentInput
      inputs.push(input)
      const encoder = new TextEncoder()
      const events = runEvents(answer, input)[Symbol.asyncIterator]()
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () => {
            controller.error(new DOMException('Aborted', 'AbortError'))
          })
        },
        async pull(controller) {
          const { done, value } = await events.next()
          if (signal?.aborted) return
          if (done) controller.close()
          else controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    },
  }
}

/** Ends the stream where it is, without RUN_FINISHED */
export const cutOff = { type: 'CUT_OFF' } as unknown as Event

async function* runEvents(answer: FakeAnswer, input: RunAgentInput): AsyncGenerator<Event> {
  const { threadId, runId } = input
  yield { type: EventType.RUN_STARTED, threadId, runId, protocolVersion: PROTOCOL_VERSION }
  for await (const event of answer(
    input.forwardedProps?.intentflow as ClientMessage | undefined,
    input,
  )) {
    if (event === cutOff) return
    yield event
    if (event.type === EventType.RUN_ERROR) return
  }
  yield { type: EventType.RUN_FINISHED, threadId, runId }
}

export function flowEvent(snapshot: FlowSnapshot): Event {
  return {
    type: EventType.ACTIVITY_SNAPSHOT,
    messageId: snapshot.instanceId,
    activityType: FLOW_ACTIVITY_TYPE,
    content: { ...snapshot },
    replace: true,
  }
}

export function customEvent(name: string, value: unknown): Event {
  return { type: EventType.CUSTOM, name, value }
}

export function errorEvent(code: ErrorCode, message: string, options?: FlowErrorOptions): Event {
  return customEvent(FLOW_ERROR_EVENT, new FlowError(code, message, options).toPayload())
}

export function clarifyEvent(clarify: ClarifyPayload): Event {
  return customEvent(CLARIFY_EVENT, clarify)
}

export function textEvents(messageId: string, ...deltas: string[]): Event[] {
  return [
    { type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' },
    ...deltas.map((delta): Event => ({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta })),
    { type: EventType.TEXT_MESSAGE_END, messageId },
  ]
}

export function toolCallEvents(toolCallId: string, name: string, input: object): Event[] {
  return [
    { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: name },
    { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: JSON.stringify(input) },
    { type: EventType.TOOL_CALL_END, toolCallId },
  ]
}

export function toolResultEvent(toolCallId: string, content: string): Event {
  const messageId = `result-${toolCallId}`
  return { type: EventType.TOOL_CALL_RESULT, messageId, toolCallId, content, role: 'tool' }
}

export function runErrorEvent(message: string, code?: string): Event {
  return { type: EventType.RUN_ERROR, message, ...(code !== undefined && { code }) }
}
