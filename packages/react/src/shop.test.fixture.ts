import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
} from '@intentflow/core/runtime'
import * as z from 'zod'
import { latte, menuFlow, orderFlow, trackFlow } from './order-flow.test.fixture.ts'

const drinks = ['Latte', 'Mocha', 'Flat White']

/** The order of the other tests, opened by the drink that was asked for */
export const placeOrderFlow = {
  ...orderFlow,
  entities: z.object({ drink: z.enum(['latte', 'mocha', 'flat white']).optional() }),
}
export type PlaceOrderFlow = typeof placeOrderFlow

const orderRequest = z.object({
  drink: z.string(),
  quantity: z.number(),
  paymentId: z.string(),
  idempotencyKey: z.string(),
})

/** A small shop with an API behind HTTP. It knows nothing of Flows */
function createShopApi() {
  const orders = new Map<string, z.infer<typeof orderRequest> & { id: string }>()
  const declinedCards = new Set<string>()

  async function answer(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (pathname === '/drinks') return Response.json(drinks)
    if (pathname === '/payment-methods') return Response.json(latte.paymentMethods)
    if (pathname === '/orders' && request.method === 'POST') {
      const order = orderRequest.parse(await request.json())
      if (declinedCards.has(order.paymentId)) {
        return Response.json({ message: 'Your card was declined' }, { status: 402 })
      }
      const known = orders.get(order.idempotencyKey)
      const placed = known ?? { ...order, id: `A${orders.size + 1}` }
      orders.set(order.idempotencyKey, placed)
      return Response.json(placed)
    }
    const order = [...orders.values()].find(({ id }) => pathname === `/orders/${id}`)
    return order
      ? Response.json({ ...order, status: 'preparing' })
      : Response.json({ message: 'We have no such order.' }, { status: 404 })
  }
  return { answer, orders, declinedCards }
}

/** The Flows of the shop, each registered with functions that call its API, and the API itself */
export function createShop() {
  const api = createShopApi()
  const requests: string[] = []

  async function ask(path: string, body?: unknown) {
    const request = new Request(`https://shop.test${path}`, {
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    })
    requests.push(`${request.method} ${path}`)
    const response = await api.answer(request)
    return { isOk: response.ok, answer: (await response.json()) as never }
  }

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
          disambiguateFrom: ['order.track'],
        }),
        hydrator: defineHydrator({
          flow: placeOrderFlow,
          hydrate: async ({ entities: { drink = 'latte' } }) => {
            const { answer: paymentMethods } = await ask('/payment-methods')
            const name = drinks.find((known) => known.toLowerCase() === drink) ?? drink
            return { drink: name, paymentMethods }
          },
        }),
        handlers: defineEventHandlers({
          flow: placeOrderFlow,
          handlers: {
            CONFIRM: async ({ props, context, idempotencyKey }) => {
              const { isOk, answer } = await ask('/orders', {
                drink: props.drink,
                quantity: context.quantity,
                paymentId: context.paymentId,
                idempotencyKey,
              })
              const { id, message } = answer as { id: string; message: string }
              return isOk
                ? { event: { type: 'SUCCESS', orderId: id } }
                : { event: { type: 'FAILURE', message } }
            },
            RETRY: 'CONFIRM',
            'done.selected': ({ event }) => ({ props: { drink: event.output.drink } }),
          },
        }),
      },
      {
        flow: menuFlow,
        intent: defineIntent({
          flow: menuFlow,
          examples: ['Show me the menu', 'What drinks do you have?'],
          keywords: ['menu'],
        }),
        hydrator: defineHydrator({
          flow: menuFlow,
          hydrate: async () => ({ drinks: (await ask('/drinks')).answer }),
        }),
      },
      {
        flow: trackFlow,
        intent: defineIntent({
          flow: trackFlow,
          examples: ['Where is my order?', 'Track my order'],
          keywords: ['track'],
        }),
        hydrator: defineHydrator({
          flow: trackFlow,
          hydrate: async ({ entities: { orderId } }) => {
            const { isOk, answer } = await ask(`/orders/${orderId}`)
            const { status, message } = answer as { status: string; message: string }
            if (!isOk) throw new HydrationError(message)
            return { orderId, status }
          },
          instanceKey: ({ orderId }) => orderId,
        }),
      },
    ],
  })
  return { registry, requests, orders: api.orders, declinedCards: api.declinedCards }
}

/** The registry that the samples of the README import */
export const shop = createShop().registry
