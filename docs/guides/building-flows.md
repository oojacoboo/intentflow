# Building Flows

This guide builds one Flow from an empty folder to a screen you can click and tests you can run. The
Flow is `order.cancel`: someone asks to cancel an order, the server finds the order, a dialog asks for
confirmation, and the answer is either "cancelled" or the reason why it was too late.

It is a shorter version of
[the one in the example app](../../examples/coffee-shop/flows/order/cancel/), drawn with the primitives of
`@intentflow/ui` where the example has components of its own, and follows the same layout:

| File | What is in it | Who loads it |
|---|---|---|
| `flows/order/cancel/definition.ts` | Entities, props, events and the state machine | Server and client |
| `flows/order/cancel/server.ts` | The intent, the Flow's data, and what its events do | Server only |
| `flows/order/cancel/component.tsx` | What the customer sees in each state | Client only |
| `flows/order/cancel/index.ts` | Exports the definition and the component | Client only |

`index.ts` never exports `server.ts`. Whatever the client imports ends up in the browser bundle.

If you have not run a Flow yet, start with [Getting Started](../getting-started.md). The packages are not on npm
yet, so that page packs them from the repo and installs three of them in an app beside it. This guide adds the
primitives, and what the tests need. In the app's folder:

```sh
npm install ../intentflow/dist/intentflow-{core,server,react,ui}-0.1.0.tgz
npm install --save-dev vitest jsdom \
  @testing-library/react @testing-library/dom @testing-library/user-event
```

## The Shop Behind It

A Flow needs something to act on. This stand-in keeps orders in memory. Yours is your own database and
payment provider. Save this as `shop.ts`:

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

