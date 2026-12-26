import type { FlowClient } from '@intentflow/core/runtime'
import { useMemo, type ReactNode } from 'react'
import {
  FlowContext,
  IntentFlowContext,
  useClientState,
  useIntentFlowContext,
  type FlowFallbacks,
  type FlowPlatform,
} from './context.ts'
import type { ClientRegistry } from './registry.ts'

export interface IntentFlowProviderProps {
  client: FlowClient
  registry: ClientRegistry
  /** Defaults to `web` */
  platform?: FlowPlatform
  /** The built-in ones render HTML elements, so a native app brings its own */
  fallbacks?: FlowFallbacks
  children?: ReactNode
}

const builtInFallbacks: FlowFallbacks = {}

export function IntentFlowProvider({
  client,
  registry,
  platform = 'web',
  fallbacks = builtInFallbacks,
  children,
}: IntentFlowProviderProps) {
  const context = useMemo(
    () => ({ client, registry, platform, fallbacks }),
    [client, registry, platform, fallbacks],
  )
  return <IntentFlowContext value={context}>{children}</IntentFlowContext>
}

export interface FlowProviderProps {
  instanceId: string
  children?: ReactNode
}

/** Gives the hooks inside it one live instance; renders nothing once that instance is gone */
export function FlowProvider({ instanceId, children }: FlowProviderProps) {
  const { client } = useIntentFlowContext('<FlowProvider>')
  const snapshot = useClientState(client, ({ flows }) =>
    flows.find((flow) => flow.instanceId === instanceId),
  )
  const error = useClientState(client, ({ errors }) => errors[instanceId])
  const isPending = useClientState(client, ({ pending }) => Object.hasOwn(pending, instanceId))
  const context = useMemo(
    () => (snapshot ? { client, snapshot, error, isPending } : null),
    [client, snapshot, error, isPending],
  )
  return context && <FlowContext value={context}>{children}</FlowContext>
}
