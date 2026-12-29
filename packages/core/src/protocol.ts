import type { StateValue } from 'xstate'
import * as z from 'zod/mini'
import { FlowDefinitionError, type ErrorCategory, type ErrorCode } from './errors.ts'

/** The `v` of every FlowSnapshot */
export const SNAPSHOT_VERSION = 1

export const DISPLAY_MODES = ['inline', 'modal', 'fullscreen', 'sheet'] as const
export type DisplayMode = (typeof DISPLAY_MODES)[number]

export const COLLAPSE_ON = ['same-flow', 'any-flow', 'never'] as const
/** What makes an older Flow in a conversation collapse to a line */
export type CollapseOn = (typeof COLLAPSE_ON)[number]

const DISMISS_REASONS = ['completed', 'cancelled', 'replaced', 'expired', 'error'] as const
/** Why an instance ended */
export type DismissReason = (typeof DISMISS_REASONS)[number]

/** Why an application asks for an instance to end */
export type DismissRequestReason = 'user_cancelled' | 'navigation' | 'timeout'

/** A Flow that can be offered next. Never started without the user asking */
export interface FollowUp {
  intentId: string
  label?: string
  entities?: Record<string, unknown>
}

/** One record of the application's API, such as `{ record: 'order', id: '1001' }` */
export interface RecordReference {
  record: string
  id: string
}

/** Everything that is needed to show one Flow instance. Always complete, never a delta */
export interface FlowSnapshot {
  v: typeof SNAPSHOT_VERSION
  instanceId: string
  intentId: string
  /** The Flow's `meta.title`, so the instance has a name without the definition */
  title: string
  flowVersion?: string
  /** Grows by 1 on every change that can be seen */
  revision: number
  status: 'active' | 'done' | 'dismissed'
  state: StateValue
  /** The machine's whole context. The user can read it, so it holds no secrets */
  context: Record<string, unknown>
  tags: string[]
  /** Client events that the instance accepts now */
  events: string[]
  props: Record<string, unknown>
  /** Set when the instance is done */
  output?: unknown
  displayMode: DisplayMode
  dismissable: boolean
  /** `same-flow` when it is left out */
  collapseOn?: CollapseOn
  /** The record that the Flow is about, once it has one */
  about?: RecordReference
  parentInstanceId?: string
  followUp?: FollowUp
  dismissReason?: DismissReason
  /** ISO 8601 */
  updatedAt: string
}

export interface RecoveryAction {
  type: 'retry' | 'modify' | 'dismiss' | 'invoke'
  label: string
  event?: string
  intentId?: string
  entities?: Record<string, unknown>
}

export interface FlowErrorPayload {
  /** A later version may send a code this one does not know; `category` and `recoverable` still hold */
  code: ErrorCode | (string & {})
  category: ErrorCategory
  /** Safe to show a user */
  message: string
  instanceId?: string
  details?: Record<string, unknown>
  recoverable: boolean
  /** Seconds */
  retryAfter?: number
  recovery?: RecoveryAction[]
}

export interface ClarifyOption {
  label: string
  description?: string
  intentId?: string
  entities?: Record<string, unknown>
  /** The open Flow that this answer takes the place of. Only with an `intentId` */
  replaces?: string
  /** What to send as the user's next prompt when there is no intentId */
  text?: string
}

/** A question back to the user when a prompt could mean several things */
export interface ClarifyPayload {
  message: string
  field?: string
  options?: ClarifyOption[]
}

// Every object is loose, so a field that a later version adds survives an older reader

const identifier = z.string().check(z.minLength(1))
const record = z.record(z.string(), z.unknown())

// An empty record is the value of a machine, or a parallel region, that has no states
const stateValueSchema: z.ZodMiniType<StateValue> = z.union([
  identifier,
  z.record(
    z.string(),
    z.lazy(() => stateValueSchema),
  ),
])

export const flowSnapshotSchema: z.ZodMiniType<FlowSnapshot> = z.looseObject({
  v: z.literal(SNAPSHOT_VERSION),
  instanceId: identifier,
  intentId: identifier,
  title: z.string(),
  flowVersion: z.optional(z.string()),
  revision: z.int().check(z.nonnegative()),
  status: z.enum(['active', 'done', 'dismissed']),
  state: stateValueSchema,
  context: record,
  tags: z.array(z.string()),
  events: z.array(z.string()),
  props: record,
  output: z.optional(z.unknown()),
  displayMode: z.enum(DISPLAY_MODES),
  dismissable: z.boolean(),
  collapseOn: z.optional(z.enum(COLLAPSE_ON)),
  about: z.optional(z.looseObject({ record: identifier, id: identifier })),
  parentInstanceId: z.optional(identifier),
  followUp: z.optional(
    z.looseObject({
      intentId: identifier,
      label: z.optional(z.string()),
      entities: z.optional(record),
    }),
  ),
  dismissReason: z.optional(z.enum(DISMISS_REASONS)),
  updatedAt: z.iso.datetime({ offset: true }),
})

export const flowErrorPayloadSchema: z.ZodMiniType<FlowErrorPayload> = z.looseObject({
  code: identifier,
  category: z.enum(['validation', 'state', 'permission', 'external', 'internal']),
  message: z.string(),
  instanceId: z.optional(identifier),
  details: z.optional(record),
  recoverable: z.boolean(),
  retryAfter: z.optional(z.number().check(z.nonnegative())),
  recovery: z.optional(
    z.array(
      z.looseObject({
        type: z.enum(['retry', 'modify', 'dismiss', 'invoke']),
        label: z.string(),
        event: z.optional(z.string()),
        intentId: z.optional(z.string()),
        entities: z.optional(record),
      }),
    ),
  ),
})

export const clarifyPayloadSchema: z.ZodMiniType<ClarifyPayload> = z.looseObject({
  message: z.string(),
  field: z.optional(z.string()),
  options: z.optional(
    z.array(
      z.looseObject({
        label: z.string(),
        description: z.optional(z.string()),
        intentId: z.optional(z.string()),
        entities: z.optional(record),
        replaces: z.optional(identifier),
        text: z.optional(z.string()),
      }),
    ),
  ),
})

/** The name a model or MCP host sees for a Flow: `order.place` becomes `order_place` */
export function toolName(intentId: string): string {
  const name = intentId.replaceAll('.', '_')
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
    throw new FlowDefinitionError(
      intentId,
      'intentId',
      `the tool name "${name}" must be 1 to 64 letters, digits, "_" or "-"`,
    )
  }
  return name
}

/** Maps each tool name back to its intentId; throws when two intentIds share a tool name */
export function createToolNameMap(intentIds: Iterable<string>): ReadonlyMap<string, string> {
  const intentIdByToolName = new Map<string, string>()
  for (const intentId of intentIds) {
    const name = toolName(intentId)
    const taken = intentIdByToolName.get(name)
    if (taken !== undefined) {
      throw new FlowDefinitionError(
        intentId,
        'intentId',
        `the tool name "${name}" is already used by "${taken}"`,
      )
    }
    intentIdByToolName.set(name, intentId)
  }
  return intentIdByToolName
}
