import { clientMessageSchema, type FlowErrorPayload, type FlowSnapshot } from '@intentflow/core'
import * as z from 'zod'

/** The tool the rendered view calls; hosts hide it from the model */
export const UI_EVENT_TOOL = 'flow_ui_event'

/**
 * Key of a tool result's `_meta` that holds the view tokens, by instanceId
 *
 * MCP Apps hosts pass `_meta` to the view and not to the model, so whoever sends a token back is the
 * view the user looks at.
 */
export const VIEW_TOKENS_META_KEY = 'ing.intentflow/viewTokens'

/** What the view sends: the tokens of the instances it shows, and one message of the Flow protocol */
export const uiRequestSchema = z.object({
  viewTokens: z.array(z.string().max(1000)).max(100).default([]),
  // Advertised as any object, because JSON Schema has no words for what core checks here
  message: z
    .record(z.string(), z.unknown())
    .transform((message): unknown => message)
    .pipe(clientMessageSchema),
})

/** What the view gets back as `structuredContent` */
export interface UiAnswer {
  /** Each instance that changed, as it is now; for a sync, every live one the view shows */
  snapshots: FlowSnapshot[]
  errors: FlowErrorPayload[]
}
