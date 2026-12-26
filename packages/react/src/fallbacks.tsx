import type { ReactNode } from 'react'
import { useIntentFlowContext, type FlowErrorFallbackProps } from './context.ts'
import { warnInDevelopment } from './development.ts'
import { useFlow } from './hooks.ts'

/** Stands in for a Flow whose intent has no component in the registry */
export function UnknownFlowFallback() {
  const { title } = useFlow()
  return (
    <FallbackNotice reason={`"${title}" has no component`}>
      <p>{title} cannot be shown here.</p>
    </FallbackNotice>
  )
}

/** Stands in for a Flow whose component threw or could not be loaded */
export function FlowErrorFallback({ retry }: FlowErrorFallbackProps) {
  const { title } = useFlow()
  return (
    <FallbackNotice reason={`The component of "${title}" failed`}>
      <p>{title} could not be shown.</p>
      <button type="button" onClick={retry}>
        Try Again
      </button>
    </FallbackNotice>
  )
}

function FallbackNotice({ reason, children }: { reason: string; children: ReactNode }) {
  const { platform } = useIntentFlowContext('A Flow fallback')
  const { dismissable, dismiss } = useFlow()
  if (platform === 'native') {
    // React Native throws on an HTML element
    warnInDevelopment(`${reason}; pass "fallbacks" to <IntentFlowProvider> to show something`)
    return null
  }
  return (
    <div role="alert">
      {children}
      {dismissable && (
        <button type="button" onClick={() => void dismiss()}>
          Dismiss
        </button>
      )}
    </div>
  )
}
