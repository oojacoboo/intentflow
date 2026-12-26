import type { FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import type { FlowClient, FlowClientState } from '@intentflow/core/runtime'
import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import type { ClientRegistry } from './registry.ts'

/** Where the Flows are rendered; `mcp` is the view inside an MCP host */
export type FlowPlatform = 'web' | 'native' | 'mcp'

export interface FlowErrorFallbackProps {
  error: unknown
  /** Renders the Flow again, and imports its component again when that is what failed */
  retry: () => void
}

/** What stands in for a Flow's component. Each may use the hooks of the Flow it stands in for */
export interface FlowFallbacks {
  /** The registry has no component for the intent */
  unknown?: ComponentType
  /** The component threw, or its import failed */
  error?: ComponentType<FlowErrorFallbackProps>
  /** The component is loading; nothing by default */
  loading?: ComponentType
}

export interface IntentFlowContextValue {
  client: FlowClient
  registry: ClientRegistry
  platform: FlowPlatform
  fallbacks: FlowFallbacks
}

export const IntentFlowContext = createContext<IntentFlowContextValue | null>(null)

/** The live instance that the hooks of a Flow component read */
export interface FlowContextValue {
  client: FlowClient
  snapshot: FlowSnapshot
  error: FlowErrorPayload | undefined
  isPending: boolean
}

export const FlowContext = createContext<FlowContextValue | null>(null)

export function useIntentFlowContext(user: string): IntentFlowContextValue {
  const context = useContext(IntentFlowContext)
  if (!context) throw new Error(`${user} must be used inside <IntentFlowProvider>`)
  return context
}

export function useFlowContext(hook: string): FlowContextValue {
  const context = useContext(FlowContext)
  if (!context) {
    throw new Error(
      `${hook} must be used inside a Flow, which <FlowHost>, <FlowRenderer> or <FlowProvider> renders`,
    )
  }
  return context
}

/** Follows one part of the client's state; `select` must return the same value until that part changes */
export function useClientState<Selected>(
  client: FlowClient,
  select: (state: FlowClientState) => Selected,
): Selected {
  const subscribe = useCallback((listener: () => void) => client.subscribe(listener), [client])
  const getSelected = () => select(client.getState())
  return useSyncExternalStore(subscribe, getSelected, getSelected)
}
