import { useFlow, useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { useEffect } from 'react'
import { Button } from '../../../components/button.tsx'
import { CardActions } from '../../../components/card.tsx'
import { NamePanel } from '../../../components/name-panel.tsx'
import { Problem } from '../../../components/problem.tsx'
import { FlowFrame } from '../../shared/flow-frame.tsx'
import { lineText, refundText, timeText } from '../../shared/format.ts'
import type { CancelOrderFlow } from './definition.ts'

export function CancelOrder() {
  const { order } = useFlowProps<CancelOrderFlow>()
  const { context, matches, hasTag, can } = useFlowState<CancelOrderFlow>()
  const dispatch = useFlowDispatch<CancelOrderFlow>()
  const { dismiss } = useFlow()

  // Opened from the tracked order, the server closes this itself; asked for in words, nobody else does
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
            <p>
              {/* The number and its sign never end a line without the item */}
              {order.lines.map(lineText).join('; ').replaceAll(' × ', '\u00a0×\u00a0')}.{' '}
              {refundText(order)}
            </p>
          )}
          {/* Focus is on the button already, so the outcome has to be read out */}
          {isCancelled && <p role="alert">{refundText(order)}</p>}
        </>
      }
    >
      {refusal !== null && <Problem>{refusal}</Problem>}
      <CardActions sideBySide={isQuestion}>
        {isQuestion && (
          <Button variant="secondary" disabled={!can('KEEP')} onClick={() => void dispatch('KEEP')}>
            Keep Order
          </Button>
        )}
        {/* One button through every state, so keyboard focus stays on it */}
        <Button
          variant={isQuestion ? 'destructive' : 'primary'}
          icon={isQuestion ? 'box' : undefined}
          busy={isCancelling}
          onClick={() => void press()}
        >
          {label}
        </Button>
      </CardActions>
    </FlowFrame>
  )
}
