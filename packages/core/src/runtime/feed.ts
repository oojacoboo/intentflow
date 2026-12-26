import type { ClarifyPayload, FlowError, FlowErrorPayload, FlowSnapshot } from '../index.ts'
import type { ChatMessage, FlowClientState, ToolCall } from './client-types.ts'
import type { ConversationMessage } from './matching/types.ts'

/** What was said and done in a conversation, and the places of its Flows */
export type FeedContent = Pick<
  FlowClientState,
  'messages' | 'toolCalls' | 'clarification' | 'errors'
>

/** Where the answer to one message goes */
export interface Answer {
  /** Adds to a message, which begins with its first piece */
  write: (id: string, delta: string) => void
  say: (text: string) => void
  /** Puts a question into the feed, with its answers */
  ask: (clarify: ClarifyPayload) => void
  startCall: (call: Pick<ToolCall, 'id' | 'name' | 'input'>) => void
  endCall: (id: string, result: unknown) => void
  /** Shows an error at the Flow, or at the end of the feed when that is not there */
  fail: (error: FlowError, instanceId?: string) => void
}

/**
 * The messages of a conversation with the places of its Flows, in the order in which the user reads them
 *
 * What is added stands before the prompts that nobody has answered yet. Lists and entries are replaced and
 * never changed, so whoever shows them sees by the identity what is new.
 */
export function createFeed() {
  let messages: readonly ChatMessage[] = []
  let toolCalls: readonly ToolCall[] = []
  let clarification: ClarifyPayload | undefined
  let errors: Readonly<Record<string, FlowErrorPayload>> = {}
  /** The ids of the prompts that wait for the answers before them */
  const waiting = new Set<string>()
  let live: ReadonlySet<string> = new Set()

  function insert(...entries: ChatMessage[]): void {
    const position = messages.findIndex(({ id }) => waiting.has(id))
    messages = messages.toSpliced(position < 0 ? messages.length : position, 0, ...entries)
  }

  return {
    getContent: (): FeedContent => ({
      messages: messages as ChatMessage[],
      toolCalls: toolCalls as ToolCall[],
      errors,
      ...(clarification && { clarification }),
    }),

    /** What outlasts a reload. An error does not */
    getKept: (): Omit<FeedContent, 'errors'> => ({
      messages: messages as ChatMessage[],
      toolCalls: toolCalls as ToolCall[],
      ...(clarification && { clarification }),
    }),

    /** Starts with what was kept. A call that was at work then has no answer any more */
    restore(content: Omit<FeedContent, 'errors'>): void {
      messages = content.messages
      toolCalls = content.toolCalls.map((call) =>
        call.status === 'running' ? { ...call, status: 'failed' } : call,
      )
      clarification = content.clarification
    },

    /** Gives each inline Flow its place, and takes out what belongs to a Flow that is gone */
    follow(snapshots: readonly FlowSnapshot[]): void {
      const ids = snapshots.map(({ instanceId }) => instanceId)
      live = new Set(ids)
      const isGone = (message: ChatMessage) =>
        message.role === 'flow' && !live.has(message.instanceId)
      if (messages.some(isGone)) messages = messages.filter((message) => !isGone(message))
      for (const { instanceId, displayMode } of snapshots) {
        if (displayMode !== 'inline' || messages.some(isAt(instanceId))) continue
        insert({ id: instanceId, role: 'flow', instanceId })
      }
      for (const instanceId of Object.keys(errors)) {
        if (instanceId !== '' && !live.has(instanceId)) errors = without(errors, instanceId)
      }
    },

    /** Moves Flows to the end, as new entries. Those that stand there already keep their entries */
    move(instanceIds: readonly string[]): void {
      const moved = instanceIds.flatMap((instanceId) => messages.find(isAt(instanceId)) ?? [])
      const answered = messages.filter(({ id }) => !waiting.has(id))
      const last = answered.slice(answered.length - moved.length)
      if (moved.every((entry, index) => entry === last[index])) return
      messages = messages.filter((message) => !moved.includes(message))
      insert(...moved.map(nextEntry))
    },

    /** The user does something, and goes on from the last question and the last error */
    beginAct(): void {
      clarification = undefined
      errors = without(errors, '')
    },

    addPrompt(id: string, text: string): void {
      messages = [...messages, { id, role: 'user', text }]
      waiting.add(id)
    },

    /** What is said from now on comes after this prompt */
    startPrompt(id: string): void {
      waiting.delete(id)
    },

    /** What was said before a prompt */
    getHistory(promptId: string): ConversationMessage[] {
      const position = messages.findIndex(({ id }) => id === promptId)
      return messages
        .slice(0, position)
        .flatMap((message) =>
          message.role === 'flow' ? [] : [{ role: message.role, content: message.text }],
        )
    },

    write(id: string, delta: string): void {
      const position = messages.findIndex((message) => message.id === id)
      const message = messages[position]
      if (!message) {
        if (delta !== '') insert({ id, role: 'assistant', text: delta })
      } else if (message.role !== 'flow') {
        messages = messages.with(position, { ...message, text: message.text + delta })
      }
    },

    /** The question is said, too. Its answers are offered only when the user has not moved on from it */
    ask(id: string, clarify: ClarifyPayload, isOffered: boolean): void {
      insert({ id, role: 'assistant', text: clarify.message })
      if (isOffered) clarification = clarify
    },

    /** Offers the answers to a question again, which stands in the feed already */
    offer(clarify: ClarifyPayload): void {
      clarification = clarify
    },

    startCall(call: Omit<ToolCall, 'status'>): void {
      toolCalls = [...toolCalls, { ...call, status: 'running' }]
    },

    endCall(id: string, result: unknown): void {
      const isFailed = typeof result === 'object' && result !== null && 'error' in result
      toolCalls = toolCalls.map((call) =>
        call.id === id ? { ...call, status: isFailed ? 'failed' : 'done', result } : call,
      )
    },

    /** The answer to a prompt is over, and whatever call it left open too */
    endCalls(messageId: string): void {
      const isLeft = (call: ToolCall) => call.messageId === messageId && call.status === 'running'
      if (!toolCalls.some(isLeft)) return
      toolCalls = toolCalls.map((call) => (isLeft(call) ? { ...call, status: 'failed' } : call))
    },

    fail(error: FlowError, instanceId = error.instanceId): void {
      const payload = error.toPayload()
      errors =
        instanceId !== undefined && live.has(instanceId)
          ? { ...errors, [instanceId]: { ...payload, instanceId } }
          : { ...errors, '': payload }
    },

    clearError(instanceId: string): void {
      errors = without(errors, instanceId)
    },
  }
}

const isAt = (instanceId: string) => (message: ChatMessage) =>
  message.role === 'flow' && message.instanceId === instanceId

/** The entry of a Flow in its next place: `flow_1#2` after `flow_1` */
function nextEntry(message: ChatMessage): ChatMessage {
  if (message.role !== 'flow') return message
  const { id, instanceId } = message
  const place = id === instanceId ? 1 : Number(id.slice(instanceId.length + 1))
  return { ...message, id: `${instanceId}#${place + 1}` }
}

function without<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Readonly<Record<string, Value>> {
  if (!Object.hasOwn(record, key)) return record
  const { [key]: _removed, ...others } = record
  return others
}
