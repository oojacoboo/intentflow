/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type EventUnion, type FlowError, type FlowSnapshot } from '../../index.ts'
import {
  createFlowClient,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type ErrorInfo,
  type FlowClientOptions,
  type FlowRegistration,
} from '../../runtime.ts'
import { settled } from './engine.ts'

const orderSchema = z.object({ id: z.string(), status: z.string(), note: z.string().optional() })
export type Order = z.infer<typeof orderSchema>

const metaOf = (title: string) => ({ title, description: title })

const placeEvents = { CONFIRM: null, SET_NOTE: z.object({ note: z.string() }) }
const placeInternalEvents = { SUCCESS: z.object({ orderId: z.string() }) }

/** An order, which is about a record once it has been placed */
const placeFlow = defineFlow({
  intentId: 'order.place',
  meta: metaOf('Place Order'),
  schema: z.object({ order: orderSchema.optional() }),
  events: placeEvents,
  internalEvents: placeInternalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null; note: string }
      events: EventUnion<typeof placeEvents> | EventUnion<typeof placeInternalEvents>
    },
  }).createMachine({
    context: { orderId: null, note: '' },
    initial: 'review',
    states: {
      review: {
        on: {
          CONFIRM: 'paying',
          SET_NOTE: { actions: assign({ note: ({ event }) => event.note }) },
        },
      },
      paying: {
        on: {
          SUCCESS: { target: 'placed', actions: assign({ orderId: ({ event }) => event.orderId }) },
        },
      },
      placed: { type: 'final' },
    },
  }),
  about: { record: 'order', id: ({ context }) => context.orderId ?? undefined },
})

const trackEvents = { REFRESH: null, CANCEL: null }
const trackInternalEvents = {
  STATUS_CHANGED: z.object({ status: z.string() }),
  'done.cancelled': null,
  'done.dismissed': null,
}

/** The status of an order. It ends with the order, and asks before it cancels one */
export const trackFlow = defineFlow({
  intentId: 'order.track',
  meta: metaOf('Track Order'),
  entities: z.object({ orderId: z.string() }),
  schema: z.object({ order: orderSchema }),
  events: trackEvents,
  internalEvents: trackInternalEvents,
  machine: setup({
    types: {} as {
      input: { order: Order }
      context: { status: string }
      events: EventUnion<typeof trackEvents> | EventUnion<typeof trackInternalEvents>
      meta: {
        child?: { intentId: string; entities: (given: { props: { order: Order } }) => object }
      }
    },
  }).createMachine({
    context: ({ input }) => ({ status: input.order.status }),
    initial: 'following',
    states: {
      following: {
        always: { target: 'over', guard: ({ context }) => context.status === 'cancelled' },
        on: {
          REFRESH: { actions: assign({}) },
          CANCEL: 'asking',
          STATUS_CHANGED: { actions: assign({ status: ({ event }) => event.status }) },
        },
      },
      asking: {
        meta: {
          child: {
            intentId: 'order.cancel',
            // They change with the order, although the question stays the same
            entities: ({ props: { order } }) => ({ orderId: order.id, seenStatus: order.status }),
          },
        },
        on: { 'done.cancelled': 'following', 'done.dismissed': 'following' },
      },
      over: { type: 'final' },
    },
  }),
  about: {
    record: 'order',
    id: ({ props: { order } }) => order.id,
    event: ({ props: { order } }) => ({ type: 'STATUS_CHANGED', status: order.status }),
  },
})

const cancelInternalEvents = { CANCELLED: null }

const cancelFlow = defineFlow({
  intentId: 'order.cancel',
  meta: { ...metaOf('Cancel Order'), displayMode: 'modal' },
  entities: z.object({ orderId: z.string(), seenStatus: z.string().optional() }),
  schema: z.object({ order: orderSchema }),
  events: { CONFIRM: null },
  internalEvents: cancelInternalEvents,
  machine: setup({
    types: {} as { events: { type: 'CONFIRM' } | { type: 'CANCELLED' } },
  }).createMachine({
    initial: 'asking',
    states: {
      asking: { on: { CONFIRM: 'cancelling' } },
      cancelling: { on: { CANCELLED: 'cancelled' } },
      cancelled: { type: 'final' },
    },
  }),
  about: { record: 'order', id: ({ props: { order } }) => order.id },
})

export interface OrdersOptions {
  /** False for the same Flows without `about` */
  isAboutOrders?: boolean
  extraFlows?: FlowRegistration[]
}

