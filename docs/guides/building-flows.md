# Building Flows

This guide builds one Flow from an empty folder to a screen you can click and tests you can run. The
Flow is `order.cancel`: someone asks to cancel an order, the page asks your API for the order, a dialog asks for
confirmation, and the answer is either "cancelled" or the reason why it was too late.

It is a shorter version of
[the one in the example app](../../examples/coffee-shop/flows/order/cancel/), drawn with the primitives of
`@intentflow/ui` where the example has components of its own, and follows the same layout:

| File | What is in it | Who loads it |
|---|---|---|
| `flows/order/cancel/definition.ts` | Entities, props, events and the state machine | Every client |
| `flows/order/cancel/registration.ts` | The intent, the Flow's data, and what its events do, over your API | Every client that runs the Flow |
| `flows/order/cancel/component.tsx` | What the customer sees in each state | Clients with a screen |
| `flows/order/cancel/index.ts` | Exports the definition and the component | The view for an MCP host, which needs no more |

`index.ts` leaves out `registration.ts`, so that the view for an MCP host does not bundle it. There, the MCP server has
the registrations.

If you have not run a Flow yet, start with [Getting Started](../getting-started.md). The packages are not on npm
yet, so that page packs them from the repo and installs two of them in an app beside it. This guide adds the
primitives, and what the tests need. In the app's folder:

```sh
npm install ../intentflow/dist/intentflow-{core,react,ui}-0.1.0.tgz
npm install --save-dev vitest jsdom \
  @testing-library/react @testing-library/dom @testing-library/user-event
```

## The API Behind It

A Flow needs something to act on, and that is your API. This stand-in keeps orders in memory. It knows who asks, looks only
among the orders of that customer, and refuses in words that a customer can read. Save it as `api.ts`:

```ts [api.ts]
import { Hono } from 'hono'

interface StoredOrder {
  id: string
  customerId: string
  status: 'received' | 'preparing' | 'ready' | 'cancelled'
  /** In cents */
  total: number
  paidWith: string
}

export function createApi(orders: StoredOrder[]) {
  // Read your own cookie or token here
  const customerId = 'alex'
  const find = (id: string) =>
    orders.findLast((order) => order.customerId === customerId && (id === 'latest' || order.id === id))

  return new Hono()
    .get('/api/orders/:id', (c) => {
      const order = find(c.req.param('id'))
      return order ? c.json(order) : c.json({ message: 'We could not find that order.' }, 404)
    })
    .post('/api/orders/:id/cancellation', (c) => {
      const order = find(c.req.param('id'))
      if (!order) return c.json({ message: 'We could not find that order.' }, 404)
      if (order.status === 'ready') {
        const message = `Order ${order.id} is ready for pickup, so it can no longer be cancelled.`
        return c.json({ message }, 409)
      }
      // One that is cancelled already stays so, and nothing is paid back twice
      order.status = 'cancelled'
      return c.json(order)
    })
}
```

And this is the client of that API, which the page, a test and an MCP server can all use. It tells a refusal of the shop
from a request that failed. Save it as `shop.ts`:

```ts [shop.ts]
import * as z from 'zod'

export const orderSchema = z.object({
  id: z.string(),
  status: z.enum(['received', 'preparing', 'ready', 'cancelled']),
  /** In cents */
  total: z.int(),
  paidWith: z.string(),
})
export type Order = z.infer<typeof orderSchema>

/** A refusal in words for the customer */
export class ShopError extends Error {}

export type Shop = ReturnType<typeof createShop>

/** `fetch` is there for tests, and for a client that sends its own token */
export function createShop({
  url = '',
  fetch = (input: string, init: RequestInit) => globalThis.fetch(input, init),
} = {}) {
  async function request(path: string, init: RequestInit): Promise<Order> {
    const response = await fetch(`${url}/api${path}`, init)
    if (response.status >= 500) throw new Error(`${path} answered with ${response.status}`)
    const answer: unknown = await response.json()
    if (response.ok) return orderSchema.parse(answer)
    throw new ShopError(z.object({ message: z.string() }).parse(answer).message)
  }
  return {
    findOrder: (orderId = 'latest', signal?: AbortSignal) =>
      request(`/orders/${encodeURIComponent(orderId)}`, { signal }),
    cancelOrder: (orderId: string, signal?: AbortSignal) =>
      request(`/orders/${encodeURIComponent(orderId)}/cancellation`, { method: 'POST', signal }),
  }
}
```

