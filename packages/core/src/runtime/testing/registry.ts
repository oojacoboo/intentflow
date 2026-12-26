/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type EventUnion, type Session } from '../../index.ts'
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
  type IntentConfig,
} from '../../runtime.ts'

export const customer: Session = { userId: 'ada', roles: ['customer'] }

const drinkSchema = z.object({ id: z.string(), name: z.string(), price: z.number() })

const orderProps = z.object({
  drinks: z.array(drinkSchema).min(1),
  quantity: z.number().int(),
  paymentMethods: z.array(z.object({ id: z.string() })).min(1),
})

const orderEvents = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  SET_SIZE: z.object({ size: z.enum(['small', 'medium', 'large']) }),
  ADD_ITEM: null,
  CONFIRM: null,
  RETRY: null,
  CANCEL: null,
}

const orderInternalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

/** An action: payment, a child Flow to add a drink, and a mutation that can fail */
export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  version: '1.2.0',
  meta: {
    title: 'Place Order',
    description: 'Order drinks for pickup',
    category: 'orders',
    displayMode: 'fullscreen',
  },
  entities: z.object({
    drink: z.enum(['latte', 'flat white', 'espresso']).optional(),
    size: z.enum(['small', 'medium', 'large']).optional(),
    quantity: z.number().int().positive().max(20).optional(),
    decaf: z.boolean().optional(),
  }),
  schema: orderProps,
  events: orderEvents,
  internalEvents: orderInternalEvents,
  machine: setup({
    types: {} as {
      input: z.infer<typeof orderProps>
      context: {
        paymentId: string | null
        size: string
        orderId: string | null
        errorMessage: string | null
      }
      events:
        | EventUnion<typeof orderEvents>
        | EventUnion<typeof orderInternalEvents>
        | { type: 'done.selected'; output: { drinkId: string } }
        | { type: 'done.dismissed' }
      output: { orderId: string | null }
    },
  }).createMachine({
    context: ({ input }) => ({
      paymentId: input.paymentMethods[0]?.id ?? null,
      size: 'medium',
      orderId: null,
      errorMessage: null,
    }),
    output: ({ context }) => ({ orderId: context.orderId }),
    initial: 'review',
    states: {
      review: {
        on: {
          SELECT_PAYMENT: { actions: assign({ paymentId: ({ event }) => event.id }) },
          SET_SIZE: { actions: assign({ size: ({ event }) => event.size }) },
          ADD_ITEM: 'adding',
          CONFIRM: 'processing',
          CANCEL: 'cancelled',
        },
      },
      adding: {
        meta: { child: { intentId: 'menu.browse', displayMode: 'modal' } },
        on: { 'done.selected': 'review', 'done.dismissed': 'review', CANCEL: 'cancelled' },
      },
      processing: {
        tags: 'busy',
        on: {
          SUCCESS: {
            target: 'confirmed',
            actions: assign({ orderId: ({ event }) => event.orderId }),
          },
          FAILURE: {
            target: 'failed',
            actions: assign({ errorMessage: ({ event }) => event.message }),
          },
        },
      },
      failed: { on: { RETRY: 'processing', CANCEL: 'cancelled' } },
      confirmed: {
        type: 'final',
        meta: {
          followUp: {
            intentId: 'order.track',
            label: 'Track Order',
            entities: ({ context }: { context: { orderId: string | null } }) => ({
              orderId: context.orderId,
            }),
          },
        },
      },
      cancelled: { type: 'final' },
    },
  }),
  permissions: { auth: 'authenticated', roles: ['customer'] },
})

const menuProps = z.object({ drinks: z.array(drinkSchema) })
const menuEvents = { SELECT: z.object({ drinkId: z.string() }) }

/** A display that ends with a choice */
export const browseMenuFlow = defineFlow({
  intentId: 'menu.browse',
  meta: { title: 'Browse Menu', description: 'See the drinks on the menu', category: 'menu' },
  schema: menuProps,
  events: menuEvents,
  machine: setup({
    types: {} as {
      input: z.infer<typeof menuProps>
      context: { drinkId: string | null }
      events: EventUnion<typeof menuEvents>
      output: { drinkId: string | null }
    },
  }).createMachine({
    context: { drinkId: null },
    output: ({ context }) => ({ drinkId: context.drinkId }),
    initial: 'browsing',
    states: {
      browsing: {
        on: {
          SELECT: {
            target: 'selected',
            actions: assign({ drinkId: ({ event }) => event.drinkId }),
          },
        },
      },
      selected: { type: 'final' },
    },
  }),
})

