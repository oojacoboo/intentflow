# Flows

A **Flow** is the screen that answers an [intent](intents.md), one thing someone can ask your application for, such
as placing an order, tracking it or cancelling it. Each intent has one. Unlike a page, a Flow has no URL. It opens
when someone asks for it.

A Flow brings three things together:

- **What goes in**: a schema for what can be read from the request (the *entities*), and one for what the
  component shows (the *props*).
- **What can happen**: a state machine, with the events that a user may send in each state.
- **What it looks like**: a React component.

The first two are the definition, which the server and the client share. The component belongs to the client.
The parts that only the server needs (how people ask for the intent, where the data comes from, what the events
do) are registered on the server.

## A Definition

This is the whole definition of `order.cancel` in the [coffee shop
example](../../examples/coffee-shop/README.md). It asks before it cancels an order, and tells the user when it
is too late. The file is `flows/order/cancel/definition.ts`:

<!-- sample file shop/order.ts
export * from 'repo/examples/coffee-shop/shop/order.ts'
-->

```ts [flows/order/cancel/definition.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { orderSchema } from '../../../shop/order.ts'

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
  schema: z.object({ order: orderSchema }),
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  machine: setup({
    types: {} as {
      /** Why the order can no longer be cancelled */
      context: { refusal: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { refusal: null },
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
      // Not final, as the Flow that opened this one would close it before the reason is read
      refused: { on: { KEEP: 'kept' } },
      cancelled: { type: 'final' },
      kept: { type: 'final' },
    },
  }),
})

export type CancelOrderFlow = typeof cancelOrderFlow
```

