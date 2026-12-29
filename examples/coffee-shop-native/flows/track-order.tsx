import type { TrackOrderFlow } from '@intentflow/coffee-shop/flows/order/track/definition.ts'
import {
  explainStatus,
  extrasText,
  itemText,
  stepsUntil,
  timeText,
} from '@intentflow/coffee-shop/flows/shared/format.ts'
import { useFollowUp } from '@intentflow/coffee-shop/flows/shared/use-follow-up.ts'
import { formatMoney } from '@intentflow/coffee-shop/shop/money.ts'
import { statusNames } from '@intentflow/coffee-shop/shop/order.ts'
import { useFlowDispatch, useFlowProps, useFlowState, useIntentFlow } from '@intentflow/react'
import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import { Button } from '../components/button.tsx'
import { CardActions } from '../components/card.tsx'
import { NamePanel } from '../components/name-panel.tsx'
import { OrderedLines } from '../components/ordered-lines.tsx'
import { Print } from '../components/print.tsx'
import { StatusStrip } from '../components/status-strip.tsx'
import { StatusText } from '../components/status-text.tsx'
import { Total } from '../components/total.tsx'
import { FlowFrame } from './shared/flow-frame.tsx'

export function TrackOrder() {
  const { order } = useFlowProps<TrackOrderFlow>()
  const { matches, can, pending } = useFlowState<TrackOrderFlow>()
  const dispatch = useFlowDispatch<TrackOrderFlow>()
  const orderAgain = useFollowUp()
  const isFinished = matches('finished')
  const isAskingToCancel = matches('cancelling')
  // Its own question closes with the answer. One that was asked for in words stays, and says it
  const { flows } = useIntentFlow()
  const isAskedInWords = flows.some(
    ({ intentId, about, parentInstanceId }) =>
      intentId === 'order.cancel' && about?.id === order.id && parentInstanceId === undefined,
  )
  const isRefreshing = pending && !isFinished && !isAskingToCancel
  useRefreshOnReturn(can('REFRESH') && !pending ? () => void dispatch('REFRESH') : undefined)

  // It stays behind the question, where the screen reader finds it again when the order is kept
  const hasCancel = can('CANCEL_ORDER') || isAskingToCancel

  const [label, press] = isFinished
    ? [orderAgain.label ?? 'Order Again', orderAgain.open]
    : [isRefreshing ? 'Refreshing' : 'Refresh', () => dispatch('REFRESH')]

  return (
    <FlowFrame
      title={`Order ${order.id}`}
      printedGap={16}
      printed={
        <>
          {order.status === 'cancelled' ? (
            <NamePanel name={order.customerFirstName} pickup={timeText(order.readyAt)} struck />
          ) : (
            <StatusStrip steps={stepsUntil(order.status)} />
          )}
          <StatusText status={statusNames[order.status]} isSilent={isAskedInWords}>
            {explainStatus(order)}
          </StatusText>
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
      {order.status !== 'cancelled' && <Print>{`Paid with ${order.paidWith}.`}</Print>}
      <Total amount={formatMoney(order.total)} />
      <CardActions sideBySide>
        <Button
          variant="secondary"
          busy={isRefreshing || (isFinished && orderAgain.isOpening)}
          onPress={() => void press()}
        >
          {label}
        </Button>
        {hasCancel && (
          <Button
            variant="destructive"
            icon="box"
            onPress={() => {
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

/** An order goes on while nobody looks: refreshes when the card appears, and when the app is in front again */
function useRefreshOnReturn(refresh: (() => void) | undefined): void {
  const latest = useRef(refresh)
  useEffect(() => {
    latest.current = refresh
  })
  useEffect(() => {
    latest.current?.()
    // What only covers it for a moment, such as a notification, makes it inactive and not hidden
    let wasHidden = false
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') wasHidden = true
      if (state !== 'active' || !wasHidden) return
      wasHidden = false
      latest.current?.()
    })
    return () => subscription.remove()
  }, [])
}
