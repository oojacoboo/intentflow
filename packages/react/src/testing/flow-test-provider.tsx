import type { FlowDefinition } from '@intentflow/core'
import { useState, type ReactNode } from 'react'
import type { FlowPlatform } from '../context.ts'
import { FlowRenderer } from '../flow-renderer.tsx'
import { FlowProvider, IntentFlowProvider } from '../provider.tsx'
import { createClientRegistry, type ClientRegistry } from '../registry.ts'
import { createTestClient, type TestFlowClient, type TestFlowOptions } from './test-client.ts'

export type FlowTestProviderProps<Flow extends FlowDefinition = FlowDefinition> = {
  registry?: ClientRegistry
  platform?: FlowPlatform
  /** The Flow's component tree. Without it, the registry's component is rendered */
  children?: ReactNode
} & (
  | (TestFlowOptions<Flow> & { client?: undefined })
  /** From createTestClient, for a test that also reads or drives the client */
  | { client: TestFlowClient<Flow> }
)

const emptyRegistry = createClientRegistry({})

/** Renders its children as one Flow that runs in memory. The Flow starts once; later changes to its options are ignored */
export function FlowTestProvider<Flow extends FlowDefinition>({
  registry = emptyRegistry,
  platform,
  children,
  ...source
}: FlowTestProviderProps<Flow>) {
  const [client] = useState(() => (source.client ? source.client : createTestClient(source)))
  const { instanceId } = client
  return (
    <IntentFlowProvider client={client} registry={registry} platform={platform} syncOnMount={false}>
      {children === undefined ? (
        <FlowRenderer instanceId={instanceId} />
      ) : (
        <FlowProvider instanceId={instanceId}>{children}</FlowProvider>
      )}
    </IntentFlowProvider>
  )
}