export function createShop(orders: (Order & { customerId: string })[]) {
  const refunds = new Map<string, Order>()
  const find = (customerId: string, orderId?: string) =>
    orders.findLast(
      (order) => order.customerId === customerId && (orderId === undefined || order.id === orderId),
    )

  return {
    async findOrder(customerId: string, orderId?: string): Promise<Order | undefined> {
      const order = find(customerId, orderId)
      return order && orderSchema.parse(order)
    },

    /** Pays the money back once for each key, however often it is called */
    async cancelOrder(customerId: string, orderId: string, idempotencyKey: string): Promise<Order> {
      const refunded = refunds.get(idempotencyKey)
      if (refunded) return refunded
      const order = find(customerId, orderId)
      if (!order) throw new ShopError(`You have no order ${orderId}.`)
      if (order.status === 'ready') {
        throw new ShopError(`Order ${orderId} is ready for pickup, so it can no longer be cancelled.`)
      }
      order.status = 'cancelled'
      const cancelled = orderSchema.parse(order)
      refunds.set(idempotencyKey, cancelled)
      return cancelled
    },
  }
}
```

## 1. The Definition

Decide four things, in this order:

1. **Entities**: what someone can say when they ask. Here an order number, or nothing.
2. **Props** (`schema`): what the screen needs. Here the whole order. The server fills them in; a caller
   or a model never does.
3. **Events**: what the user can do (`events`), and what only the server may report (`internalEvents`).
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
    description: 'Cancel an order that is not ready yet, after asking for confirmation',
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

**The definition is pure.** The machine runs on the server, and again in the browser when the client
[predicts](../concepts/state-and-events.md#prediction) an event. Guards, `assign` actions and the context factory may
use only the context and the event: no clock, no random values, no requests. Work happens in a handler,
on the server. `defineFlow` refuses `invoke` and `after`, because no actor or timer would run them.

**Context, props and output are JSON.** They are stored and sent as they are. Use `z.iso.datetime()` for
a time, `z.int()` in cents for money, arrays for sets. `defineFlow` refuses a schema with a `z.date()`,
a `z.map()` or a transform. A context that JSON cannot hold fails with `INTERNAL_ERROR` when the Flow
runs, because a machine's context has no schema to check beforehand.

**The user can read all of it.** The client gets every prop and the whole context. A secret belongs in
neither.

**A client may only send what is in `events`.** `CANCELLED` is an internal event, so nobody can claim
from the browser that an order was cancelled. The server refuses it with `INVALID_EVENT`.

**Every declared event needs a transition.** One that only wakes a handler takes an empty action:
`REFRESH: { actions: assign({}) }`.

**Output comes from the root of the machine.** XState drops the `output` of a final state unless the root
has one too, so `defineFlow` refuses the first without the second. Compute it from the context, as above.
A parent Flow receives it with [`done.cancelled`](../concepts/state-and-events.md#child-flows).

**A final state ends the Flow.** Nothing can be sent to it any more. That is why `refused` is not final:
when another Flow opened this one, the end would close the dialog before the reason is read.

## 2. The Server Part

Three parts belong to the definition, and all three are typed by it. Save this as `flows/order/cancel/server.ts`:

```ts [flows/order/cancel/server.ts]
import { FlowError, type Session } from '@intentflow/core'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  type FlowRegistration,
} from '@intentflow/server'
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
    async hydrate({ entities, session }) {
      const order = await shop.findOrder(customerIdOf(session), entities.orderId)
      if (!order) throw new HydrationError('I could not find that order.')
      return { order }
    },
  }),

  // Runs after the machine accepted the event
  handlers: defineEventHandlers({
    flow: cancelOrderFlow,
    handlers: {
      async CONFIRM({ props, session, idempotencyKey }) {
        try {
          await shop.cancelOrder(customerIdOf(session), props.order.id, idempotencyKey)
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

function customerIdOf({ userId }: Session): string {
  if (!userId) throw new FlowError('AUTH_REQUIRED', 'Please sign in to continue.')
  return userId
}
```

`KEEP` has no handler. It changes nothing outside the Flow, so the machine is enough.

### Rules That Bite

**Check ownership in the hydrator and in the handler.** `entities` come from a model or a client, so
`orderId` can be anybody's. `shop.findOrder` looks only among the customer's own orders.

**Pass `idempotencyKey` to whatever costs money.** A request to a payment provider can succeed and its answer
still get lost, so the handler, or the provider's own library, tries again. With the same key it pays back once.
The server makes the key from the instance, the event and its `eventId`; the next click has another one. Do not
use the `eventId` alone: the client chooses it.

**An expected refusal is an event; a surprise is a thrown error.** When a handler throws, the Flow goes
back to the state before the event and the client gets the error. A `FlowError` keeps its code and
message. Anything else reaches the user as a general message with the code `MUTATION_FAILED`, and the
original goes to `onError` of the Flow server.

**A handler has a time limit.** After `handlerTimeoutMs` (60 seconds by default) the event fails with
`TIMEOUT` and the Flow goes back. Until then nothing can change the instance, not even closing it. Give
calls that may hang the `signal` that handlers and hydrators receive. The work may have succeeded all the
same, and a second click has a new `idempotencyKey`, so look for an earlier result first where doing it
twice would hurt.

**A handler must not wait for its own Flow.** Do not `await` something that changes the same instance. To
lead on to another Flow, end in a final state with a [follow-up](../concepts/state-and-events.md#follow-ups).

**Props that a handler clears must be nullable.** The `props` a handler returns are merged into the
current ones, and `undefined` means "not changed":

<!-- sample setup
import { defineFlow, type EventUnion } from '@intentflow/core'
import { defineEventHandlers } from '@intentflow/server'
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
- Tag the states that wait for the server (`busy` here) and disable or spin on the tag. A second click on
  a button that stays enabled reaches the server as a second event, which refuses it.
- Show `useFlowError()`. It is how the user learns that a handler failed.
- `@intentflow/ui` is optional. Any React component can call the hooks.

The client needs the definition and the component, so `flows/order/cancel/index.ts` exports both:

```ts [flows/order/cancel/index.ts]
export { CancelOrder } from './component.tsx'
export { cancelOrderFlow, type CancelOrderFlow } from './definition.ts'
```

## 4. Test It

A Flow is tested in two halves. The server half runs the real Flow server, with your shop behind it.
Save this as `flows/order/cancel/server.test.ts`:

```ts [flows/order/cancel/server.test.ts]
import type { FlowSnapshot } from '@intentflow/core'
import { createFlowServer, createRegistry, type FlowOutput } from '@intentflow/server'
import { expect, test } from 'vitest'
import { createShop } from '../../../shop.ts'
import { cancelOrder } from './server.ts'

const session = { userId: 'alex' }
const threadId = 'thread-1'

function openShop(status: 'received' | 'ready') {
  const shop = createShop([
    { id: '1001', customerId: 'alex', status, total: 1050, paidWith: 'Visa ending 4242' },
  ])
  const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: [cancelOrder(shop)] })
  return { shop, flows: createFlowServer({ registry }) }
}

async function lastSnapshot(outputs: AsyncIterable<FlowOutput>): Promise<FlowSnapshot> {
  let last: FlowSnapshot | undefined
  for await (const output of outputs) if (output.type === 'flow') last = output.snapshot
  if (!last) throw new Error('No Flow came back')
  return last
}

test('cancels the latest order after asking', async () => {
  const { shop, flows } = openShop('received')
  const question = await lastSnapshot(flows.prompt({ text: 'Cancel my order', session, threadId }))
  expect(question).toMatchObject({ intentId: 'order.cancel', state: 'confirming' })

  const { instanceId } = question
  const event = { type: 'CONFIRM' }
  const answer = await lastSnapshot(
    flows.send({ instanceId, event, eventId: 'click-1', session, threadId }),
  )
  expect(answer).toMatchObject({ state: 'cancelled', output: { orderId: '1001' } })
  expect(await shop.findOrder('alex')).toMatchObject({ status: 'cancelled' })
})

test('an order that is ready is refused with the reason', async () => {
  const { flows } = openShop('ready')
  const { instanceId } = await lastSnapshot(
    flows.invoke({ intentId: 'order.cancel', session, threadId }),
  )
  const event = { type: 'CONFIRM' }
  const answer = await lastSnapshot(
    flows.send({ instanceId, event, eventId: 'click-1', session, threadId }),
  )
  expect(answer).toMatchObject({
    state: 'refused',
    context: { refusal: 'Order 1001 is ready for pickup, so it can no longer be cancelled.' },
  })
})
```

The component half runs the Flow in memory, with a stand-in for the handler. Save this as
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

On the server, the registration goes into a registry, and one handler serves every Flow in it. Save this as `server.ts`, in
place of the one from Getting Started. To keep that page's Flow as well, import its `placeOrder` and add it to `flows`:

```ts [server.ts]
import { serve } from '@hono/node-server'
import { createAgentHandler, createFlowServer, createRegistry } from '@intentflow/server'
import { cancelOrder } from './flows/order/cancel/server.ts'
import { createShop } from './shop.ts'

const shop = createShop([
  { id: '1001', customerId: 'alex', status: 'received', total: 1050, paidWith: 'Visa ending 4242' },
])

const flows = createFlowServer({
  registry: createRegistry({ name: 'coffee-shop', version: '1.0.0', flows: [cancelOrder(shop)] }),
})

/** `(request: Request) => Promise<Response>` */
export const handler = createAgentHandler(flows, {
  // Read your own cookie or token here
  resolveSession: () => ({ userId: 'alex' }),
})

serve({ fetch: handler, port: 4000 }, ({ port }) => {
  console.log(`Flow server on http://localhost:${port}`)
})
```

In the browser, the client registry says which component renders which Flow, and the definition lets the
client show the result of a click before the server answers. Save this as `app.tsx`:

```tsx [app.tsx]
import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useIntentFlow,
} from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { CancelOrder, cancelOrderFlow } from './flows/order/cancel/index.ts'

const client = createAgUiClient({ url: '/agent', flows: [cancelOrderFlow] })
const registry = createClientRegistry({ 'order.cancel': CancelOrder })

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
    <IntentFlowProvider client={client} registry={registry}>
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

[Deployment](deployment.md) shows how to serve `handler` on other runtimes.

## Adding a Flow to the Example App

To try a Flow of your own inside a working app, put it in a clone of the repo:

1. Make `examples/coffee-shop/flows/<domain>/<action>/` with the four files. `flows/order/cancel` is
   the smallest one there, and `flows/menu/browse` needs no event handlers. The shop's own buttons, cards and lists are in `components/`.
2. Add the server part to `server/registry.ts`.
3. Add the definition and the component to `flows/index.ts`.
4. Add a prompt for it to `server/matching.test.ts`.

```sh
make init    # once; choose "In the Browser" when it asks
make start   # the app on http://localhost:4100
make test package=coffee-shop
```