| Option | What it is |
| --- | --- |
| `intentId` | The name of the intent that the Flow answers, lower case and dotted. See [Intents](intents.md#the-name-of-an-intent) |
| `meta.title` | Shown to users when the Flow has to be named. Required |
| `meta.description` | What the Flow does, in a sentence. A model reads it to choose. Required |
| `meta.category` | Groups Flows in the registry |
| `meta.displayMode` | `inline` (the default), `modal`, `sheet` or `fullscreen`. See [Rendering](rendering.md#display-modes) |
| `meta.dismissable` | Whether the user can close it before it is finished. `true` by default |
| `entities` | What a caller may supply: a model, an MCP host, the client or another Flow. None by default |
| `schema` | The props. Only your server makes them |
| `events` | The events a client may send, each with a schema for its payload, or `null` for none |
| `internalEvents` | Events that only the server raises, with their payloads |
| `machine` | An XState 5 machine, made with `setup(...).createMachine(...)` or `createMachine(...)` |
| `permissions` | Who may use it: `auth`, `roles`, `scopes`, `features`. See [Registry](registry.md#permissions) |
| `version` | Sent along in each snapshot. For your information only |

`EventUnion` turns the maps of schemas into the types of the machine's events, so that they are written down
once. From the definition you also get `FlowProps`, `FlowEntities`, `FlowEvent`, `FlowContext` and
`FlowStateValue`, for example `FlowProps<CancelOrderFlow>`.

## Entities Are Not Props

The user says "cancel my order". They have not said which one, what is in it, or what they get back. So the
entities of this Flow are one optional `orderId`, and its props are a complete order.

Your **hydrator** makes the second from the first, on the server, with data that no caller can supply. In the
coffee shop, the part of `flows/order/cancel/server.ts` that does it is:

<!-- sample file flows/session.ts
export * from 'repo/examples/coffee-shop/flows/session.ts'
-->

<!-- sample file flows/order/find-order.ts
export * from 'repo/examples/coffee-shop/flows/order/find-order.ts'
-->

<!-- sample file shop/shop.ts
export * from 'repo/examples/coffee-shop/shop/shop.ts'
-->

<!-- sample setup
import { cancellationRefusal, type Shop } from './shop/shop.ts'
import { findOrder } from './flows/order/find-order.ts'
import { cancelOrderFlow } from './flows/order/cancel/definition.ts'
declare const shop: Shop
-->

```ts
import { defineHydrator, HydrationError } from '@intentflow/server'

const hydrator = defineHydrator({
  flow: cancelOrderFlow,
  hydrate({ entities, session }) {
    const order = findOrder(shop, session, entities.orderId)
    const refusal = cancellationRefusal(order)
    if (refusal) throw new HydrationError(refusal, { suggest: 'order.track' })
    return { order }
  },
})
```

A `HydrationError` is a reason that the user can be told, such as "Order 1001 is ready for pickup, so it can
no longer be cancelled." With `suggest`, a user who asked in words is offered that Flow instead. Without a
hydrator, the entities are the props.

## The State Machine

The machine starts with the props as its `input`, so its context can begin with them:

<!-- sample setup
import { assign, setup } from 'xstate'
-->

```ts
const machine = setup({
  types: {} as {
    input: { paymentMethods: { id: string }[] }
    context: { paymentMethodId: string | null }
    events: { type: 'SELECT_PAYMENT'; id: string }
  },
}).createMachine({
  context: ({ input }) => ({ paymentMethodId: input.paymentMethods[0]?.id ?? null }),
  on: {
    SELECT_PAYMENT: { actions: assign({ paymentMethodId: ({ event }) => event.id }) },
  },
})
```

It decides what is allowed, and nothing else. The server keeps it as JSON between two requests and no actor
runs, so there is no `invoke`, no `after` and no spawned actor. Work belongs in a
[handler](state-and-events.md#handlers), which answers with an event. Of the actions, `assign`
has an effect, and so do `raise` without a delay and an `enqueueActions` made of these two. A delayed `raise`
fails when the machine takes it, and any other action is ignored.

This was different in the original design, where the machine called other Flows with `invoke`. Now a state
names its child Flow in its `meta`; see [State and Events](state-and-events.md#child-flows).

Two things to know about the context:

- **The client sees all of it**, and so does an MCP host's model. Keep secrets out.
- **It must be JSON.** Use an ISO string for a date. A `Date`, `Map`, `Set`, `NaN` or class instance is
  refused with an error that names the field.

## What `defineFlow` Refuses

A definition that cannot work throws a `FlowDefinitionError` when your app loads, with the Flow and the part
at fault, for example `Flow "order.place": events.CONFRIM: no state of the machine handles this event`. It
checks that:

- `intentId` is lower case words joined by dots, and `meta.title` and `meta.description` are there
- `schema`, `entities` and every payload are Zod 4 object schemas that survive JSON: no dates, maps, sets,
  bigints or transforms. Use `z.iso.datetime()` for a date
- every event is handled by some state, with a target or an action
- no event is both a client event and an internal one, and no client event is named `done` or starts with
  `done.`
- the machine has no `invoke` and no `after`
- the `output` of a final state is not lost, which happens when the root of the machine has no `output` too

The registry then checks how the Flows fit together; see [Registry](registry.md#what-it-refuses).

## The Life of a Flow

1. **Match.** A message is matched to the intent, and its entities are read. A client, an MCP host or another
   Flow can also ask for it by name.
2. **Hydrate.** The server checks the permissions and the entities, and calls your hydrator. The result is
   checked against `schema`.
3. **Start.** The machine starts, the instance is stored, and a snapshot goes to the client.
4. **Render.** The client renders the component for the `intentId`.
5. **Interact.** Each event the user sends is checked, applied to the machine, stored and answered with a new
   snapshot. If the event has a handler, that runs next, and its result is one more snapshot.
6. **Finish.** In a final state the instance is `done`. It stays on the screen, with its output and perhaps a
   [follow-up](state-and-events.md#follow-ups), until it is dismissed or expires.

An instance also ends as `dismissed` when the user closes it, when another one takes its place, or when its
parent Flow closes. After 30 minutes without a change it expires; `instanceTtlMs` changes that.

## Kinds of Flows

The framework knows one kind. In practice they follow a few patterns:

| Pattern | States | In the coffee shop |
| --- | --- | --- |
| **Display**: shows something | one state, and events that refresh or filter | `order.track` |
| **Action**: collects input and does something | `reviewing` → `processing` → `confirmed` or `failed` | `order.place` |
| **Confirmation**: asks yes or no | `confirming` → `cancelling` → `cancelled`, or `kept` | `order.cancel` |
| **Wizard**: several steps, perhaps with branches | a state for each step, then as an action | `menu.browse`: the list, then the size and quantity of one item |

An action needs a state between the button and the result. A snapshot goes out as soon as the machine has
accepted the event, before the handler runs, and with `CONFIRM: 'confirmed'` the user would be told that the
order is placed while the payment is still running.

## Files

In the example, each Flow has a folder:

```text
flows/order/cancel/
├── definition.ts   what goes in, and what can happen; shared by server and client
├── server.ts       the intent, the hydrator and the handlers
├── component.tsx   what the user sees in each state
└── index.ts        the definition and the component, for the client
```

This is a convention, and nothing looks for these files. Keep the server part out of what the client imports,
or your prices and queries end up in the browser bundle.

[Building Flows](../guides/building-flows.md) writes one from start to finish.
