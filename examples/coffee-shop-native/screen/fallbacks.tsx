import { useFlow, type FlowErrorFallbackProps, type FlowFallbacks } from '@intentflow/react'
import { Button, Card, Spinner, Text, YStack } from '@intentflow/ui'
import type { ReactNode } from 'react'

/** Stands in for a Flow whose component threw */
function FlowFailed({ retry }: FlowErrorFallbackProps) {
  const { title } = useFlow()
  return (
    <InsteadOfFlow text={`${title} could not be shown.`}>
      <Button onPress={retry}>Try Again</Button>
    </InsteadOfFlow>
  )
}

/** Stands in for a Flow that this app has no component for */
function FlowUnknown() {
  const { title } = useFlow()
  return <InsteadOfFlow text={`This app cannot show ${title}.`} />
}

function InsteadOfFlow({ text, children }: { text: string; children?: ReactNode }) {
  const { dismissable, dismiss } = useFlow()
  return (
    <Card variant="error">
      <Text accessibilityRole="alert">{text}</Text>
      <YStack gap="$2">
        {children}
        {dismissable && (
          <Button variant="secondary" onPress={() => void dismiss()}>
            Dismiss
          </Button>
        )}
      </YStack>
    </Card>
  )
}

/** The built-in ones are HTML, which React Native cannot draw */
export const fallbacks: FlowFallbacks = {
  error: FlowFailed,
  unknown: FlowUnknown,
  loading: Spinner,
}
