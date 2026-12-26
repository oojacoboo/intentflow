import type { CancelOrderFlow } from '@intentflow/coffee-shop/flows/order/cancel/definition.ts'
import { lineText, refundText, timeText } from '@intentflow/coffee-shop/flows/shared/format.ts'
import { useFlow, useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { useEffect } from 'react'
import { useAnnouncement } from '../components/accessibility.ts'
import { Button } from '../components/button.tsx'
import { CardActions } from '../components/card.tsx'
import { NamePanel } from '../components/name-panel.tsx'
import { Print } from '../components/print.tsx'
import { Problem } from '../components/problem.tsx'
import { FlowFrame } from './shared/flow-frame.tsx'

export function CancelOrder() {
  const { order } = useFlowProps<CancelOrderFlow>()
  const { context, matches, hasTag, can } = useFlowState<CancelOrderFlow>()
  const dispatch = useFlowDispatch<CancelOrderFlow>()
  const { dismiss } = useFlow()

  // Opened from the tracked order, this closes by itself; asked for in words, nobody else closes it
  const isKept = matches('kept')
  useEffect(() => {
    if (isKept) void dismiss()
  }, [isKept, dismiss])

  const isCancelled = matches('cancelled')
  const { refusal } = context
  const isQuestion = !isCancelled && refusal === null
  const isCancelling = hasTag('busy')

  const [title, label, press] = isCancelled
    ? [`Order ${order.id} Is Cancelled`, 'Done', dismiss]
    : refusal !== null
      ? [`Too Late to Cancel Order ${order.id}`, 'Close', () => dispatch('KEEP')]
      : [
          `Cancel Order ${order.id}?`,
          isCancelling ? 'Cancelling' : 'Cancel Order',
          () => dispatch('CONFIRM'),
        ]

  // The screen reader is on the button already, so the outcome has to be read out
  useAnnouncement(isCancelled ? `${title}. ${refundText(order)}` : undefined)

  return (
    <FlowFrame
      title={title}
      printed={
        <>
          <NamePanel
            name={order.customerFirstName}
            pickup={timeText(order.readyAt)}
            struck={refusal === null}
          />
          {isQuestion && (
            // The number and its sign never end a line without the item
            <Print>
              {`${order.lines.map(lineText).join('; ').replaceAll(' × ', '\u00a0×\u00a0')}. ${refundText(order)}`}
            </Print>
          )}
          {isCancelled && <Print>{refundText(order)}</Print>}
        </>
      }
    >
      {refusal !== null && <Problem>{refusal}</Problem>}
      <CardActions sideBySide={isQuestion}>
        {isQuestion && (
          <Button variant="secondary" disabled={!can('KEEP')} onPress={() => void dispatch('KEEP')}>
            Keep Order
          </Button>
        )}
        <Button
          variant={isQuestion ? 'destructive' : 'primary'}
          icon={isQuestion ? 'box' : undefined}
          busy={isCancelling}
          onPress={() => void press()}
        >
          {label}
        </Button>
      </CardActions>
    </FlowFrame>
  )
}
