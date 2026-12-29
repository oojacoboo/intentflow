import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import type { ShopApi } from '../../../shop/client.ts'
import { findPaymentMethod } from '../../../shop/customer.ts'
import { menuText } from '../../../shop/menu-text.ts'
import {
  addToOrder,
  draftLine,
  isSameItem,
  PICKUP_PLACE,
  requestedItem,
  totalOf,
  type DraftLine,
  type Order,
} from '../../../shop/order.ts'
import { ShopError } from '../../../shop/shop-error.ts'
import { placeOrderFlow, unknownPaymentNotice } from './definition.ts'

export const placeOrder = (api: ShopApi): FlowRegistration => ({
  flow: placeOrderFlow,
  intent: defineIntent({
    flow: placeOrderFlow,
    examples: [
      'Order a large latte',
      'I would like two cappuccinos',
      'Can I get a croissant?',
      'Place an order',
      'I want to buy a coffee',
      'Get me a small espresso to go',
      "I'll have a mocha",
      'A cappuccino with honey',
    ],
    keywords: [
      'order',
      'buy',
      'to go',
      'espresso',
      'latte',
      'cappuccino',
      'mocha',
      'cold brew',
      'earl grey',
      'chai',
      'matcha',
      'croissant',
      'muffin',
      'cinnamon roll',
      'blueberry muffin',
      'butter croissant',
      'masala chai',
      'vanilla syrup',
      'caramel syrup',
    ],
    disambiguateFrom: ['menu.browse', 'order.track'],
    capabilities: [
      menuText,
      'Every order is to go; a drink comes without extras unless one is named',
      'Takes several items',
      'Charges a saved payment method',
      'Gives amounts in cents: 525 is $5.25',
    ],
    limitations: [
      'Pickup only, no delivery',
      'At most 10 of one item',
      'Cannot say what is safe for an allergy or a diet; ask at the counter',
    ],
  }),
  hydrator: defineHydrator({
    flow: placeOrderFlow,
    async hydrate({ entities: { lines = [], paymentMethod }, signal }) {
      const { paymentMethods } = await api.getCustomer({ signal })
      const chosen =
        paymentMethod === undefined ? undefined : findPaymentMethod(paymentMethods, paymentMethod)
      const order = addToOrder([], lines)
      const isUnknown = paymentMethod !== undefined && !chosen
      const notices = [order.notice, isUnknown && unknownPaymentNotice].filter(Boolean)
      return {
        lines: order.lines,
        notice: notices.length > 0 ? notices.join(' ') : null,
        paymentMethods,
        paymentMethodId: chosen?.id,
        pickupPlace: PICKUP_PLACE,
      }
    },
  }),
  handlers: defineEventHandlers({
    flow: placeOrderFlow,
    handlers: {
      async CONFIRM({ context, props, idempotencyKey, signal }) {
        try {
          const order = await api.placeOrder(
            {
              lines: context.lines.map(requestedItem),
              paymentMethodId: context.paymentMethodId ?? '',
              total: totalOf(context.lines),
            },
            { idempotencyKey, signal },
          )
          const method = props.paymentMethods.find(({ id }) => id === context.paymentMethodId)
          const sent = { lines: context.lines, paidWith: method?.label }
          return { event: { type: 'SUCCESS', ...receiptOf(order, sent) } }
        } catch (error) {
          // A refusal is a state of the Flow; anything else takes the event back
          if (!(error instanceof ShopError)) throw error
          const { lines, message, paymentMethodId } = error
          return {
            event: lines
              ? { type: 'REPRICED', lines, message }
              : { type: 'FAILURE', message, paymentMethodId },
          }
        }
      },
      RETRY: 'CONFIRM',
      'done.selected': ({ event: { output } }) => ({
        event: {
          type: 'ITEM_ADDED',
          line: draftLine(output.itemId, output.size, output.quantity, output.extras),
        },
      }),
    },
  }),
})

const earlierOrderNotice =
  'Your first try had already gone through, so this is the order as it was then.'

/** What the shop took. It is another order than the one that was sent when the answer to the first try was lost */
function receiptOf(
  { id: orderId, customerFirstName, lines, total, paidWith, readyAt }: Order,
  sent: { lines: readonly DraftLine[]; paidWith: string | undefined },
) {
  const isAsSent =
    paidWith === sent.paidWith &&
    lines.length === sent.lines.length &&
    sent.lines.every((draft, position) => {
      const line = lines[position]!
      return isSameItem(requestedItem(draft), line) && draft.quantity === line.quantity
    })
  const receipt = { orderId, customerFirstName, lines, total, paidWith, readyAt }
  return isAsSent ? receipt : { ...receipt, notice: earlierOrderNotice }
}
