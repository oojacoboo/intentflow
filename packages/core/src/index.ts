export { defineFlow, parseClientEvent, parseHandlerResult } from './flow.ts'
export type {
  BareEvent,
  ChildMeta,
  ClientEventResult,
  Dispatch,
  EmptySchema,
  EventSchemas,
  EventUnion,
  FlowConfig,
  FlowContext,
  FlowDefinition,
  FlowEntities,
  FlowEntitiesInput,
  FlowEvent,
  FlowEventInput,
  FlowInternalEvent,
  FlowMeta,
  FlowProps,
  FlowPropsInput,
  FlowStateMeta,
  FlowStateValue,
  FollowUpMeta,
  HandlerResultCheck,
  UntypedEvent,
} from './flow.ts'

export {
  acceptedEvents,
  applyEvent,
  canAccept,
  matchesState,
  restoreFromSnapshot,
  restoreMachine,
  startMachine,
  stateMeta,
} from './machine.ts'
export type { ChildFlow, MachineState, ResolvedStateMeta, StateValue } from './machine.ts'

export {
  CLARIFY_EVENT,
  CLIENT_MESSAGE_KEY,
  clarifyPayloadSchema,
  clientMessageSchema,
  createToolNameMap,
  DISPLAY_MODES,
  FLOW_ACTIVITY_TYPE,
  FLOW_ERROR_EVENT,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  PENDING_EVENT_IDS_KEY,
  pendingEventIdsSchema,
  SHOWN_REVISIONS_KEY,
  shownRevisionsSchema,
  SNAPSHOT_VERSION,
  toolName,
} from './protocol.ts'
export type {
  ClarifyOption,
  ClarifyPayload,
  ClientMessage,
  DismissReason,
  DismissRequestReason,
  DisplayMode,
  FlowErrorPayload,
  FlowSnapshot,
  FollowUp,
  RecoveryAction,
  SeenInstance,
} from './protocol.ts'

export { ERROR_CODES, errorStatus, FlowDefinitionError, FlowError } from './errors.ts'
export type { ErrorCategory, ErrorCode, FlowErrorOptions } from './errors.ts'

export { checkPermissions, parsePermissions } from './permissions.ts'
export type { FlowPermissions, PermissionCheck, Session } from './permissions.ts'

export {
  applyPatch,
  assertPropsSchema,
  dropNullOptionals,
  toIssues,
  toToolInputSchema,
} from './schema.ts'
export type { JsonObjectSchema, ObjectSchema, PatchResult, SchemaIssue } from './schema.ts'
