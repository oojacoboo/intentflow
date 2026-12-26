import type { ClarifyPayload, JsonObjectSchema, StateValue } from '@intentflow/core'
import type { ToolDefinition } from '../registry.ts'

export interface ConversationMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface ActiveFlowEvent {
  type: string
  /** JSON Schema of the payload; absent for an event without one */
  inputSchema?: JsonObjectSchema
}

/** The Flow the user is most likely talking about */
export interface ActiveFlow {
  instanceId: string
  intentId: string
  title: string
  state: StateValue
  /** What the user sees, with the ids that their words stand for: "my Visa" is one of the payments here */
  props: Record<string, unknown>
  /** What the user has chosen so far, among other things the machine keeps */
  context: Record<string, unknown>
  /** The client events it accepts now */
  events: ActiveFlowEvent[]
  dismissable: boolean
  /** Asking for it again puts a new one in its place, so there is nothing to lose. See `instanceKey` */
  isReplaceable?: boolean
  /** The Flow that opened it and waits for it */
  parent?: { intentId: string; title: string }
}

export interface MatchInput {
  text: string
  /** Earlier turns, oldest first */
  messages: ConversationMessage[]
  /** The Flows the user may start now */
  tools: ToolDefinition[]
  activeFlow?: ActiveFlow
  /** What else is open and can take an event, the last one changed first. Empty while an overlay covers them */
  otherFlows?: ActiveFlow[]
  signal?: AbortSignal
}

/** An intent that the message may ask for, with the entities read from it */
export interface IntentCandidate {
  intentId: string
  /** From 0 to 1; how sure this matcher is, not comparable between matchers */
  confidence: number
  entities: Record<string, unknown>
}

export type MatchResult =
  /** Best first */
  | { type: 'candidates'; candidates: IntentCandidate[] }
  /** Acts on the active Flow. Without a confidence, the matcher is sure */
  | {
      type: 'event'
      event: { type: string } & Record<string, unknown>
      /** One of `otherFlows` that takes the event instead */
      instanceId?: string
      confidence?: number
    }
  | {
      type: 'dismiss'
      then?: { intentId: string; entities: Record<string, unknown> }
      confidence?: number
    }
  | { type: 'clarify'; clarify: ClarifyPayload }
  | { type: 'reply'; text: string }

/** Finds the intent a message asks for, or what it does in an open Flow. Its answer is checked before it counts */
export interface IntentMatcher {
  match(input: MatchInput): Promise<MatchResult>
}
