import { Suspense, useEffect } from 'react'
import { useFlowContext, useIntentFlowContext } from './context.ts'
import { warnInDevelopment } from './development.ts'
import { FlowErrorFallback, UnknownFlowFallback } from './fallbacks.tsx'
import { FlowErrorBoundary } from './flow-error-boundary.tsx'
import { useFlow } from './hooks.ts'
import { FlowProvider } from './provider.tsx'

export interface FlowRendererProps {
  instanceId: string
}

/** Renders one live instance with the component the registry has for its intent */
export function FlowRenderer({ instanceId }: FlowRendererProps) {
  return (
    <FlowProvider key={instanceId} instanceId={instanceId}>
      <GuardedFlow />
    </FlowProvider>
  )
}

function GuardedFlow() {
  const { intentId, revision } = useFlowContext('<FlowRenderer>').snapshot
  const { registry, fallbacks } = useIntentFlowContext('<FlowRenderer>')
  const { error: errorFallback = FlowErrorFallback, loading: Loading } = fallbacks
  return (
    <FlowErrorBoundary
      // A newer state may render; a predicted one keeps the revision
      resetKey={revision}
      onRetry={() => registry.reload(intentId)}
      fallback={errorFallback}
    >
      <Suspense fallback={Loading && <Loading />}>
        <RegisteredFlow />
      </Suspense>
    </FlowErrorBoundary>
  )
}

/** Looks its component up inside the boundary, because a retry may have replaced it */
function RegisteredFlow() {
  const { intentId } = useFlow()
  const { registry, fallbacks } = useIntentFlowContext('<FlowRenderer>')
  const { unknown: Unknown = UnknownFlowFallback } = fallbacks
  const registered = registry.get(intentId)
  const isUnknown = registered === undefined
  useEffect(() => {
    if (!isUnknown) return
    const known = registry.intentIds.map((name) => `"${name}"`).join(', ') || 'nothing'
    warnInDevelopment(`The client registry has no component for "${intentId}", only for: ${known}`)
  }, [isUnknown, intentId, registry])
  const FlowComponent = registered ?? Unknown
  // oxlint-disable-next-line react/static-components -- the registry returns the same component until a failed import is retried
  return <FlowComponent />
}
