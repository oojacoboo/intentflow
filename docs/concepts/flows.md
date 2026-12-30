# Flows

A **Flow** is what a person goes through to get one [intent](intents.md) done, one thing someone can ask your
application for, such as placing an order, tracking it or cancelling it. It is the steps on the way, each with its
screen, and not a single screen: cancelling an order is a question, then the request to your API, then either the news
that it is cancelled or the reason why it was too late. Each intent has one Flow. Unlike a page, a Flow has no URL. It
opens when someone asks for it.

A Flow brings three things together:

- **What goes in**: a schema for what can be read from the request (the *entities*), and one for what the
  component shows (the *props*).
- **What can happen**: a state machine, with a state for each step and the events that a user may send in it.
- **What it looks like**: a React component, which draws the screen of each step.

The first two are the definition. A **registration** adds how people ask for the intent, where the data comes from and
what the events do. That is as much as it takes to run a Flow, with or without a component.

## Steps

A step is a state of the machine in which the user has something to do. An event that the state takes moves the Flow
to the next one, and in a final state it has reached its end. Some Flows have one step, such as a tracker that shows an
order. Most have several, and the end is reached only through them.

- **A step can call your API.** An event may have a [handler](state-and-events.md#handlers), and its answer moves the
  Flow on: to the next step, back to the one before with a message, or to an end.
- **A step can refuse to be left.** The schema of an event checks what was entered, and a guard on its transition says
  whether the Flow may go on: `CONFIRM` of `order.place` is not taken while the order has no item or no way to pay.
  This decides what the Flow offers, to a click, a matcher and a model alike. What is allowed is still the answer of
  your API.
- **A step can be a Flow of its own.** A state can hand over to a [child Flow](state-and-events.md#child-flows), wait
  for it and go on with its result, as the order does with the menu.
- **One component draws every step.** It asks which state the Flow is in and shows the screen for it; see
  [Rendering](rendering.md).
- **The Flow keeps its place.** When a handler fails, the Flow is back at the step before, with what was entered there.
  With a [`storage`](state-and-events.md#after-a-reload), it is at the same step after a reload.

The framework knows states, and a step is what you make of one. A state has no title of its own, nothing counts the
steps as in "2 of 4", and a way back is an event that you write, such as `BACK_TO_MENU` in the menu.

## Where a Flow Lives

An open Flow lives in the client that shows it: a web page, an app, or the card in a chat with an MCP server. The client
runs the state machine and holds the data. No server keeps a Flow, so choosing a size asks nobody.

The registration is a part of the client too, and **what is in a page's bundle can be read by anyone**: the
definitions, the example requests, and any price written into them. No secret and no database belongs in a hydrator or
a handler. They call your API, which decides what is allowed. [Your API](../guides/your-api.md) says what it has to
check.

So a definition file imports what may be in a bundle: `@intentflow/core`, `xstate`, `zod`, and other definitions and
schemas. It does not import the registration of its Flow, because the view for an MCP host bundles the definitions
without it.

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

const events = { CONFIRM: z.object({}).meta({ title: 'Cancel this order' }), KEEP: null }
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
  schema: z.object({ order: orderSchema }),
  events,
  internalEvents,
  permissions: { auth: 'authenticated' },
  about: { record: 'order', id: ({ props: { order } }) => order.id },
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
| `meta.collapseOn` | What makes it collapse to a line in a conversation: `same-flow` (the default), `any-flow` or `never`. See [below](#when-a-flow-collapses) |
| `entities` | What a caller may supply: a model, an MCP host, the client or another Flow. None by default |
| `schema` | The props. Your hydrator makes them |
| `events` | The events a user may send, each with a schema for its payload, or `null` for none. A title on the schema, as on `CONFIRM` here, is what an MCP host [asks its user](../guides/mcp-integration.md#who-confirms) before a model may send the event: "Cancel this order?" No model reads it. An event without a payload has an empty object for it, and is still sent by its name alone |
| `internalEvents` | Events that only the Flow's own handlers raise, with their payloads |
| `machine` | An XState 5 machine, made with `setup(...).createMachine(...)` or `createMachine(...)` |
| `permissions` | Who may use it: `auth`, `roles`, `scopes`, `features`. See [Registry](registry.md#permissions) |
| `about` | The record of your API that the Flow is about, such as order 1001. See [Flows About the Same Record](state-and-events.md#flows-about-the-same-record) |
| `version` | Goes along in each snapshot. A Flow that was kept with another version is left out [after a reload](state-and-events.md#after-a-reload), so change it with the shape of the props |

`EventUnion` turns the maps of schemas into the types of the machine's events, so that they are written down
once. From the definition you also get `FlowProps`, `FlowEntities`, `FlowEvent`, `FlowContext` and
`FlowStateValue`, for example `FlowProps<CancelOrderFlow>`.

## When a Flow Collapses

Inline Flows stay in the conversation, so an older one can take up room long after the user has moved on.
`meta.collapseOn` says when it is out of the way:

| Value | It collapses when | For |
| --- | --- | --- |
| `same-flow` | a newer Flow of the same intent opens, or one about the same record. This holds for a Flow that says nothing | Most Flows: a second order collapses the first, and so does the tracker of the first |
| `any-flow` | any newer Flow opens | What is only of use in the moment, such as a list to pick from |
| `never` | it does not | What the user keeps looking at, such as a tracker |

```ts
import { defineFlow } from '@intentflow/core'
import { createMachine } from 'xstate'
import * as z from 'zod'

const trackOrderFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is', collapseOn: 'never' },
  schema: z.object({ status: z.string() }),
  machine: createMachine({ initial: 'viewing', states: { viewing: {} } }),
})
```

It is one setting for the whole Flow, and no state changes it. Only inline Flows collapse, and only where the
application [draws a line for them](rendering.md#collapsing-older-flows). Nothing ends.

A newer Flow of the same intent counts whatever is in it. One of another intent counts when both name the same record in
`about`: the tracker of order 1001 collapses the receipt of order 1001, and leaves that of order 1002 open. To remove the old
card of the same *thing* instead, give the hydrator an `instanceKey`; see
[More Than One Flow at a Time](state-and-events.md#more-than-one-flow-at-a-time).

## Entities Are Not Props

The user says "cancel my order". They have not said which one, what is in it, or what they get back. So the
entities of this Flow are one optional `orderId`, and its props are a complete order.

Your **hydrator** makes the second from the first, with an answer of your API. In the coffee shop, the part of
`flows/order/cancel/registration.ts` that does it is:

<!-- sample file shop/client.ts
export * from 'repo/examples/coffee-shop/shop/client.ts'
-->

<!-- sample setup
import { cancellationRefusal } from './shop/order.ts'
import type { ShopApi } from './shop/client.ts'
import { cancelOrderFlow } from './flows/order/cancel/definition.ts'
declare const api: ShopApi
-->

```ts
import { defineHydrator, HydrationError } from '@intentflow/core/runtime'

const hydrator = defineHydrator({
  flow: cancelOrderFlow,
  async hydrate({ entities: { orderId }, signal }) {
    const order = await api.findOrder(orderId, { signal })
    if (!order) throw new HydrationError('You have no such order.')
    const refusal = cancellationRefusal(order)
    if (refusal) throw new HydrationError(refusal, { suggest: 'order.track' })
    return { order }
  },
})
```

A `HydrationError` is a reason that the user can be told, such as "Order 1001 is ready for pickup, so it can
no longer be cancelled." With `suggest`, someone who asked in words is offered that Flow instead, and after a press the error names it in
`recovery`. Anything else that a hydrator throws
is shown as "Cancel Order could not be opened. Please try again.", and `onError` of the client gets the cause. Without a
hydrator, the entities are the props.

An entity can hold the user's own words, for the hydrator to find what they mean. Nobody knows an id of your API in their first
message, so `order.place` takes how to pay as `paymentMethod`, such as "gift card" or "my Visa". Its hydrator looks among the
customer's saved payment methods, and sets the prop `paymentMethodId` to the one it finds. When none is like it, or two are, the
order starts with the first one and a notice that says so.

**Put nothing into the props that differs each time without a reason**, such as the time of now. Over MCP, a Flow is made
again from its input for each call, and the user agrees to what they were shown. If the props are different the next
moment, they are asked again and again.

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

It decides what is possible at each step, and nothing else. The client keeps it as JSON between two events and no actor
runs, so there is no `invoke`, no `after` and no spawned actor. Work belongs in a
[handler](state-and-events.md#handlers), which answers with an event. Of the actions, `assign`
has an effect, and so do `raise` without a delay and an `enqueueActions` made of these two. A delayed `raise`
fails when the machine takes it, and any other action is ignored.

This was different in the original design, where the machine called other Flows with `invoke`. Now a state
names its child Flow in its `meta`; see [State and Events](state-and-events.md#child-flows).

Two things to know about the context:

- **The user can read all of it**, and so can a model that is asked, unless `includeFlowData` is `false`. Keep secrets out.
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
- `meta.displayMode` and `meta.collapseOn` hold one of their values
- `about.record` is a prop of the `schema`, and `about.id` and `about.event` are functions
- the machine has no `invoke` and no `after`
- the `output` of a final state is not lost, which happens when the root of the machine has no `output` too

The registry then checks how the Flows fit together; see [Registry](registry.md#what-it-refuses).

## The Life of a Flow

1. **Match.** A message is matched to the intent, and its entities are read. A client, an MCP host or another
   Flow can also ask for it by name.
2. **Hydrate.** The client checks the permissions and the entities, and calls your hydrator. The result is
   checked against `schema`.
3. **Start.** The machine starts, and the Flow stands at the end of the conversation.
4. **Render.** Your page renders the component for the `intentId`.
5. **Interact.** Each event the user sends is checked and applied to the machine at once. If the event has a handler,
   that runs next, and what it answers is one more change.
6. **Finish.** In a final state the instance is `done`. It stays on the screen, with its output and perhaps a
   [follow-up](state-and-events.md#follow-ups), until it is dismissed.

An instance also ends as `dismissed` when the user closes it, when another one takes its place, or when its
parent Flow closes. Nothing expires. When the page closes, its Flows are gone, unless the client has a
[`storage`](state-and-events.md#after-a-reload).

## Kinds of Flows

The framework knows one kind. In practice they follow a few patterns:

| Pattern | States | In the coffee shop |
| --- | --- | --- |
| **Display**: shows something | one state that stays open, with events that refresh or filter, and perhaps a final one for when there is nothing left to follow | `order.track`: `following`, then `finished`. In between, `cancelling` hands over to `order.cancel` |
| **Action**: collects input and does something | `reviewing` → `processing` → `confirmed` or `failed` | `order.place`, where `choosingItem` also hands over to the menu |
| **Confirmation**: asks yes or no | `confirming` → `cancelling` → `cancelled` or `refused`, or `kept` | `order.cancel` |
| **Wizard**: several steps of input, perhaps with branches | a state for each step, with a way back, then as an action | `menu.browse`: the list, then the size, extras and quantity of one item |

The coffee shop has no long Flow. Its longest way is the order, which hands over to the menu and back, and then goes
through the payment to the receipt.

An action needs a state between the button and the result. The screen changes as soon as the machine has
accepted the event, before the handler has its answer, and with `CONFIRM: 'confirmed'` the user would be told that the
order is placed while the payment is still running.

## Files

In the example, each Flow has a folder:

```text
flows/order/cancel/
├── definition.ts     what goes in, and what can happen
├── registration.ts   the intent, the hydrator and the handlers, over your API
├── component.tsx     what the user sees in each state
└── index.ts          the definition and the component
```

This is a convention, and nothing looks for these files. `index.ts` leaves out the registration, because the view for an
MCP host needs only the definition and the component: there, the MCP server has the registration.

[Building Flows](../guides/building-flows.md) writes one from start to finish.
