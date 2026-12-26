import { useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { useEffect, useRef } from 'react'
import { Button } from '../../../components/button.tsx'
import { CardActions } from '../../../components/card.tsx'
import { NamePanel } from '../../../components/name-panel.tsx'
import { OrderedLines } from '../../../components/ordered-lines.tsx'
import { StatusStrip, type StatusStep } from '../../../components/status-strip.tsx'
import { StatusText } from '../../../components/status-text.tsx'
import { Total } from '../../../components/total.tsx'
import { formatMoney } from '../../../shop/money.ts'
import { ORDER_STATUSES, statusNames, type Order, type OrderStatus } from '../../../shop/order.ts'
import { FlowFrame } from '../../shared/flow-frame.tsx'
import { useFollowUp } from '../../shared/use-follow-up.ts'
import { itemText, timeText } from '../../shared/format.ts'
import type { TrackOrderFlow } from './definition.ts'

export function TrackOrder() {
  const { order } = useFlowProps<TrackOrderFlow>()
  const { matches, can, pending } = useFlowState<TrackOrderFlow>()
  const dispatch = useFlowDispatch<TrackOrderFlow>()
  const orderAgain = useFollowUp()
  const isFinished = matches('finished')
  const isAskingToCancel = matches('cancelling')
  const isRefreshing = pending && !isFinished && !isAskingToCancel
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
          <StatusText status={statusNames[order.status]}>{explain(order)}</StatusText>
          <OrderedLines
            lines={order.lines.map((line) => ({
              quantity: line.quantity,
              description: itemText(line),
              amount: formatMoney(line.amount),
            }))}
          />
        </>
      }
    >
      <Total amount={formatMoney(order.total)} />
      <CardActions sideBySide>
        {/* One button, so keyboard focus stays on it when a refresh finds the order picked up */}
        <Button
          ref={firstButtonRef}
          variant="secondary"
          busy={isRefreshing || (isFinished && orderAgain.isOpening)}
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

const steps = ORDER_STATUSES.filter((status) => status !== 'cancelled')

function stepsUntil(status: Exclude<OrderStatus, 'cancelled'>): StatusStep[] {
  const current = steps.indexOf(status)
  return steps.map((step, position) => {
    const name = statusNames[step]
    if (position > current) return { name, progress: 'later' }
    if (position < current) return { name, progress: 'done' }
    // The only step that takes a while; the others are done once they are reached
    return { name, progress: step === 'preparing' ? 'now' : 'done', isCurrent: true }
  })
}

function explain({ status, readyAt, pickupPlace, paidWith }: Order): string {
  switch (status) {
    case 'received':
      return `We start on it in a moment. It should be ready at ${timeText(readyAt)}.`
    case 'preparing':
      return `We are making it now. It should be ready at ${timeText(readyAt)}.`
    case 'ready':
      return `It is waiting for you at ${pickupPlace}.`
    case 'picked_up':
      return 'You have it. Enjoy!'
    case 'cancelled':
      return `The payment went back to ${paidWith}.`
    default:
      return status satisfies never
  }
}
