import {
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/server'
import { orderFlow } from './order-flow.ts'

/** A Flow server with one Flow, whose confirmed orders all get the id A7 */
export const createShop = () =>
  createFlowServer({
    registry: createRegistry({
      name: 'coffee-shop',
      version: '1.0.0',
      flows: [
        {
          flow: orderFlow,
          intent: defineIntent({
            flow: orderFlow,
            examples: ['Order a latte'],
            keywords: ['order'],
          }),
          hydrator: defineHydrator({
            flow: orderFlow,
            hydrate: ({ entities: { drink = 'latte' } }) => ({ drink, price: 4.5 }),
          }),
          handlers: defineEventHandlers({
            flow: orderFlow,
            handlers: { CONFIRM: () => ({ event: { type: 'SUCCESS', orderId: 'A7' } }) },
          }),
        },
      ],
    }),
  })
