import type { StateValue } from 'xstate'
import * as z from 'zod/mini'
import { FlowDefinitionError, type ErrorCategory, type ErrorCode } from './errors.ts'

/** AG-UI activity type that carries a FlowSnapshot; the activity's messageId is the instanceId */
export const FLOW_ACTIVITY_TYPE = 'intentflow.flow'
/** AG-UI custom event name that carries a FlowErrorPayload */
export const FLOW_ERROR_EVENT = 'intentflow.error'
/** AG-UI custom event name that carries a ClarifyPayload */
export const CLARIFY_EVENT = 'intentflow.clarify'
/** Key of `RunAgentInput.forwardedProps` that carries a ClientMessage */
export const CLIENT_MESSAGE_KEY = 'intentflow'
/**
 * Key of `RunAgentInput.forwardedProps` that carries, with a prompt, the revision of each Flow that was
 * on the user's screen when they wrote it
 */
export const SHOWN_REVISIONS_KEY = 'intentflowShownRevisions'
/**
 * Key of `RunAgentInput.forwardedProps` that carries, with a prompt, the eventIds of what the user had
 * done before they wrote it, and the server had not answered yet
 */
export const PENDING_EVENT_IDS_KEY = 'intentflowPendingEventIds'
/** The `v` of every FlowSnapshot */
export const SNAPSHOT_VERSION = 1

export const DISPLAY_MODES = ['inline', 'modal', 'fullscreen', 'sheet'] as const
export type DisplayMode = (typeof DISPLAY_MODES)[number]

const DISMISS_REASONS = ['completed', 'cancelled', 'replaced', 'expired', 'error'] as const
/** Why the server ended an instance */
export type DismissReason = (typeof DISMISS_REASONS)[number]

const DISMISS_REQUEST_REASONS = ['user_cancelled', 'navigation', 'timeout'] as const
/** Why a client asks for an instance to end */
export type DismissRequestReason = (typeof DISMISS_REQUEST_REASONS)[number]

/** A Flow the client can offer next. Never started without the user asking */
export interface FollowUp {
  intentId: string
  label?: string
  entities?: Record<string, unknown>
}

/** Everything a client needs to render one Flow instance. Always complete, never a delta */
export interface FlowSnapshot {
  v: typeof SNAPSHOT_VERSION
  instanceId: string
  intentId: string
  /** The Flow's `meta.title`, so a client can name the instance without the definition */
  title: string
  flowVersion?: string
  /** Grows by 1 on every change; clients drop an older one */
  revision: number
  status: 'active' | 'done' | 'dismissed'
  state: StateValue
  /** The machine's whole context. The client sees it, so it holds no secrets */
  context: Record<string, unknown>
  tags: string[]
  /** Client events the instance accepts now */
  events: string[]
  props: Record<string, unknown>
  /** Set when the instance is done */
  output?: unknown
  displayMode: DisplayMode
  dismissable: boolean
  parentInstanceId?: string
  followUp?: FollowUp
  dismissReason?: DismissReason
  /** Client eventIds applied up to this revision */
  ackEventIds?: string[]
  /** ISO 8601 */
  updatedAt: string
}

/**
 * What the user had before them when they acted on an instance
 *
 * When something else has changed the instance since, the server refuses the action with STATE_CONFLICT
 * and sends the snapshot as it is now. An action without `expectedRevision` applies to whatever the
 * instance has become.
 */
export interface SeenInstance {
  /** The `revision` of the snapshot that was on the user's screen */
  expectedRevision?: number
  /**
   * The eventIds of what the user had done before, and the server had not answered yet
   *
   * What those changed is no conflict. One that was sent to another instance counts as well: a choice in
   * a child Flow ends it, which changes its parent.
   */
  pendingEventIds?: string[]
}

/** What a client puts in `forwardedProps.intentflow`; a run without one is a prompt */
export type ClientMessage =
  | ({
      type: 'event'
      eventId: string
      instanceId: string
      event: { type: string } & Record<string, unknown>
    } & SeenInstance)
  | ({
      type: 'dismiss'
      eventId: string
      instanceId: string
      reason?: DismissRequestReason
    } & SeenInstance)
  | {
      type: 'invoke'
      eventId: string
      intentId: string
      entities?: Record<string, unknown>
      displayMode?: DisplayMode
    }
  | { type: 'sync' }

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
  eventId?: string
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
const revision = z.int().check(z.nonnegative())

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
  revision,
  status: z.enum(['active', 'done', 'dismissed']),
  state: stateValueSchema,
  context: record,
  tags: z.array(z.string()),
  events: z.array(z.string()),
  props: record,
  output: z.optional(z.unknown()),
  displayMode: z.enum(DISPLAY_MODES),
  dismissable: z.boolean(),
  parentInstanceId: z.optional(identifier),
  followUp: z.optional(
    z.looseObject({
      intentId: identifier,
      label: z.optional(z.string()),
      entities: z.optional(record),
    }),
  ),
  dismissReason: z.optional(z.enum(DISMISS_REASONS)),
  ackEventIds: z.optional(z.array(z.string())),
  updatedAt: z.iso.datetime({ offset: true }),
})

/** What `forwardedProps.intentflowPendingEventIds` holds */
export const pendingEventIdsSchema: z.ZodMiniType<string[]> = z.array(identifier)

const seenInstance = {
  expectedRevision: z.optional(revision),
  pendingEventIds: z.optional(pendingEventIdsSchema),
}

export const clientMessageSchema: z.ZodMiniType<ClientMessage> = z.discriminatedUnion('type', [
  z.looseObject({
    type: z.literal('event'),
    eventId: identifier,
    instanceId: identifier,
    event: z.looseObject({ type: identifier }),
    ...seenInstance,
  }),
  z.looseObject({
    type: z.literal('dismiss'),
    eventId: identifier,
    instanceId: identifier,
    reason: z.optional(z.enum(DISMISS_REQUEST_REASONS)),
    ...seenInstance,
  }),
  z.looseObject({
    type: z.literal('invoke'),
    eventId: identifier,
    intentId: identifier,
    entities: z.optional(record),
    displayMode: z.optional(z.enum(DISPLAY_MODES)),
  }),
  z.looseObject({ type: z.literal('sync') }),
])

/** What `forwardedProps.intentflowShownRevisions` holds: a revision for each instanceId */
export const shownRevisionsSchema: z.ZodMiniType<Record<string, number>> = z.record(
  identifier,
  revision,
)

export const flowErrorPayloadSchema: z.ZodMiniType<FlowErrorPayload> = z.looseObject({
  code: identifier,
  category: z.enum(['validation', 'state', 'permission', 'external', 'internal']),
  message: z.string(),
  instanceId: z.optional(identifier),
  eventId: z.optional(identifier),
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