## 1. The Definition

Decide four things, in this order:

1. **Entities**: what someone can say when they ask. Here an order number, or nothing.
2. **Props** (`schema`): what the screen needs. Here the whole order. Your API has the data; a caller
   or a model never supplies it.
3. **Events**: what the user can do (`events`), and what only a handler may report (`internalEvents`).
4. **States**: what the user can be looking at.

Save this as `flows/order/cancel/definition.ts`:

```ts [flows/order/cancel/definition.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { orderSchema } from '../../../shop.ts'

const props = z.object({ order: orderSchema })

const events = { CONFIRM: null, KEEP: null }
const internalEvents = { CANCELLED: null, REFUSED: z.object({ reason: z.string() }) }

/** Asks before it cancels an order */
export const cancelOrderFlow = defineFlow({
  intentId: 'order.cancel',
  meta: {
    title: 'Cancel Order',
    description: 'Cancel an order that is not ready yet. The screen asks to confirm it',
    category: 'orders',
    displayMode: 'modal',
  },
  entities: z.object({
    orderId: z.string().optional().describe('Order number; the latest order without one'),
  }),
  schema: props,
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  machine: setup({
    types: {} as {
      input: z.infer<typeof props>
      /** `refusal` is why the order can no longer be cancelled */
      context: { orderId: string; refusal: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
      output: { orderId: string }
    },
  }).createMachine({
    context: ({ input }) => ({ orderId: input.order.id, refusal: null }),
    output: ({ context }) => ({ orderId: context.orderId }),
    initial: 'confirming',
    states: {
      confirming: { on: { CONFIRM: 'cancelling', KEEP: 'kept' } },
      cancelling: {
        tags: 'busy',
        on: {
          CANCELLED: 'cancelled',
          REFUSED: {
            target: 'refused',
            actions: assign({ refusal: ({ event }) => event.reason }),
          },
        },
      },
      refused: { on: { KEEP: 'kept' } },
      cancelled: { type: 'final' },
      kept: { type: 'final' },
    },
  }),
})

export type CancelOrderFlow = typeof cancelOrderFlow
```

`defineFlow` checks all of this when the module loads, and throws a `FlowDefinitionError` that names the
field. TypeScript checks that the machine takes the props and the declared events.

### Rules That Bite

**Some names are taken.** An entity, or a field of an event, cannot be called `unmatched` or `confidence`. A model says with
these how well its request fits. An entity cannot be called `replaces` either, which names the open Flow that a new one
takes the place of. `createRegistry` refuses a Flow that uses them.

**The definition is pure.** Guards, `assign` actions and the context factory may use only the context and the event: no
clock, no random values, no requests. The same machine runs again from what was kept after a reload, in tests, and in the
MCP server. Work happens in a handler. `defineFlow` refuses `invoke` and `after`, because no actor or timer would run them.

**Context, props and output are JSON.** They are kept and passed on as they are. Use `z.iso.datetime()` for
a time, `z.int()` in cents for money, arrays for sets. `defineFlow` refuses a schema with a `z.date()`,
a `z.map()` or a transform. A context that JSON cannot hold fails with `INTERNAL_ERROR` when the Flow
runs, because a machine's context has no schema to check beforehand.

**The user can read all of it.** The props and the whole context are in their browser. A secret belongs in
neither.

**A component and a model may only send what is in `events`.** `CANCELLED` is an internal event, so only your handler can
say that an order was cancelled. That keeps the screen right. It protects nothing, because the user can change the page:
your API decides whether the order is cancelled.