const trackProps = z.object({ orderId: z.string(), status: z.string() })
const trackEvents = { REFRESH: null }

/** A display whose handler only changes props */
export const trackOrderFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is', category: 'orders' },
  entities: z.object({ orderId: z.string() }),
  schema: trackProps,
  events: trackEvents,
  machine: setup({ types: {} as { events: EventUnion<typeof trackEvents> } }).createMachine({
    initial: 'viewing',
    states: { viewing: { on: { REFRESH: { actions: assign({}) } } } },
  }),
})

/** Offered only while an order is being placed */
export const rushOrderFlow = defineFlow({
  intentId: 'order.rush',
  meta: {
    title: 'Rush Order',
    description: 'Make the open order first in line',
    dismissable: false,
  },
  schema: z.object({}),
  events: { DONE: null },
  machine: setup({ types: {} as { events: { type: 'DONE' } } }).createMachine({
    initial: 'asking',
    states: { asking: { on: { DONE: 'finished' } }, finished: { type: 'final' } },
  }),
})

/** The application's side of the order Flows, which tests make fail */
export function createShop() {
  return {
    drinks: [
      { id: 'latte', name: 'Latte', price: 5 },
      { id: 'espresso', name: 'Espresso', price: 3 },
    ],
    placed: [] as { paymentId: unknown; idempotencyKey: string }[],
    /** The idempotencyKey of each `done.selected` */
    added: [] as string[],
    /** The signal each CONFIRM and RETRY got */
    signals: [] as AbortSignal[],
    /** Replaces the handler of CONFIRM and RETRY */
    confirm: undefined as (() => unknown) | undefined,
    /** Replaces the handler of `done.selected` */
    addDrink: undefined as (() => unknown) | undefined,
    /** Replaces the menu's hydrator */
    readMenu: undefined as (() => unknown) | undefined,
    refresh: (): unknown => ({ props: { status: 'ready' } }),
  }
}

export type Shop = ReturnType<typeof createShop>

export function shopRegistrations(shop: Shop): FlowRegistration[] {
  return [
    {
      flow: placeOrderFlow,
      intent: defineIntent({
        flow: placeOrderFlow,
        examples: ['Order a large latte', 'I want to buy two espressos'],
        keywords: ['order', 'buy', 'coffee'],
        disambiguateFrom: ['order.track'],
        capabilities: ['Choose a payment method'],
        limitations: ['Pickup only'],
      }),
      hydrator: defineHydrator({
        flow: placeOrderFlow,
        hydrate: ({ entities }) => ({
          drinks: shop.drinks.filter(({ id }) => id === (entities.drink ?? 'latte')),
          quantity: entities.quantity ?? 1,
          paymentMethods: [{ id: 'visa' }, { id: 'cash' }],
        }),
      }),
      handlers: defineEventHandlers({
        flow: placeOrderFlow,
        handlers: {
          async CONFIRM({ context, idempotencyKey, signal }) {
            shop.placed.push({ paymentId: context.paymentId, idempotencyKey })
            shop.signals.push(signal)
            if (shop.confirm) return (await shop.confirm()) as undefined
            return { event: { type: 'SUCCESS', orderId: `order-${shop.placed.length}` } }
          },
          RETRY: 'CONFIRM',
          async 'done.selected'({ event, props, idempotencyKey }) {
            shop.added.push(idempotencyKey)
            if (shop.addDrink) return (await shop.addDrink()) as undefined
            const added = shop.drinks.filter(({ id }) => id === event.output.drinkId)
            return { props: { drinks: [...props.drinks, ...added] } }
          },
        },
      }),
    },
    {
      flow: browseMenuFlow,
      intent: defineIntent({
        flow: browseMenuFlow,
        examples: ['Show me the menu', 'What drinks do you have?'],
        keywords: ['menu', 'drinks'],
      }),
      hydrator: defineHydrator({
        flow: browseMenuFlow,
        hydrate: () => (shop.readMenu ? (shop.readMenu() as never) : { drinks: shop.drinks }),
      }),
    },
    {
      flow: trackOrderFlow,
      intent: defineIntent({
        flow: trackOrderFlow,
        examples: ['Where is my order?', 'Track my order'],
        keywords: ['track', 'status'],
      }),
      hydrator: defineHydrator({
        flow: trackOrderFlow,
        hydrate: ({ entities }) => ({ orderId: entities.orderId, status: 'brewing' }),
      }),
      handlers: defineEventHandlers({
        flow: trackOrderFlow,
        handlers: { REFRESH: () => shop.refresh() as { props: { status: string } } },
      }),
    },
    {
      flow: rushOrderFlow,
      intent: defineIntent({
        flow: rushOrderFlow,
        examples: ['Make it quick'],
        keywords: ['rush', 'hurry'],
        contextRequires: { activeFlow: 'order.place' },
      }),
    },
  ]
}

