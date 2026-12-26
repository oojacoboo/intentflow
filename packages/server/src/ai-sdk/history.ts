import { shorten, type ConversationMessage } from '@intentflow/core/runtime'
import {
  modelMessageSchema,
  type AssistantModelMessage,
  type ModelMessage,
  type ToolModelMessage,
  type ToolResultPart,
} from 'ai'
import type { StepMessage } from '../model-agent.ts'

/** In characters: how much a model reads of one earlier message, and of all of them */
const maximumMessage = 4000
const maximumConversation = 40_000

export function assertMaxHistory(maxHistory: number): void {
  if (!Number.isInteger(maxHistory) || maxHistory < 0) {
    throw new RangeError('maxHistory must be a whole number of messages')
  }
}

/**
 * The last messages of a conversation, as a model takes them
 *
 * The client sends them, so their length is limited as well as their number: a model costs money for
 * each character.
 */
export function recentTurns(
  messages: readonly ConversationMessage[],
  maximum: number,
): ConversationMessage[] {
  const recent: ConversationMessage[] = []
  let length = 0
  for (const { role, content } of messages.toReversed()) {
    if (content.trim() === '') continue
    const read = shorten(content, maximumMessage)
    length += read.length
    if (recent.length === maximum || length > maximumConversation) break
    recent.unshift({ role, content: read })
  }
  // Some providers refuse a conversation that the assistant starts
  const start = recent.findIndex(({ role }) => role === 'user')
  return start < 0 ? [] : recent.slice(start)
}

type KeptMessage = AssistantModelMessage | ToolModelMessage
type KeptPart = Exclude<KeptMessage['content'], string>[number]

/** What `aiSdkAgent` has the client bring back with the results of a run */
export interface KeptRun {
  /** What the AI SDK made of the run: text, reasoning, calls, and the results of the endpoint's own tools */
  messages: KeptMessage[]
  /** The AI SDK's ids of the calls that the client was shown, in their order. Over AG-UI they have other ids */
  calls: string[]
}

type AssistantStep = Extract<StepMessage, { role: 'assistant' }>
type WireCall = NonNullable<AssistantStep['toolCalls']>[number]

/** A run whose own messages stand in for those that the client has of it */
interface UsableRun extends KeptRun {
  text: string
  isGiven: boolean
}

/**
 * What was done so far for the message that is being answered, as the AI SDK takes it
 *
 * Where a run comes back as it was kept, the model gets its own reasoning again. A run that cannot be used
 * is put together from its text, calls and results.
 */
export function toModelMessages(steps: readonly StepMessage[]): ModelMessage[] {
  const runs = findRuns(steps)
  const messages: ModelMessage[] = []
  let latest: UsableRun | undefined
  for (const step of steps) {
    if (step.role === 'user') {
      messages.push({ role: 'user', content: step.content })
    } else if (step.role === 'tool') {
      const { run, id } = runs.get(step.toolCallId) ?? { id: step.toolCallId }
      if (run && hasResult(run, id)) continue
      const output = { type: 'json', value: step.result } as ToolResultPart['output']
      const { toolName } = step
      messages.push({
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: id, toolName, output }],
      })
    } else {
      const { content, toolCalls = [] } = step
      const run = toolCalls[0] && runs.get(toolCalls[0].id)?.run
      if (run) {
        if (!run.isGiven) messages.push(...run.messages)
        run.isGiven = true
        latest = run
      } else if (toolCalls.length > 0 || !latest?.text.includes(content)) {
        messages.push(rebuilt(step))
      }
    }
  }
  return messages
}

function rebuilt({ content, toolCalls = [] }: AssistantStep): ModelMessage {
  return {
    role: 'assistant',
    content: [
      ...(content === '' ? [] : [{ type: 'text' as const, text: content }]),
      ...toolCalls.map(({ id, name, input }) => ({
        type: 'tool-call' as const,
        toolCallId: id,
        toolName: name,
        input,
      })),
    ],
  }
}