**Every declared event needs a transition.** One that only wakes a handler takes an empty action:
`REFRESH: { actions: assign({}) }`.

**Output comes from the root of the machine.** XState drops the `output` of a final state unless the root
has one too, so `defineFlow` refuses the first without the second. Compute it from the context, as above.
A parent Flow receives it with [`done.cancelled`](../concepts/state-and-events.md#child-flows).

**A final state ends the Flow.** Nothing can be sent to it any more. That is why `refused` is not final:
when another Flow opened this one, the end would close the dialog before the reason is read.

## 2. The Registration

Three parts belong to the definition, and all three are typed by it. Save this as
`flows/order/cancel/registration.ts`:

```ts [flows/order/cancel/registration.ts]
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import { ShopError, type Shop } from '../../../shop.ts'
import { cancelOrderFlow } from './definition.ts'

export const cancelOrder = (shop: Shop): FlowRegistration => ({
  flow: cancelOrderFlow,

  // How people ask for it
  intent: defineIntent({
    flow: cancelOrderFlow,
    examples: ['Cancel my order', 'Please stop the order I just placed', 'I changed my mind'],
    keywords: ['cancel', 'changed my mind'],
    limitations: ['Cannot cancel an order that is ready'],
  }),

  // What was asked for becomes complete props
  hydrator: defineHydrator({
    flow: cancelOrderFlow,
    async hydrate({ entities, signal }) {
      try {
        return { order: await shop.findOrder(entities.orderId, signal) }
      } catch (error) {
        // The user reads the words of the shop. Anything else is a general message
        throw error instanceof ShopError ? new HydrationError(error.message) : error
      }
    },
  }),

  // Runs after the machine accepted the event
  handlers: defineEventHandlers({
    flow: cancelOrderFlow,
    handlers: {
      async CONFIRM({ props, signal }) {
        try {
          await shop.cancelOrder(props.order.id, signal)
        } catch (error) {
          // A refusal is a state of the Flow; anything else takes the event back
          if (!(error instanceof ShopError)) throw error
          return { event: { type: 'REFUSED', reason: error.message } }
        }
        return { event: { type: 'CANCELLED' } }
      },
    },
  }),
})
```

`KEEP` has no handler. It changes nothing outside the Flow, so the machine is enough.

### Rules That Bite

**Say what the Flow has and what it cannot do.** A model compares a request with the entities, the
description, the `capabilities` and the `limitations`. What fits nowhere is not dropped: the user is asked first. So
describe what the entities can hold, and what is so in any case ("Every order is to go"), or the model
asks about that too. See [When a Request Does Not Fit](ai-orchestration.md#when-a-request-does-not-fit).

**No secret and no database.** This file is in the page's bundle. It calls your API, and the API checks who asks and
whether the order is theirs. `entities` come from a model or a user, so `orderId` can be anybody's.

**Pass `idempotencyKey` to your API with whatever must not happen twice.** Cancelling an order twice is the same as once,
so this Flow does not need it. An order, a payment or a message does: a request can succeed and its answer still get
lost, and then the user presses again. That press has the same key, so your API can give the first answer again. [Your
API](your-api.md#3-take-an-idempotency-key) says how.

**An expected refusal is an event; a surprise is a thrown error.** When a handler throws, the Flow goes
back to the state before the event and the component gets the error. A `FlowError` keeps its code and
message. Anything else reaches the user as a general message with the code `MUTATION_FAILED`, and the
original goes to `onError` of the client. It matters for the key as well: a refusal that is returned counts as an answer,
and the next try has a new key.

**A handler has a time limit.** After `handlerTimeoutMs` (60 seconds by default) the event fails with
`TIMEOUT` and the Flow goes back. Until then the user can still do what needs no handler, but the Flow does not close and
no other handler of it starts. Give calls that may hang the `signal` that handlers and hydrators receive.

**Put nothing into the props that differs each time**, such as the time of now, unless it is meant. Over MCP the Flow is
made anew for each call, and a user who agreed to other props is asked again.

**A handler must not wait for its own Flow.** Do not `await` something that changes the same instance. To
lead on to another Flow, end in a final state with a [follow-up](../concepts/state-and-events.md#follow-ups).

**Props that a handler clears must be nullable.** The `props` a handler returns are merged into the
current ones, and `undefined` means "not changed":

<!-- sample setup
import { defineFlow, type EventUnion } from '@intentflow/core'
import { defineEventHandlers } from '@intentflow/core/runtime'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { orderSchema, type Order } from './shop.ts'
declare function findOrder(orderId: string): Promise<Order>
const events = { REFRESH: null }
const machine = setup({ types: {} as { events: EventUnion<typeof events> } }).createMachine({
  initial: 'following',
  states: { following: { on: { REFRESH: { actions: assign({}) } } } },
})
-->

```ts
const trackOrderFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show the status of an order' },
  // `notice: z.string().optional()` could be set, and never removed again
  schema: z.object({ order: orderSchema, notice: z.string().nullable() }),
  events,
  machine,
})

const handlers = defineEventHandlers({
  flow: trackOrderFlow,
  handlers: {
    REFRESH: async ({ props }) => ({
      props: { order: await findOrder(props.order.id), notice: null },
    }),
  },
})
```

### When Several Flows Show the Same Order

This Flow is alone, so nothing else on the page has to hear of the cancellation. Once there is a receipt or a tracker beside
it, name the order in `about` of each definition:

<!-- sample setup
import { defineFlow } from '@intentflow/core'
import { createRegistry, type FlowRegistration } from '@intentflow/core/runtime'
import { createMachine } from 'xstate'
import * as z from 'zod'
import { createShop, orderSchema } from './shop.ts'
const machine = createMachine({ initial: 'confirming', states: { confirming: {} } })
declare const flows: FlowRegistration[]
-->

```ts
const cancelOrderFlow = defineFlow({
  intentId: 'order.cancel',
  meta: { title: 'Cancel Order', description: 'Cancel an order that is not ready yet' },
  schema: z.object({ order: orderSchema }),
  machine,
  about: { record: 'order', id: ({ props }) => props.order.id },
})

const shop = createShop()
const registry = createRegistry({
  name: 'coffee-shop',
  version: '1.0.0',
  readers: { order: (id, { signal }) => shop.findOrder(id, signal) },
  flows,
})
```

After `CONFIRM`, the client then asks for the order once and gives it to every Flow about it, finished ones too. This
`findOrder` throws for an order that does not exist, which `onError` hears of; a reader that answers `undefined` says it quietly. [Flows About the
Same Record](../concepts/state-and-events.md#flows-about-the-same-record) has the rest.

## 3. The Component

A Flow component takes no props of its own. The hooks give it the Flow it is rendered in, typed by the
definition. Save this as `flows/order/cancel/component.tsx`:

```tsx [flows/order/cancel/component.tsx]
import {
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
} from '@intentflow/react'
import { Button, Card, Text, XStack, YStack } from '@intentflow/ui'
import { useEffect } from 'react'
import type { CancelOrderFlow } from './definition.ts'

export function CancelOrder() {
  const { order } = useFlowProps<CancelOrderFlow>()
  const { context, matches, hasTag, can } = useFlowState<CancelOrderFlow>()
  const dispatch = useFlowDispatch<CancelOrderFlow>()
  const { dismiss } = useFlow()
  const error = useFlowError()

  // Nothing is left to say, so the dialog closes itself
  const isKept = matches('kept')
  useEffect(() => {
    if (isKept) void dismiss()
  }, [isKept, dismiss])

  if (matches('cancelled')) {
    return (
      <YStack gap="$4">
        <Text variant="heading">Order {order.id} Is Cancelled</Text>
        <Text accessibilityRole="alert">
          ${(order.total / 100).toFixed(2)} goes back to {order.paidWith}.
        </Text>
        <Button onPress={() => void dismiss()}>Done</Button>
      </YStack>
    )
  }
  if (matches('refused')) {
    return (
      <YStack gap="$4">
        <Text variant="heading">Too Late to Cancel Order {order.id}</Text>
        <Text accessibilityRole="alert">{context.refusal}</Text>
        <Button onPress={() => void dispatch('KEEP')}>Close</Button>
      </YStack>
    )
  }
  return (
    <YStack gap="$4">
      <Text variant="heading">Cancel Order {order.id}?</Text>
      {error && (
        <Card variant="error" accessibilityRole="alert">
          <Text>{error.message}</Text>
        </Card>
      )}
      <XStack gap="$2" justifyContent="flex-end">
        <Button variant="secondary" disabled={!can('KEEP')} onPress={() => void dispatch('KEEP')}>
          Keep Order
        </Button>
        <Button
          variant="destructive"
          loading={hasTag('busy')}
          onPress={() => void dispatch('CONFIRM')}
        >
          Cancel Order
        </Button>
      </XStack>
    </YStack>
  )
}
```

- Ask the Flow what is possible, not yourself: `can('KEEP')` is true only while the machine takes the
  event.
- Tag the states that wait for your API (`busy` here) and disable or spin on the tag. A second click on
  a button that stays enabled is a second event, which the machine does not take.
- Show `useFlowError()`. It is how the user learns that a handler failed.
- `@intentflow/ui` is optional. Any React component can call the hooks.

`flows/order/cancel/index.ts` exports what a view needs:

```ts [flows/order/cancel/index.ts]
export { CancelOrder } from './component.tsx'
export { cancelOrderFlow, type CancelOrderFlow } from './definition.ts'
```

## 4. Test It

A Flow is tested in two halves. The first runs the real client with your registration, and your API behind it in the same
process. Save this as `flows/order/cancel/registration.test.ts`:

```ts [flows/order/cancel/registration.test.ts]
import { createFlowClient, createRegistry, keywordMatcher } from '@intentflow/core/runtime'
import { expect, test } from 'vitest'
import { createApi } from '../../../api.ts'
import { createShop } from '../../../shop.ts'
import { cancelOrder } from './registration.ts'

function openShop(status: 'received' | 'ready') {
  const order = { id: '1001', customerId: 'alex', status, total: 1050, paidWith: 'Visa ending 4242' }
  const api = createApi([order])
  const shop = createShop({
    url: 'http://shop',
    fetch: async (input, init) => api.fetch(new Request(input, init)),
  })
  const client = createFlowClient({
    registry: createRegistry({ name: 'shop', version: '1.0.0', flows: [cancelOrder(shop)] }),
    matcher: keywordMatcher(),
    session: { userId: 'alex' },
  })
  return { order, client, flow: () => client.getState().flows[0]! }
}

test('cancels the latest order after asking', async () => {
  const { order, client, flow } = openShop('received')
  await client.prompt('Cancel my order')
  expect(flow()).toMatchObject({ intentId: 'order.cancel', state: 'confirming' })
  expect(order.status).toBe('received')

  expect(await client.send(flow().instanceId, 'CONFIRM')).toBe(true)
  expect(flow()).toMatchObject({ state: 'cancelled', output: { orderId: '1001' } })
  expect(order.status).toBe('cancelled')
})

test('an order that is ready is refused with the reason', async () => {
  const { client, flow } = openShop('ready')
  await client.invoke('order.cancel')
  await client.send(flow().instanceId, 'CONFIRM')
  expect(flow()).toMatchObject({
    state: 'refused',
    context: { refusal: 'Order 1001 is ready for pickup, so it can no longer be cancelled.' },
  })
})
```

The second half is the component, with a stand-in for the handler. Save this as
`flows/order/cancel/component.test.tsx`:

```tsx [flows/order/cancel/component.test.tsx]
// @vitest-environment jsdom
import { FlowTestProvider } from '@intentflow/react/testing'
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, expect, test } from 'vitest'
import { CancelOrder, cancelOrderFlow } from './index.ts'

const order = { id: '1001', status: 'received', total: 1050, paidWith: 'Visa ending 4242' } as const

// Testing Library does this itself only when Vitest runs with `globals: true`
afterEach(cleanup)

test('confirming cancels and says where the money goes', async () => {
  render(
    <FlowTestProvider
      flow={cancelOrderFlow}
      session={{ userId: 'alex' }}
      props={{ order }}
      handlers={{ CONFIRM: () => ({ event: { type: 'CANCELLED' } }) }}
    >
      <CancelOrder />
    </FlowTestProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Cancel Order' }))
  expect(await screen.findByText('$10.50 goes back to Visa ending 4242.')).toBeDefined()
})
```

`npx vitest run --root .` runs both. The `--root` is for an app from Getting Started, whose `vite.config.ts` names
`web` as its root, where Vitest would find no tests. [Testing](testing.md) has the rest: machines on their own, failures, and a real browser.

## 5. Register and Render It

The server has nothing of IntentFlow. It serves your API, here in `server.ts`, in place of the one from Getting Started:

```ts [server.ts]
import { serve } from '@hono/node-server'
import { createApi } from './api.ts'

const api = createApi([
  { id: '1001', customerId: 'alex', status: 'received', total: 1050, paidWith: 'Visa ending 4242' },
])

serve({ fetch: api.fetch, port: 4000 }, ({ port }) => {
  console.log(`API on http://localhost:${port}`)
})
```

In the page, the registration goes into a registry, and the client gets that. The component registry says which component
renders which Flow. Save this as `app.tsx`:

```tsx [app.tsx]
import { createRegistry, keywordMatcher } from '@intentflow/core/runtime'
import {
  createClientRegistry,
  createFlowClient,
  FlowHost,
  IntentFlowProvider,
  useIntentFlow,
} from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { CancelOrder } from './flows/order/cancel/index.ts'
import { cancelOrder } from './flows/order/cancel/registration.ts'
import { createShop } from './shop.ts'

const client = createFlowClient({
  registry: createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [cancelOrder(createShop())],
  }),
  matcher: keywordMatcher(),
  // Who your page says is signed in. Your API finds out by itself
  session: { userId: 'alex' },
})
const components = createClientRegistry({ 'order.cancel': CancelOrder })

function Ask() {
  const { prompt, isAnswering } = useIntentFlow()
  return (
    <button disabled={isAnswering} onClick={() => void prompt('Cancel my order')}>
      Cancel My Order
    </button>
  )
}

export function App() {
  return (
    <IntentFlowProvider client={client} registry={components}>
      <Ask />
      <FlowHost container={FlowContainer} />
    </IntentFlowProvider>
  )
}
```

`web/main.tsx` from Getting Started now only has to render it:

```tsx [web/main.tsx]
import { createRoot } from 'react-dom/client'
import { App } from '../app.tsx'

createRoot(document.querySelector('#root')!).render(<App />)
```

Run `node server.ts`, and `npx vite` in a second terminal, and open the address it prints. **Cancel My Order** opens a dialog
that asks "Cancel Order 1001?". Press **Cancel Order** in it, and it says that $10.50 goes back to Visa ending 4242.

[Deployment](deployment.md) says what changes when others use it.

## Adding a Flow to the Example App

To try a Flow of your own inside a working app, put it in a clone of the repo:

1. Make `examples/coffee-shop/flows/<domain>/<action>/` with the four files. `flows/order/cancel` is
   the smallest one there, and `flows/menu/browse` needs no event handlers. The shop's own buttons, cards and lists are in `components/`.
   What the Flow needs of the shop goes into `server/api.ts` and `shop/client.ts`.
2. Add the registration to `flows/registry.ts`.
3. Add the definition and the component to `flows/index.ts`. Make a component for React Native in
   `examples/coffee-shop-native/flows/` too, and add it to the `index.ts` there; a test fails without one.
4. Add a prompt for it to `server/matching.test.ts`.

```sh
make init    # once; choose "In the Browser" when it asks
make start   # the app on http://localhost:4100
make test package=coffee-shop
make test package=coffee-shop-native
```
