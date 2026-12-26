import {
  createFlowClient,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  keywordMatcher,
  type FlowStorage,
} from '@intentflow/core/runtime'
import { placeOrderFlow } from './readme-example.test-d.ts'

/** Your own API, called with the sign-in that the app already has */
export interface ShopApi {
  findDrink: (name: string) => Promise<{ name: string; price: number } | undefined>
  getPaymentMethods: () => Promise<{ id: string; label: string }[]>
  placeOrder: (order: {
    drink: string
    paymentId: string | null
    idempotencyKey: string
  }) => Promise<{ id: string } | { declined: string }>
}

export function createShopClient(api: ShopApi, userId: string, storage: FlowStorage) {
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: placeOrderFlow,
        intent: defineIntent({
          flow: placeOrderFlow,
          examples: ['Order a latte', 'I would like a mocha'],
          keywords: ['order', 'coffee'],
        }),
        // Turns what was asked for into complete props
        hydrator: defineHydrator({
          flow: placeOrderFlow,
          hydrate: async ({ entities }) => {
            const wanted = entities.drink ?? 'latte'
            const [drink, paymentMethods] = await Promise.all([
              api.findDrink(wanted),
              api.getPaymentMethods(),
            ])
            if (!drink) throw new HydrationError(`We have no ${wanted}.`)
            return { drink: drink.name, price: drink.price, paymentMethods }
          },
        }),
        // Runs after the machine took the event of the user, and answers with an internal one
        handlers: defineEventHandlers({
          flow: placeOrderFlow,
          handlers: {
            CONFIRM: async ({ props, context, idempotencyKey }) => {
              const answer = await api.placeOrder({
                drink: props.drink,
                paymentId: context.paymentId,
                idempotencyKey,
              })
              return 'id' in answer
                ? { event: { type: 'SUCCESS', orderId: answer.id } }
                : { event: { type: 'FAILURE', message: answer.declined } }
            },
            RETRY: 'CONFIRM',
          },
        }),
      },
    ],
  })

  return createFlowClient({
    registry,
    matcher: keywordMatcher(),
    // Hides what this user cannot use. Your API is what protects it
    session: { userId },
    // sessionStorage and localStorage fit as they are, and so does AsyncStorage in React Native
    storage,
    storageKey: `intentflow-${userId}`,
  })
}