/** By the id that a call has over AG-UI: the run it was made in, when that can be used, and its id there */
function findRuns(steps: readonly StepMessage[]) {
  const assistantSteps = steps.filter((step) => step.role === 'assistant')
  const calls = assistantSteps.flatMap(({ toolCalls = [] }) => toolCalls)
  const found = new Map<string, { run: UsableRun; id: string }>()
  // Every run that another request follows was kept once, so they stand one after the other
  let position = 0
  for (const { kept, toolCalls = [] } of assistantSteps) {
    if (kept === undefined) continue
    const ids = callIdsOf(kept)
    // Without them nobody can tell where the next run starts
    if (!ids) break
    const wireCalls = calls.slice(position, position + ids.length)
    position += ids.length
    const run = toolCalls.some((call) => wireCalls.includes(call))
      ? readRun(kept as { messages?: unknown }, ids, wireCalls)
      : undefined
    if (run) wireCalls.forEach(({ id }, index) => found.set(id, { run, id: ids[index]! }))
  }
  return found
}

function callIdsOf(kept: unknown): string[] | undefined {
  const { calls } = (kept ?? {}) as { calls?: unknown }
  const isList = Array.isArray(calls) && calls.every((id) => typeof id === 'string')
  return isList ? (calls as string[]) : undefined
}

/**
 * The run as it was kept, or undefined when it is not what this agent keeps
 *
 * It comes from a client. So it may hold nothing that makes the AI SDK do something on this server, such as
 * a file to download or a yes to a call, and it has to be about the calls that the client says were made.
 */
function readRun(
  { messages }: { messages?: unknown },
  ids: readonly string[],
  wireCalls: readonly WireCall[],
): UsableRun | undefined {
  if (!Array.isArray(messages)) return undefined
  const read: KeptMessage[] = []
  for (const message of messages) {
    const parsed = modelMessageSchema.safeParse(message)
    if (!parsed.success) return undefined
    const { data } = parsed
    if ((data.role !== 'assistant' && data.role !== 'tool') || !isHarmless(data)) return undefined
    read.push(data)
  }
  const parts = read.flatMap(({ content }): KeptPart[] =>
    typeof content === 'string' ? [] : content,
  )
  const made = parts.flatMap((part) => (part.type === 'tool-call' ? [part] : []))
  const results = parts.flatMap((part) => (part.type === 'tool-result' ? [part.toolCallId] : []))
  const isAboutTheSame =
    new Set(ids).size === ids.length &&
    new Set(results).size === results.length &&
    results.every((id) => ids.includes(id)) &&
    wireCalls.length === ids.length &&
    made.length === ids.length &&
    ids.every((id, index) =>
      made.some(
        ({ toolCallId, toolName }) => toolCallId === id && toolName === wireCalls[index]!.name,
      ),
    )
  if (!isAboutTheSame) return undefined
  const text = read
    .flatMap(({ role, content }) => {
      if (role !== 'assistant') return []
      if (typeof content === 'string') return [content]
      return content.flatMap((part) => (part.type === 'text' ? [part.text] : []))
    })
    .join('')
  return { messages: read, calls: [...ids], text, isGiven: false }
}

/** Whether a message has only what this agent keeps. A file would be downloaded here, and an approval obeyed */
function isHarmless({ content }: KeptMessage): boolean {
  if (typeof content === 'string') return true
  return content.every((part) => {
    if (part.type === 'tool-result') {
      return (
        part.output.type !== 'content' || part.output.value.every(({ type }) => type === 'text')
      )
    }
    return ['text', 'reasoning', 'tool-call'].includes(part.type)
  })
}

const hasResult = ({ messages }: KeptRun, toolCallId: string): boolean =>
  messages.some(
    ({ content }) =>
      typeof content !== 'string' &&
      content.some((part) => part.type === 'tool-result' && part.toolCallId === toolCallId),
  )
