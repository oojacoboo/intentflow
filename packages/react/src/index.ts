'use client'

export { createFlowClient } from '@intentflow/core/runtime'
export type {
  ChatMessage,
  FlowClient,
  FlowClientEvent,
  FlowClientOptions,
  FlowClientState,
  InvokeOptions,
  ToolCall,
} from '@intentflow/core/runtime'

export { agUiAgent } from './agui-agent.ts'
export type { AgUiAgentOptions } from './agui-agent.ts'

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
  useCollapsedFlows,
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
  useRenderContext,
} from './hooks.ts'
export type { FlowInstance, FlowState, IntentFlow, RenderContext } from './hooks.ts'
