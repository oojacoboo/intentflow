import type { FlowContext, FlowProps, FlowSnapshot } from '@intentflow/core'
import { formatMoney } from '../../shop/money.ts'
import { totalOf } from '../../shop/order.ts'
import type { CancelOrderFlow } from '../order/cancel/definition.ts'
import type { PlaceOrderFlow } from '../order/place/definition.ts'
import { lineText, placedTitle, refundText } from './format.ts'

export interface FlowSummary {
  title: string
  /** What became of it, in a sentence or two */
  line?: string
  /** Whether something went wrong that the customer has to do something about */
  hasProblem?: boolean
}

/** What a Flow comes to when all of it that shows is one line */
export function summaryOf({ intentId, title, props, context, state }: FlowSnapshot): FlowSummary {
  switch (intentId) {
    case 'order.place':
      return summaryOfOrder(
        props as FlowProps<PlaceOrderFlow>,
        context as unknown as FlowContext<PlaceOrderFlow>,
        state,
      )
    case 'order.cancel':
      return summaryOfCancellation(
        props as FlowProps<CancelOrderFlow>,
        context as unknown as FlowContext<CancelOrderFlow>,
        state,
      )
    default:
      return { title }
  }
}

function summaryOfOrder(
  { order }: FlowProps<PlaceOrderFlow>,
  { lines, receipt }: FlowContext<PlaceOrderFlow>,
  state: FlowSnapshot['state'],
): FlowSummary {
  if (receipt) {
    return {
      title: placedTitle(receipt.orderId, order),
      line:
        order?.status === 'cancelled' ? refundText(order) : orderText(receipt.lines, receipt.total),
    }
  }
  const title = 'Your Order'
  if (state === 'processing') return { title, line: 'Placing the order.' }
  if (state === 'failed') {
    return {
      title,
      line: 'The payment did not go through. Not placed yet.',
      hasProblem: true,
    }
  }
  if (lines.length === 0) return { title, line: 'Nothing in it yet.' }
  const ordered = lines.map((line) => ({ ...line, extras: line.extras.map(({ id }) => id) }))
  return { title, line: `${orderText(ordered, totalOf(lines))} Not placed yet.` }
}

const orderText = (lines: readonly Parameters<typeof lineText>[0][], total: number) =>
  `${lines.map(lineText).join('; ')}. ${formatMoney(total)}.`

function summaryOfCancellation(
  { order }: FlowProps<CancelOrderFlow>,
  { refusal }: FlowContext<CancelOrderFlow>,
  state: FlowSnapshot['state'],
): FlowSummary {
  if (refusal !== null) {
    return { title: `Too Late to Cancel Order ${order.id}`, line: refusal, hasProblem: true }
  }
  if (state === 'cancelled') {
    return { title: `Order ${order.id} Is Cancelled`, line: refundText(order) }
  }
  const title = `Cancel Order ${order.id}?`
  if (state === 'cancelling') return { title, line: 'Cancelling the order.' }
  return { title, line: state === 'kept' ? 'You kept it.' : 'Not cancelled.' }
}
