import { defineFlow, type EventUnion, type Session } from '@intentflow/core'
import {
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRegistration,
  type FlowServerOptions,
} from '@intentflow/server'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const orderEvents = {
  ADD_ITEM: null,
  SET_NOTE: z.object({ note: z.string() }),
  SET_QUANTITY: z.object({ quantity: z.int() }),
  CONFIRM: null,
}
const orderInternalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  'done.selected': z.object({ output: z.object({ drink: z.string() }) }),
  'done.dismissed': null,
}

export const orderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order drinks for pickup', displayMode: 'fullscreen' },
  entities: z.object({
    drink: z.enum(['latte', 'mocha', 'decaf']).describe('What to drink'),
    quantity: z.int().min(1).max(10).optional(),
  }),
  schema: z.object({ drinks: z.array(z.string()), quantity: z.int() }),
  events: orderEvents,
  internalEvents: orderInternalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null; note: string | null }
      events: EventUnion<typeof orderEvents> | EventUnion<typeof orderInternalEvents>
    },
  }).createMachine({
    context: { orderId: null, note: null },
    initial: 'review',
    states: {
      review: {
        on: {
          ADD_ITEM: 'choosing',
          SET_NOTE: { actions: assign({ note: ({ event }) => event.note }) },
          SET_QUANTITY: 'review',
          CONFIRM: 'paying',
        },
      },
      choosing: {
        meta: { child: { intentId: 'menu.browse' } },
        on: { 'done.selected': 'review', 'done.dismissed': 'review' },
      },
      paying: {
        on: {
          SUCCESS: { target: 'placed', actions: assign({ orderId: ({ event }) => event.orderId }) },
        },
      },
      placed: { type: 'final', meta: { followUp: { intentId: 'order.track', label: 'Track It' } } },
    },
  }),
})

const menuEvents = { SELECT: z.object({ drink: z.string() }) }

export const menuFlow = defineFlow({
  intentId: 'menu.browse',
  meta: { title: 'Menu', description: 'Look at the menu' },
  schema: z.object({ drinks: z.array(z.string()) }),
  events: menuEvents,
  machine: setup({
    types: {} as {
      context: { drink: string }
      events: EventUnion<typeof menuEvents>
      output: { drink: string }
    },
  }).createMachine({
    context: { drink: '' },
    initial: 'browsing',
    output: ({ context }) => ({ drink: context.drink }),
    states: {
      browsing: {
        on: {
          SELECT: { target: 'selected', actions: assign({ drink: ({ event }) => event.drink }) },
        },
      },
      selected: { type: 'final' },
    },
  }),
})

export const trackFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'See how far an order is' },
  schema: z.object({ progress: z.string() }),
  events: { REFRESH: null },
  machine: setup({ types: {} as { events: { type: 'REFRESH' } } }).createMachine({
    initial: 'watching',
    states: { watching: { on: { REFRESH: { target: 'watching', reenter: true } } } },
  }),
})

export const refundFlow = defineFlow({
  intentId: 'order.refund',
  meta: { title: 'Refund Order', description: 'Give the money back' },
  schema: z.object({}),
  permissions: { roles: ['manager'] },
  machine: setup({}).createMachine({ initial: 'open', states: { open: {} } }),
})

/** Holds work up until it is opened */
export function createGate() {
  let settle: (() => void) | undefined
  const opened = new Promise<void>((resolve) => {
    settle = resolve
  })
  return { opened, open: () => settle?.() }
}

/** The Flows of a coffee shop, with what they did to the outside world */
export function createCoffeeShop(options: Partial<FlowServerOptions> = {}) {
  const charges: string[] = []
  const failures: Error[] = []
  const stock = { check: async (): Promise<void> => {} }
  const flows: FlowRegistration[] = [
    {
      flow: orderFlow,
      intent: defineIntent({ flow: orderFlow, examples: ['Order a latte'] }),
      hydrator: defineHydrator({
        flow: orderFlow,
        hydrate({ entities: { drink, quantity = 1 } }) {
          if (drink === 'decaf') {
            throw new HydrationError('Decaf is sold out', { suggest: 'menu.browse' })
          }
          return { drinks: [`<b>${drink}</b>`], quantity }
        },
      }),
      handlers: defineEventHandlers({
        flow: orderFlow,
        handlers: {
          async CONFIRM({ idempotencyKey }) {
            const failure = failures.shift()
            if (failure) throw failure
            charges.push(idempotencyKey)
            return { event: { type: 'SUCCESS', orderId: `A${charges.length}` } }
          },
          async SET_QUANTITY({ event }) {
            await stock.check()
            return { props: { quantity: event.quantity } }
          },
          'done.selected': ({ event, props }) => ({
            props: { drinks: [...props.drinks, event.output.drink] },
          }),
        },
      }),
    },
    {
      flow: menuFlow,
      intent: defineIntent({ flow: menuFlow, examples: ['Show the menu'] }),
      hydrator: defineHydrator({
        flow: menuFlow,
        hydrate: () => ({ drinks: ['latte', 'mocha'] }),
      }),
    },
    {
      flow: trackFlow,
      intent: defineIntent({ flow: trackFlow, examples: ['Where is my order?'] }),
      hydrator: defineHydrator({ flow: trackFlow, hydrate: () => ({ progress: 'brewing' }) }),
      handlers: defineEventHandlers({
        flow: trackFlow,
        handlers: { REFRESH: () => ({ props: { progress: 'ready' } }) },
      }),
    },
    {
      flow: refundFlow,
      intent: defineIntent({ flow: refundFlow, examples: ['Refund order A1'] }),
    },
  ]
  const registry = createRegistry({ name: 'coffee-shop', version: '1.0.0', flows })
  return {
    flows: createFlowServer({ registry, onError: () => {}, ...options }),
    /** One idempotency key for each payment that was made */
    charges,
    /** What the next payments fail with */
    failures,
    /** A new quantity is set once `check` has resolved */
    stock,
  }
}

export const ada: Session = { userId: 'ada' }
export const grace: Session = { userId: 'grace' }
export const manager: Session = { userId: 'mary', roles: ['manager'] }
export const viewHtml = '<!doctype html><title>Flows</title><div id="root"></div>'
