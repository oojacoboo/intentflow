import { Button, Card, FlowContainer, Input, List, Text, XStack, YStack } from '@intentflow/ui'
import { useState } from 'react'

interface ReviewOrderProps {
  onConfirm: (note: string) => void
  onDismiss: () => void
}

/** One component for both platforms, written with nothing but the package's public entry */
export function ReviewOrder({ onConfirm, onDismiss }: ReviewOrderProps) {
  const [note, setNote] = useState('')
  const [isPlacing, setIsPlacing] = useState(false)
  return (
    <FlowContainer displayMode="modal" dismissable instanceId="flow-1" onDismiss={onDismiss}>
      <YStack gap="$3">
        <Text variant="heading">Review Order</Text>
        <Card variant="subtle">
          <List accessibilityLabel="Items" items={['Latte', 'Mocha']} />
        </Card>
        <Input label="Note" value={note} onChangeText={setNote} />
        <XStack gap="$2" justifyContent="flex-end">
          <Button
            loading={isPlacing}
            onPress={() => {
              setIsPlacing(true)
              onConfirm(note)
            }}
          >
            Pay {'$9.50'}
          </Button>
        </XStack>
      </YStack>
    </FlowContainer>
  )
}
