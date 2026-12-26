import * as z from 'zod/mini'
import {
  clarifyPayloadSchema,
  DISPLAY_MODES,
  FlowError,
  toIssues,
  type ClarifyPayload,
  type SchemaIssue,
} from '../index.ts'
import type { ChatMessage, FlowStorage, ToolCall } from './client-types.ts'
import type { FlowRecord } from './records.ts'

/** What outlasts a reload */
export interface StoredConversation {
  messages: ChatMessage[]
  toolCalls: ToolCall[]
  clarification?: ClarifyPayload
  /** In the order of the feed */
  records: FlowRecord[]
}

/** A text with another one is dropped, because nothing is known about it */
const STORED_VERSION = 1

const text = z.string()
const object = z.record(z.string(), z.unknown())
const messageSchema = z.union([
  z.object({ id: text, role: z.enum(['user', 'assistant']), text }),
  z.object({ id: text, role: z.literal('flow'), instanceId: text }),
])
const toolCallSchema = z.object({
  id: text,
  name: text,
  input: z.unknown(),
  status: z.enum(['running', 'done', 'failed']),
  result: z.optional(z.unknown()),
  messageId: text,
})
const conversationSchema = z.object({
  v: z.literal(STORED_VERSION),
  messages: z.array(messageSchema),
  toolCalls: z.array(toolCallSchema),
  clarification: z.optional(clarifyPayloadSchema),
  records: z.array(z.unknown()),
})
const recordSchema: z.ZodMiniType<FlowRecord> = z.object({
  instanceId: text,
  intentId: text,
  flowVersion: z.optional(text),
  revision: z.int(),
  machine: z.unknown(),
  props: object,
  status: z.enum(['active', 'done']),
  displayMode: z.enum(DISPLAY_MODES),
  dismissable: z.boolean(),
  parentInstanceId: z.optional(text),
  childInstanceId: z.optional(text),
  instanceKey: z.optional(text),
  answered: z.record(z.string(), z.int()),
  unfinished: z.optional(text),
  openedAt: text,
  updatedAt: text,
})

export interface KeeperOptions {
  storage: FlowStorage
  key: string
  /** What to keep now */
  collect: () => StoredConversation
  report: (error: FlowError, operation: 'load' | 'save', record?: Partial<FlowRecord>) => void
}

/** Keeps one conversation as one text under a key */
export function createKeeper({ storage, key, collect, report }: KeeperOptions) {
  /** What the storage holds: null for nothing, undefined when that is not known */
  let stored: string | null | undefined
  /** Whether the storage has something that could not be read */
  let isUnreadable = false
  let hasBegun = false
  let isWriting = false
  let hasNews = false
  let hasFailed = false

  function accept(found: string | null): StoredConversation | undefined {
    stored = found
    if (found === null) return undefined
    const { data: conversation, error } = conversationSchema.safeParse(parseJson(found))
    if (!conversation) {
      report(unreadable(`The text under "${key}"`, toIssues(error)), 'load')
      return undefined
    }
    const { messages, toolCalls, clarification } = conversation
    const records = conversation.records.flatMap((given) => {
      const { data: record, error: fault } = recordSchema.safeParse(given)
      if (record) return [record]
      report(unreadable(`A Flow under "${key}"`, toIssues(fault)), 'load', namesOf(given))
      return []
    })
    return { messages, toolCalls, ...(clarification && { clarification }), records }
  }

  function failToRead(cause: unknown): undefined {
    isUnreadable = true
    report(
      new FlowError('SERVICE_UNAVAILABLE', 'What was kept here could not be read.', { cause }),
      'load',
    )
  }

  async function write(): Promise<void> {
    isWriting = true
    while (hasNews) {
      // What happens at once goes into one text
      // oxlint-disable-next-line no-await-in-loop -- one write at a time
      await Promise.resolve()
      hasNews = false
      try {
        const next = toText(collect())
        if (next === stored) continue
        // oxlint-disable-next-line no-await-in-loop
        await (next === null ? storage.removeItem(key) : storage.setItem(key, next))
        stored = next
        hasFailed = false
      } catch (cause) {
        // The next change tries it again, and nobody has to hear of each time
        if (!hasFailed) {
          report(
            new FlowError('SERVICE_UNAVAILABLE', 'This could not be kept for later.', { cause }),
            'save',
          )
        }
        hasFailed = true
      }
    }
    isWriting = false
  }

  function save(): void {
    if (!hasBegun) return
    hasNews = true
    if (!isWriting) void write()
  }

  return {
    /** What was kept, at once when the storage answers at once */
    read(): StoredConversation | undefined | Promise<StoredConversation | undefined> {
      try {
        const found = storage.getItem(key)
        if (typeof found === 'string' || found === null || found === undefined) {
          return accept(found ?? null)
        }
        return found.then((late) => accept(late ?? null)).catch(failToRead)
      } catch (thrown) {
        return failToRead(thrown)
      }
    },

    /** From now on it writes. Called when the client has taken in what was read */
    begin(): void {
      hasBegun = true
      // What nobody could read stays until there is something new to keep
      if (isUnreadable) stored = toText(collect())
      else save()
    },

    /** Writes what there is to keep now. Of all that changes during a write, only the last state is written */
    save,
  }
}

/** Null when there is nothing to keep */
function toText(conversation: StoredConversation): string | null {
  const { messages, records } = conversation
  if (messages.length === 0 && records.length === 0) return null
  return JSON.stringify({ v: STORED_VERSION, ...conversation })
}

function parseJson(found: string): unknown {
  try {
    return JSON.parse(found)
  } catch {
    return undefined
  }
}

function namesOf(given: unknown): Partial<FlowRecord> {
  const { intentId, instanceId } = (given ?? {}) as Record<string, unknown>
  return {
    ...(typeof intentId === 'string' && { intentId }),
    ...(typeof instanceId === 'string' && { instanceId }),
  }
}

function unreadable(what: string, issues: SchemaIssue[]): FlowError {
  const cause = new Error(`${what} cannot be read: ${JSON.stringify(issues)}`)
  return new FlowError('INTERNAL_ERROR', 'What was kept here could not be read.', { cause })
}
