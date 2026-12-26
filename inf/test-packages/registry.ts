import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/core/runtime'
import { orderFlow } from './order-flow.ts'

/** One Flow, whose confirmed orders all get the id A7. `onOrder` hears the idempotency key of each */
export const createShop = (onOrder: (idempotencyKey: string) => void = () => {}) =>
  createRegistry({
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
          handlers: {
            CONFIRM({ idempotencyKey }) {
              onOrder(idempotencyKey)
              return { event: { type: 'SUCCESS', orderId: 'A7' } }
            },
          },
        }),
      },
    ],
  })