/** An API with orders, the Flows about them, and what was asked of it in what order */
export function createOrders({ isAboutOrders = true, extraFlows = [] }: OrdersOptions = {}) {
  const orders = new Map<string, Order>()
  /** `GET` is a hydrator or a handler, and `READ` the reader */
  const requests: string[] = []
  /** What the next requests of a kind do instead, such as to fail */
  const instead: Partial<Record<'GET' | 'READ' | 'CANCEL', () => unknown>> = {}

  async function answer(kind: keyof typeof instead, id: string, usual: () => unknown) {
    requests.push(`${kind} ${id}`)
    return structuredClone(await (instead[kind] ?? usual)()) as Order
  }
  const find = (id: string) => answer('GET', id, () => orders.get(id))

  const withoutAbout = <Flow extends { about?: unknown }>(flow: Flow): Flow =>
    isAboutOrders ? flow : { ...flow, about: undefined }
  const [place, track, cancel] = [placeFlow, trackFlow, cancelFlow].map(withoutAbout) as [
    typeof placeFlow,
    typeof trackFlow,
    typeof cancelFlow,
  ]
  const look = async ({ props }: { props: { order: Order } }) => {
    const order = await find(props.order.id)
    return { props: { order }, event: { type: 'STATUS_CHANGED', status: order.status } } as const
  }

  const flows: FlowRegistration[] = [
    {
      flow: place,
      intent: defineIntent({ flow: place, examples: ['Order a latte'] }),
      handlers: defineEventHandlers({
        flow: place,
        handlers: {
          CONFIRM() {
            const orderId = String(1001 + orders.size)
            requests.push(`POST ${orderId}`)
            orders.set(orderId, { id: orderId, status: 'received' })
            return { event: { type: 'SUCCESS', orderId } }
          },
        },
      }),
    },
    {
      flow: track,
      intent: defineIntent({ flow: track, examples: ['Where is my order?'] }),
      hydrator: defineHydrator({
        flow: track,
        hydrate: async ({ entities }) => ({ order: await find(entities.orderId) }),
      }),
      handlers: defineEventHandlers({
        flow: track,
        readOnly: true,
        handlers: { REFRESH: look, 'done.*': look },
      }),
    },
    {
      flow: cancel,
      intent: defineIntent({ flow: cancel, examples: ['Cancel my order'] }),
      hydrator: defineHydrator({
        flow: cancel,
        hydrate: async ({ entities }) => ({ order: await find(entities.orderId) }),
      }),
      handlers: defineEventHandlers({
        flow: cancel,
        handlers: {
          async CONFIRM({ props: { order } }) {
            await answer('CANCEL', order.id, () => {
              orders.set(order.id, { ...order, status: 'cancelled' })
            })
            return { event: 'CANCELLED' }
          },
        },
      }),
    },
    ...extraFlows,
  ]
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows,
    readers: { order: (id) => answer('READ', id, () => orders.get(id)) },
  })
  return { orders, requests, instead, registry }
}

type Orders = ReturnType<typeof createOrders>

/** What a Flow shows of its order */
const statusOf = ({ props }: FlowSnapshot) => (props.order as Order | undefined)?.status

/** A client over the orders, with ids that count up and a clock that goes on by itself */
export function createOrdersClient({
  extraFlows,
  isAboutOrders,
  api = createOrders({ extraFlows, isAboutOrders }),
  firstId = 1,
  ...options
}: OrdersOptions & { api?: Orders; firstId?: number } & Partial<FlowClientOptions> = {}) {
  const errors: { error: FlowError; info: ErrorInfo }[] = []
  let nextId = firstId
  let time = Date.parse('2026-01-01T09:00:00Z')
  const client = createFlowClient({
    registry: api.registry,
    generateId: () => `id_${nextId++}`,
    now: () => (time += 1000),
    onError: (error, info) => errors.push({ error, info }),
    ...options,
  })
  /** The last live Flow of an intent */
  function flow(intentId: string): FlowSnapshot {
    const found = client.getState().flows.findLast((snapshot) => snapshot.intentId === intentId)
    if (found) return found
    throw new Error(`${intentId} is not open: ${JSON.stringify(client.getState().errors)}`)
  }
  return {
    ...api,
    client,
    errors,
    flow,
    /** Opens a Flow about an order, and waits for what that sets off */
    open: async (intentId: string, orderId = '1001'): Promise<FlowSnapshot> => {
      await client.invoke(intentId, intentId === 'order.place' ? {} : { orderId })
      await settled()
      return flow(intentId)
    },
    /** Sends an event to the last Flow of an intent, and waits for what that sets off */
    send: async (intentId: string, type: string): Promise<boolean> => {
      const isTaken = await client.send(flow(intentId).instanceId, type)
      await settled()
      return isTaken
    },
    refresh: (id = '1001') => client.refresh({ record: 'order', id }),
    /** What each Flow shows of its order, in the order of the feed */
    statuses: () => client.getState().flows.map((shown) => [shown.intentId, statusOf(shown)]),
    /** What was asked of the API since the last call of this */
    takeRequests: (): string[] => api.requests.splice(0),
  }
}

/** The client with order 1001 placed, and the Flows of `intentIds` opened about it */
export async function placeOrder(
  options: Parameters<typeof createOrdersClient>[0] = {},
  ...intentIds: string[]
) {
  const shop = createOrdersClient(options)
  await shop.open('order.place')
  await shop.send('order.place', 'CONFIRM')
  for (const intentId of intentIds) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a user opens them
    await shop.open(intentId)
  }
  shop.takeRequests()
  return shop
}