const counterEvents = { TICK: null, SAVE: null }

/** A Flow that takes TICK while the handler of SAVE works; both leave it in the same state */
export function counterRegistration() {
  const answers: { resolve: () => void; reject: (error: Error) => void }[] = []
  const flow = defineFlow({
    intentId: 'counter.run',
    meta: { title: 'Counter', description: 'Count ticks' },
    schema: z.object({}),
    events: counterEvents,
    machine: setup({
      types: {} as { context: { ticks: number }; events: EventUnion<typeof counterEvents> },
    }).createMachine({
      context: { ticks: 0 },
      initial: 'counting',
      states: {
        counting: {
          on: {
            TICK: { actions: assign({ ticks: ({ context }) => context.ticks + 1 }) },
            SAVE: { actions: assign({}) },
          },
        },
      },
    }),
  })
  const registration: FlowRegistration = {
    flow,
    intent: defineIntent({ flow, examples: ['Count for me'] }),
    handlers: defineEventHandlers({
      flow,
      handlers: {
        SAVE: () =>
          new Promise<void>((resolve, reject) => {
            answers.push({ resolve, reject })
          }),
      },
    }),
  }
  return {
    registration,
    /** The handler of SAVE, which waits until a test ends it */
    work: {
      calls: answers,
      finish: () => answers.at(-1)?.resolve(),
      fail: (error: Error) => answers.at(-1)?.reject(error),
    },
  }
}

const cupEvents = {
  ADD: z.object({ what: z.enum(['milk', 'foam']) }),
  SERVE: null,
  TAKE_BACK: null,
}

/** A Flow with its own limits for a reading: ADD only changes it, SERVE has consequences, TAKE_BACK comes after it */
export function cupRegistration(
  limits: Pick<IntentConfig, 'minimumConfidence' | 'whenUnmatched' | 'disambiguateFrom'> = {},
) {
  const served: string[] = []
  const hydrated: (readonly string[])[] = []
  const flow = defineFlow({
    intentId: 'cup.fill',
    meta: { title: 'Fill Cup', description: 'Fill a cup at the counter' },
    entities: z.object({ drink: z.enum(['mocha', 'chai']).optional() }),
    schema: z.object({ drink: z.string() }),
    events: cupEvents,
    machine: setup({
      types: {} as { context: { added: string[] }; events: EventUnion<typeof cupEvents> },
    }).createMachine({
      context: { added: [] },
      initial: 'filling',
      states: {
        filling: {
          on: {
            ADD: {
              actions: assign({ added: ({ context, event }) => [...context.added, event.what] }),
            },
            SERVE: 'served',
          },
        },
        served: { on: { TAKE_BACK: 'filling' } },
      },
    }),
  })
  const registration: FlowRegistration = {
    flow,
    intent: defineIntent({ flow, examples: ['Fill my cup'], ...limits }),
    hydrator: defineHydrator({
      flow,
      hydrate: ({ entities, unmatched }) => {
        hydrated.push(unmatched)
        return { drink: entities.drink ?? 'mocha' }
      },
    }),
    handlers: defineEventHandlers({
      flow,
      handlers: { SERVE: ({ idempotencyKey }) => void served.push(idempotencyKey) },
    }),
  }
  return { registration, served, hydrated }
}

/** The registry of the shop, with the shop that its hydrators and handlers work on */
export function createShopRegistry(...extraFlows: FlowRegistration[]) {
  const shop = createShop()
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [...shopRegistrations(shop), ...extraFlows],
  })
  return { shop, registry }
}
