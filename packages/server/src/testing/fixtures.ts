/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import type { FlowError } from '@intentflow/core'
import { defineFlow, type EventUnion, type FlowSnapshot } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import {
  createFlowServer,
  createMemoryStore,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type ErrorInfo,
  type FlowOutput,
  type FlowRegistration,
  type FlowServerOptions,
} from '../index.ts'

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
    placed: [] as { paymentId: unknown; eventId?: string; idempotencyKey: string }[],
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
          async CONFIRM({ context, eventId, idempotencyKey, signal }) {
            shop.placed.push({ paymentId: context.paymentId, eventId, idempotencyKey })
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

export const customer = { userId: 'ada', roles: ['customer'] }
export const thread = 'thread-1'

/** A Flow server over the shop, with a clock that stands still and ids that count */
export function createShopServer(
  options: Partial<FlowServerOptions> & { extraFlows?: FlowRegistration[] } = {},
) {
  const { extraFlows = [], ...serverOptions } = options
  const shop = createShop()
  const clock = { time: Date.parse('2026-01-01T09:00:00Z') }
  const now = () => clock.time
  const errors: { error: FlowError; info: ErrorInfo }[] = []
  const store = options.store ?? createMemoryStore({ now })
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [...shopRegistrations(shop), ...extraFlows],
  })
  let count = 0
  const flows = createFlowServer({
    registry,
    now,
    generateId: () => `id-${(count += 1)}`,
    onError: (error, info) => errors.push({ error, info }),
    ...serverOptions,
    store,
  })
  let events = 0
  const screen = new Map<string, number>()
  /** Keeps what a page would show after these outputs */
  const show = <Outputs extends FlowOutput[]>(outputs: Outputs): Outputs => {
    for (const { instanceId, revision, status } of snapshotsIn(outputs)) {
      if (status === 'dismissed') screen.delete(instanceId)
      else screen.set(instanceId, revision)
    }
    return outputs
  }
  return {
    show,
    /** What a page that saw the outputs of `open`, `send` and `show` sends with a prompt */
    shownRevisions: () => Object.fromEntries(screen),
    shop,
    clock,
    errors,
    store,
    registry,
    flows,
    /** Starts a Flow for the customer and returns its last snapshot */
    open: async (
      intentId: string,
      entities: Record<string, unknown> = {},
    ): Promise<FlowSnapshot> => {
      const outputs = await collect(
        flows.invoke({ intentId, entities, session: customer, threadId: thread }),
      )
      return lastSnapshot(show(outputs), intentId)
    },
    send: async (
      instanceId: string,
      event: string | ({ type: string } & Record<string, unknown>),
      eventId = `event-${(events += 1)}`,
    ): Promise<FlowOutput[]> =>
      show(
        await collect(
          flows.send({
            instanceId,
            event: typeof event === 'string' ? { type: event } : event,
            eventId,
            session: customer,
            threadId: thread,
          }),
        ),
      ),
  }
}

/** A promise that a test settles itself */
export function deferred() {
  let resolve!: (value: unknown) => void
  const promise = new Promise<unknown>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

export async function collect<Output>(outputs: AsyncIterable<Output>): Promise<Output[]> {
  const collected: Output[] = []
  for await (const output of outputs) collected.push(output)
  return collected
}

export function snapshotsIn(outputs: FlowOutput[]): FlowSnapshot[] {
  return outputs.flatMap((output) => (output.type === 'flow' ? [output.snapshot] : []))
}

export function errorsIn(outputs: FlowOutput[]) {
  return outputs.flatMap((output) => (output.type === 'error' ? [output.error] : []))
}

export function lastSnapshot(outputs: FlowOutput[], intentId: string): FlowSnapshot {
  const snapshot = snapshotsIn(outputs).findLast((candidate) => candidate.intentId === intentId)
  if (!snapshot) throw new Error(`No snapshot of ${intentId} in ${JSON.stringify(outputs)}`)
  return snapshot
}
