import { useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { Button, Text, YStack } from '@intentflow/ui'
import type { orderFlow } from './order-flow.ts'

export function PlaceOrder() {
  const { drink } = useFlowProps<typeof orderFlow>()
  const { can, context, value } = useFlowState<typeof orderFlow>()
  const dispatch = useFlowDispatch<typeof orderFlow>()
  return (
    <YStack gap="$3">
      <Text variant="heading">{drink}</Text>
      <Text>
        State: {value}, size: {context.size}, order: {context.orderId ?? 'none'}
      </Text>
      <Button
        disabled={!can('SELECT_SIZE')}
        onPress={() => void dispatch({ type: 'SELECT_SIZE', size: 'large' })}
      >
        Large
      </Button>
      <Button disabled={!can('CONFIRM')} onPress={() => void dispatch('CONFIRM')}>
        Place Order
      </Button>
    </YStack>
  )
}
