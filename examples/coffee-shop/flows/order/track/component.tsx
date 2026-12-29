import { useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { useEffect, useRef } from 'react'
import { Button } from '../../../components/button.tsx'
import { CardActions } from '../../../components/card.tsx'
import { NamePanel } from '../../../components/name-panel.tsx'
import { OrderedLines } from '../../../components/ordered-lines.tsx'
import { StatusStrip } from '../../../components/status-strip.tsx'
import { StatusText } from '../../../components/status-text.tsx'
import { Total } from '../../../components/total.tsx'
import { formatMoney } from '../../../shop/money.ts'
import { statusNames } from '../../../shop/order.ts'
import { FlowFrame } from '../../shared/flow-frame.tsx'
import { useFollowUp } from '../../shared/use-follow-up.ts'
import { explainStatus, extrasText, itemText, stepsUntil, timeText } from '../../shared/format.ts'
import type { TrackOrderFlow } from './definition.ts'

export function TrackOrder() {
  const { order } = useFlowProps<TrackOrderFlow>()
  const { matches, can, pending } = useFlowState<TrackOrderFlow>()
  const dispatch = useFlowDispatch<TrackOrderFlow>()
  const orderAgain = useFollowUp()
  const isFinished = matches('finished')
  const isAskingToCancel = matches('cancelling')
  const isRefreshing = pending && !isFinished && !isAskingToCancel
  useRefreshOnReturn(can('REFRESH') && !pending ? () => void dispatch('REFRESH') : undefined)

  // It stays behind the question, which gives focus back to it when the order is kept
  const hasCancel = can('CANCEL_ORDER') || isAskingToCancel

  const firstButtonRef = useRef<HTMLButtonElement>(null)
  const hadCancel = useRef(hasCancel)
  useEffect(() => {
    // Focus was on the button that is gone. A page that is not in use, such as an MCP view, takes none
    const isLost = hadCancel.current && !hasCancel && document.activeElement === document.body
    if (isLost && document.hasFocus()) firstButtonRef.current?.focus()
    hadCancel.current = hasCancel
  }, [hasCancel])

  const [label, press] = isFinished
    ? [orderAgain.label ?? 'Order Again', orderAgain.open]
    : [isRefreshing ? 'Refreshing' : 'Refresh', () => dispatch('REFRESH')]

  return (
    <FlowFrame
      title={`Order ${order.id}`}
      printed={
        <>
          {order.status === 'cancelled' ? (
            <NamePanel name={order.customerFirstName} pickup={timeText(order.readyAt)} struck />
          ) : (
            <StatusStrip steps={stepsUntil(order.status)} />
          )}
          <StatusText status={statusNames[order.status]}>{explainStatus(order)}</StatusText>
          <OrderedLines
            lines={order.lines.map((line) => ({
              quantity: line.quantity,
              description: itemText(line),
              note: extrasText(line.extras),
              amount: formatMoney(line.amount),
            }))}
          />
        </>
      }
    >
      {/* Of a cancelled one, the text of its status says where the money goes */}
      {order.status !== 'cancelled' && <p>Paid with {order.paidWith}.</p>}
      <Total amount={formatMoney(order.total)} />
      <CardActions sideBySide>
        {/* One button, so keyboard focus stays on it when a refresh finds the order picked up */}
        <Button
          ref={firstButtonRef}
          variant="secondary"
          busy={isRefreshing || (isFinished && orderAgain.isOpening)}
          disabled={isAskingToCancel}
          onClick={() => void press()}
        >
          {label}
        </Button>
        {hasCancel && (
          <Button
            variant="destructive"
            icon="box"
            onClick={() => {
              if (!isAskingToCancel) void dispatch('CANCEL_ORDER')
            }}
          >
            Cancel Order
          </Button>
        )}
      </CardActions>
    </FlowFrame>
  )
}

/** An order goes on while nobody looks: refreshes when the card appears, and when the page is in front again */
function useRefreshOnReturn(refresh: (() => void) | undefined): void {
  const latest = useRef(refresh)
  useEffect(() => {
    latest.current = refresh
  })
  useEffect(() => {
    const refreshInFront = () => {
      if (document.visibilityState === 'visible') latest.current?.()
    }
    refreshInFront()
    document.addEventListener('visibilitychange', refreshInFront)
    return () => document.removeEventListener('visibilitychange', refreshInFront)
  }, [])
}
