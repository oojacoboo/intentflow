import { FlowError } from '@intentflow/core'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '@intentflow/server'
import { addToOrder, draftLine, PICKUP_PLACE } from '../../../shop/order.ts'
import { findCustomer, ShopError, type Shop } from '../../../shop/shop.ts'
import { customerIdOf } from '../../session.ts'
import { placeOrderFlow } from './definition.ts'

export const placeOrder = (shop: Shop): FlowRegistration => ({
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
    ],
    disambiguateFrom: ['menu.browse', 'order.track'],
    capabilities: [
      'Takes several items',
      'Charges a saved payment method',
      'Gives amounts in cents: 525 is $5.25',
    ],
    limitations: ['Pickup only, no delivery', 'At most 10 of one item'],
  }),
  hydrator: defineHydrator({
    flow: placeOrderFlow,
    hydrate({ entities: { lines = [], leftOut }, session }) {
      const customer = findCustomer(customerIdOf(session))
      if (!customer) throw new FlowError('PERMISSION_DENIED', 'This customer cannot order here.')
      return {
        ...addToOrder([], lines, leftOut),
        paymentMethods: customer.paymentMethods,
        pickupPlace: PICKUP_PLACE,
      }
    },
  }),
  handlers: defineEventHandlers({
    flow: placeOrderFlow,
    handlers: {
      async CONFIRM({ context, session, idempotencyKey }) {
        try {
          const { id, customerFirstName, total, readyAt } = await shop.placeOrder({
            customerId: customerIdOf(session),
            lines: context.lines,
            paymentMethodId: context.paymentMethodId ?? '',
            idempotencyKey,
          })
          return { event: { type: 'SUCCESS', orderId: id, customerFirstName, total, readyAt } }
        } catch (error) {
          // A refusal is a state of the Flow; anything else rolls the event back
          if (!(error instanceof ShopError)) throw error
          return { event: { type: 'FAILURE', message: error.message } }
        }
      },
      RETRY: 'CONFIRM',
      'done.selected': ({ event: { output } }) => ({
        event: {
          type: 'ITEM_ADDED',
          line: draftLine(output.itemId, output.size, output.quantity),
        },
      }),
    },
  }),
})
