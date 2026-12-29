import { flowSnapshotSchema, type FlowErrorPayload } from '@intentflow/core'
import type { FlowRecord } from '@intentflow/core/runtime'
import * as z from 'zod'

/** The tool that the view calls; hosts hide it from the model */
export const RUN_TOOL = 'flow_ui_run'

/**
 * Key of a tool result's `_meta` that holds what the view needs to run the Flow
 *
 * MCP Apps hosts pass `_meta` to the view and not to the model.
 */
export const VIEW_META_KEY = 'ing.intentflow/view'

/** Key of a tool result's `_meta` that holds the snapshot of its Flow, for the view and for programs */
export const FLOW_META_KEY = 'ing.intentflow/flow'

/** Key of `_meta` on an error: whether it is written for the model, so that the view does not show it to the user */
export const FOR_MODEL_META_KEY = 'ing.intentflow/forModel'

/** Key of a call's `_meta` with which ChatGPT names the conversation */
export const SESSION_META_KEY = 'openai/session'

const object = z.record(z.string(), z.unknown())

/** The engine reads the machine, and drops a record that its Flow does not know */
export const recordSchema = z
  .looseObject({
    instanceId: z.string(),
    intentId: z.string(),
    props: object,
    status: z.enum(['active', 'done']),
    answered: z.record(z.string(), z.int()),
    openedAt: z.string(),
  })
  .transform((record) => record as unknown as FlowRecord)

export const recordsSchema = z.array(recordSchema)

export const viewMetaSchema = z.object({
  /** What `flow_ui_run` asks for. The view keeps it in memory only */
  token: z.string(),
  /** The Flow that the call opened, and its children */
  records: recordsSchema,
  /** The events that have a handler, by intentId, for every Flow that the caller may use */
  handles: z.record(z.string(), z.array(z.string())),
  /** The intentIds of Flows whose handlers change nothing */
  readOnly: z.array(z.string()),
  /** Set when an event that can change something is for the user alone, because this host cannot ask them about it */
  leavesLastStep: z.boolean().optional(),
  /** Name of the MCP server. Views of different servers can share an origin */
  server: z.string(),
  /** The Flow that this one takes the place of */
  replaces: z.string().optional(),
  /** The conversation, where the host names it */
  session: z.string().optional(),
})
export type ViewMeta = z.infer<typeof viewMetaSchema>

/** What the view sends, besides its token */
export const runRequestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hydrate'),
    intentId: z.string(),
    entities: object,
    parent: z.optional(flowSnapshotSchema),
  }),
  z.object({
    type: z.literal('handle'),
    intentId: z.string(),
    instanceId: z.string(),
    parentInstanceId: z.string().optional(),
    event: z.looseObject({ type: z.string() }),
    props: object,
    context: object,
    state: z.union([z.string(), object]),
    idempotencyKey: z.string(),
  }),
  z.object({
    type: z.literal('read'),
    /** A Flow about such a record, which says who may read it */
    intentId: z.string(),
    id: z.string().min(1),
  }),
])
export type RunRequest = z.input<typeof runRequestSchema>

/** What the view gets back as `structuredContent`. The result is null when a handler answered nothing, and a record is its `value` */
export type RunAnswer = { result: object | null } | { error: FlowErrorPayload }
