export { defineEventHandlers, defineHydrator, defineIntent, HydrationError } from './definitions.ts'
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
} from './definitions.ts'

export { createRegistry } from './registry.ts'
export type {
  CapabilityManifest,
  FlowFilter,
  FlowRegistration,
  FlowRegistry,
  RegisteredFlow,
  RegistryConfig,
  SearchResult,
  ToolDefinition,
  ToolFilter,
} from './registry.ts'

export { createMemoryStore } from './store.ts'
export type { InstanceRecord, InstanceStore, ProcessedEvent } from './store.ts'

export { createFlowServer } from './flow-server.ts'
export type { FlowServer, FlowServerOptions, GetInput } from './flow-server.ts'
export type { DismissInput, ErrorInfo, InvokeInput, SendInput, SyncInput } from './engine.ts'
export type { FlowOutput, StepName } from './output.ts'
export type { PromptInput } from './prompt.ts'
export type { WatchedOutput, WatchInput } from './watchers.ts'

export type {
  AgentTool,
  AgentToolError,
  AgentToolResult,
  AgentTurn,
  ConsequentialEvents,
  FlowAgent,
  FlowDescription,
  FlowEventDescription,
} from './agent/types.ts'
export { hasConsequences, openingHasConsequences } from './consequences.ts'
export type { ConsequencesInput } from './consequences.ts'
export { createWording } from './agent/wording.ts'
export type { Wording } from './agent/wording.ts'

export { embeddingMatcher } from './matching/embedding.ts'
export type { Embed, EmbeddingMatcherOptions } from './matching/embedding.ts'
export { hybridMatcher } from './matching/hybrid.ts'
export type { HybridMatcherOptions } from './matching/hybrid.ts'
export { keywordMatcher } from './matching/keyword.ts'
export type {
  ActiveFlow,
  ActiveFlowEvent,
  ConversationMessage,
  IntentCandidate,
  IntentMatcher,
  MatchInput,
  MatchResult,
} from './matching/types.ts'

export { createAgentHandler, createLocalAgent, runAgent } from './agui.ts'
export type { AgentHandlerOptions, AgUiEvent, CorsOptions, LocalAgentOptions } from './agui.ts'
