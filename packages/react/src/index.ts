'use client'

export { createAgUiClient } from './agui-client.ts'
export type { AgUiClient, AgUiClientOptions } from './agui-client.ts'

export { createFlowClient } from './flow-client.ts'
export type { ConnectedFlowClient, FlowClientOptions } from './flow-client.ts'
export type {
  ChatMessage,
  FlowClient,
  FlowClientEvent,
  FlowClientState,
  FlowTransport,
  InvokeOptions,
  ToolCall,
  TransportOutput,
  TransportRequest,
} from './client.ts'

export { createClientRegistry } from './registry.ts'
export type { ClientRegistry, FlowComponent } from './registry.ts'

export { FlowProvider, IntentFlowProvider } from './provider.tsx'
export type { FlowProviderProps, IntentFlowProviderProps } from './provider.tsx'
export type { FlowErrorFallbackProps, FlowFallbacks, FlowPlatform } from './context.ts'

export { FlowHost } from './flow-host.tsx'
export type { FlowHostContainerProps, FlowHostProps } from './flow-host.tsx'
export { FlowRenderer } from './flow-renderer.tsx'
export type { FlowRendererProps } from './flow-renderer.tsx'
export { FlowErrorBoundary } from './flow-error-boundary.tsx'
export type { FlowErrorBoundaryProps } from './flow-error-boundary.tsx'
export { FlowErrorFallback, UnknownFlowFallback } from './fallbacks.tsx'

export {
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
  useRenderContext,
} from './hooks.ts'
export type { FlowInstance, FlowState, IntentFlow, RenderContext } from './hooks.ts'
