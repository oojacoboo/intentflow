/** What an application defines, how a request is judged, and what both ends of a turn with a model share */

export {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
} from '../definitions.ts'
export type {
  ChildDoneEvent,
  EventHandler,
  EventHandlers,
  HandledInstance,
  HandlerInput,
  HandlerResult,
  HandlersDefinition,
  HydrateInput,
  HydrationErrorOptions,
  HydratorDefinition,
  IntentConfig,
  IntentDefinition,
  RegisteredHandler,
  WhenUnmatched,
} from '../definitions.ts'

export { createRegistry } from '../registry.ts'
export type {
  CapabilityManifest,
  FlowFilter,
  FlowRegistration,
  FlowRegistry,
  RecordReader,
  RegisteredFlow,
  RegistryConfig,
  SearchResult,
  ToolDefinition,
  ToolFilter,
} from '../registry.ts'

export { leftOver, READING_FIELDS, takeReading, withReading } from '../reading.ts'
export type { Reading } from '../reading.ts'
export { REPLACES_OVER_MCP, takeReplaces, withReplaces } from '../replaces.ts'
export type { Decision } from '../gate.ts'

export { hasConsequences, openingHasConsequences } from '../consequences.ts'
export type { ConsequencesInput, FlowReader } from '../consequences.ts'

export type {
  AgentTool,
  AgentToolError,
  AgentToolResult,
  AgentTurn,
  ConsequentialEvents,
  FlowAgent,
  FlowDescription,
  FlowEventDescription,
} from '../agent/types.ts'
export { createWording } from '../agent/wording.ts'
export type { Wording } from '../agent/wording.ts'
export { inputDoesNotFit } from '../agent/question.ts'
export { eventLabel } from '../event-label.ts'

export { embeddingMatcher } from '../matching/embedding.ts'
export type { Embed, EmbeddingMatcherOptions } from '../matching/embedding.ts'
export { hybridMatcher } from '../matching/hybrid.ts'
export type { HybridMatcherOptions } from '../matching/hybrid.ts'
export { keywordMatcher } from '../matching/keyword.ts'
export type {
  ActiveFlow,
  ActiveFlowEvent,
  ConversationMessage,
  IntentCandidate,
  IntentMatcher,
  MatchInput,
  MatchResult,
} from '../matching/types.ts'

// For a matcher that asks a model, and for the other packages of IntentFlow, which build on the same rules
export {
  clarificationSchema,
  oneOfTools,
  readClarification,
  recordOf,
} from '../matching/clarification.ts'
export { askToDo, askToOpen, notPossibleNow } from '../matching/questions.ts'
export type { AnswerFlow } from '../matching/questions.ts'
export { withoutDemands } from '../matching/tool-schema.ts'
export { CLARIFY_TOOL, DISMISS_TOOL, EVENT_TOOL_PREFIX } from '../registry.ts'
export { MAXIMUM_SCREEN, shorten } from '../shorten.ts'
export { isClearRefusal, runHandler, runHydrator } from '../run.ts'
export type { RunLimits } from '../run.ts'
export { assertDelay, untilAborted, withTimeLimit } from '../time-limit.ts'
export type { TimeLimitOptions } from '../time-limit.ts'
