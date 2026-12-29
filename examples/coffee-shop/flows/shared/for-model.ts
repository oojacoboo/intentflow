import type { FlowContext, FlowProps, FlowSnapshot } from '@intentflow/core'
import { findMenuItem } from '../../shop/menu.ts'
import { formatMoney } from '../../shop/money.ts'
import { requestedItem, statusNames, totalOf, type Order } from '../../shop/order.ts'
import type { BrowseMenuFlow } from '../menu/browse/definition.ts'
import type { CancelOrderFlow } from '../order/cancel/definition.ts'
import type { PlaceOrderFlow } from '../order/place/definition.ts'
import type { TrackOrderFlow } from '../order/track/definition.ts'
import { categoryNames, lineText, refundText } from './format.ts'

type State = FlowSnapshot['state']

/** What is otherwise than the customer asked goes into `tellUser`: beside a card a model is told to pass on nothing else */
interface Words {
  text: string
  tellUser?: string | undefined
}

interface DescribedFor {
  presentation: 'card' | 'words' | 'unknown'
}

/**
 * What a model is told of a Flow: enough to answer the customer, and to call the tool again
 *
 * Beside a card it reads nothing else of the Flow, so whatever an order gains has to be named here too. There it
 * says neither that something is still to do nor that this is a demo, because a model makes an offer of the first
 * and a warning of the second.
 */
export function describeForModel(
  snapshot: FlowSnapshot,
  { presentation }: DescribedFor = { presentation: 'unknown' },
): Words | undefined {
  const isOnCard = presentation === 'card'
  const { intentId, state, props, context } = snapshot
  switch (intentId) {
    case 'order.place':
      return ofOrder(
        props as FlowProps<PlaceOrderFlow>,
        context as unknown as FlowContext<PlaceOrderFlow>,
        state,
        isOnCard,
      )
    case 'order.track':
      return { text: inDemo(isOnCard, ofPlaced((props as FlowProps<TrackOrderFlow>).order)) }
    case 'order.cancel':
      return ofCancellation(
        props as FlowProps<CancelOrderFlow>,
        context as unknown as FlowContext<CancelOrderFlow>,
        state,
        isOnCard,
      )
    case 'menu.browse':
      return ofMenu(
        props as FlowProps<BrowseMenuFlow>,
        context as unknown as FlowContext<BrowseMenuFlow>,
        state,
      )
    default:
      return undefined
  }
}

/** Where the words of the model are all there is, they are to say that the shop is a demo */
const inDemo = (isOnCard: boolean, ...sentences: string[]) =>
  [
    ...sentences,
    ...(isOnCard ? [] : ['This is a demo shop: no real money is charged and no coffee is made.']),
  ].join(' ')

function ofOrder(
  { paymentMethods, pickupPlace, order }: FlowProps<PlaceOrderFlow>,
  { lines, notice, failure, paymentMethodId, receipt }: FlowContext<PlaceOrderFlow>,
  state: State,
  isOnCard: boolean,
): Words {
  if (receipt) {
    const { orderId: id, ...placed } = receipt
    return {
      text: inDemo(isOnCard, ofPlaced(order ?? { ...placed, id, pickupPlace })),
      tellUser: receipt.notice ?? notice ?? undefined,
    }
  }
  // A failure stays in the context while the next try runs
  const tellUser = [state === 'failed' && failure, notice].filter(Boolean).join(' ') || undefined
  const ways = paymentMethods.map(({ id, label }) => `\`${id}\` (${label})`).join(', ')
  if (lines.length === 0) {
    return {
      text: inDemo(isOnCard, 'Nothing is in the order yet.', `Ways to pay: ${ways}.`),
      tellUser,
    }
  }
  const ordered = lines.map((line) => lineText({ ...line, ...requestedItem(line) })).join('; ')
  const paidWith = paymentMethods.find(({ id }) => id === paymentMethodId)?.label
  const standing = state === 'processing' ? 'Being placed' : isOnCard ? 'The order' : 'Not placed'
  const text = inDemo(
    isOnCard,
    `${standing}: ${ordered}.`,
    `Total ${formatMoney(totalOf(lines))}, to be paid with ${paidWith}.`,
    `Pickup at ${pickupPlace}.`,
    `Ways to pay: ${ways}.`,
  )
  return { text, tellUser }
}

/** Times are in UTC, because the MCP server does not know where the customer is */
function ofPlaced({
  id,
  status,
  lines,
  total,
  paidWith,
  readyAt,
  pickupPlace,
}: Omit<Order, 'status' | 'customerFirstName'> & { status?: Order['status'] }): string {
  const ordered = `Order ${id} was placed: ${lines.map(lineText).join('; ')}. Total ${formatMoney(total)}, paid with ${paidWith}.`
  if (status === 'cancelled') {
    return `${ordered} It was cancelled, and ${formatMoney(total)} goes back to ${paidWith}.`
  }
  const progress = status ? ` Status: ${statusNames[status]}.` : ''
  if (status === 'picked_up') return `${ordered}${progress}`
  const due = status === 'ready' ? '' : ` It should be ready at ${readyAt} (UTC).`
  return `${ordered}${progress}${due} Pickup at ${pickupPlace}.`
}

function ofCancellation(
  { order }: FlowProps<CancelOrderFlow>,
  { refusal }: FlowContext<CancelOrderFlow>,
  state: State,
  isOnCard: boolean,
): Words {
  if (state === 'cancelled') {
    return { text: inDemo(isOnCard, `Order ${order.id} is cancelled.`, refundText(order)) }
  }
  const ordered = `${order.lines.map(lineText).join('; ')}. Total ${formatMoney(order.total)}, paid with ${order.paidWith}.`
  if (state === 'cancelling') {
    return { text: inDemo(isOnCard, `Order ${order.id} is being cancelled: ${ordered}`) }
  }
  const kept = state === 'kept' ? ' The customer kept it.' : ''
  const standing = isOnCard ? '' : ' is not cancelled'
  const text = inDemo(isOnCard, `Order ${order.id}${standing}: ${ordered}${kept}`)
  return { text, tellUser: refusal ?? undefined }
}

function ofMenu(
  { items }: FlowProps<BrowseMenuFlow>,
  { category, choice }: FlowContext<BrowseMenuFlow>,
  state: State,
): Words {
  const prices = 'The prices are in the description of `order_place`.'
  if (choice) {
    const chosen = lineText({ ...choice, name: findMenuItem(choice.itemId).name })
    const how = state === 'selected' ? 'Chosen from the menu, and not ordered' : 'Shown on the menu'
    return { text: `${how}: ${chosen}. ${prices}` }
  }
  const shown = items
    .filter((item) => item.category === category)
    .map(({ name, description }) => `${name} (${description})`)
  return {
    text: `The menu is open at ${categoryNames[category]}: ${shown.join('; ')}. ${prices}`,
  }
}
