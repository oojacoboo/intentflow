import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/core/runtime'
import * as z from 'zod'
import { bookingFlow } from './booking-flow.test-d.ts'

/** The Flows, with your API as the user that the token belongs to */
export function createBookingRegistry(apiToken: string) {
  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${apiToken}`)
    const response = await fetch(`https://api.example.com${path}`, { ...init, headers })
    if (!response.ok) throw new Error(`${path} answered with ${response.status}`)
    return response.json()
  }

  return createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: bookingFlow,
        intent: defineIntent({ flow: bookingFlow, examples: ['Book a table for four'] }),
        hydrator: defineHydrator({
          flow: bookingFlow,
          async hydrate({ entities: { guests } }) {
            const free = await request(`/tables/free?guests=${guests}`)
            return { guests, table: z.object({ table: z.string() }).parse(free).table }
          },
        }),
        handlers: defineEventHandlers({
          flow: bookingFlow,
          handlers: {
            async CONFIRM({ props, idempotencyKey }) {
              await request('/bookings', {
                method: 'POST',
                // Your API answers a key that it knows with what it did the first time
                headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
                body: JSON.stringify(props),
              })
            },
          },
        }),
      },
    ],
  })
}
