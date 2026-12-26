# State and Events

Every open Flow has a state, and it lives on your server. A client gets a **snapshot** of it, shows it, and
sends **events** to ask for a change. The server decides whether the change happens.

This page follows one click on **Place Order** in the [coffee shop
example](../../examples/coffee-shop/README.md):

```text
Client                        Server
  │  CONFIRM, seen: snapshot 4  │
  ├────────────────────────────►│  checks and applies the event
  │  snapshot 5: "processing"   │
  │◄────────────────────────────┤  the handler takes the payment
  │  snapshot 6: "confirmed"    │
  │◄────────────────────────────┤  the handler has raised SUCCESS
```

The checks are: is this the user's own Flow, may they use it, does the Flow declare `CONFIRM`, is the Flow still as
they saw it, and does the state `reviewing` take it. Each new state is stored before its snapshot is sent.

## The Snapshot

A snapshot is all that a client needs to render the Flow, and it is always complete. This one is of
`order.track`, with the order shortened to its number:

```json
{
  "v": 1,
  "instanceId": "b3e1e21c-de31-468c-87a1-ce9face0d54e",
  "intentId": "order.track",
  "title": "Track Order",
  "revision": 1,
  "status": "active",
  "state": "following",
  "context": { "status": "preparing" },
  "tags": [],
  "events": ["REFRESH", "CANCEL_ORDER"],
  "props": { "order": { "id": "1001" } },
  "displayMode": "inline",
  "dismissable": false,
  "updatedAt": "2026-12-25T09:12:26.157Z"
}
```

`events` lists what the user may send right now. The component asks `can('CONFIRM')` and disables the button
otherwise, so the rule is in the machine only. `revision` grows with every change, and a client ignores a
snapshot that is older than the one it has.

Props and context are different things:

| | Props | Context |
| --- | --- | --- |
| Holds | Data from your backend | What the user did, and what came of it |
| Made by | The hydrator, and handlers that return new `props` | The state machine, with `assign` |
| In the example | Payment methods and the pickup place | The lines, the chosen payment method, the order number |

The user sees both, so neither may hold a secret.

The original design had several kinds of messages for this: one to render, one for a transition, one for a
patch of the props. Now there is only the snapshot. A client that missed one is right again with the next.

## Client Events and Internal Events

A Flow declares its events in two lists:

```ts
import * as z from 'zod'

// What a user can do. A client may send these
const events = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  CONFIRM: null,
  RETRY: null,
}

// What the server finds out. Only a handler or a child Flow raises these
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}
```

The difference is what makes a payment safe. `SUCCESS` moves the machine to `confirmed`, so a client that
could send it could skip the payment. When one tries, the server answers `INVALID_EVENT` and nothing changes.

An event that is declared but not accepted in this state, such as `RETRY` before anything failed, is answered
with `INVALID_TRANSITION` and the current snapshot. A payload that doesn't fit its schema gets
`INVALID_PAYLOAD`. A valid payload can still be wrong, as the id of a payment method that belongs to someone
else would be; that is for a guard or a handler to refuse.

## Handlers

The machine only says what is allowed. The work is done by a **handler**, which runs after the machine has
taken the event and the client has the new state:

<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

<!-- sample file shop.ts
export { ShopError } from 'repo/examples/coffee-shop/shop/shop.ts'
export type { Shop } from 'repo/examples/coffee-shop/shop/shop.ts'
-->

<!-- sample setup
import type { Shop } from './shop.ts'
declare const shop: Shop
-->

```ts
import { defineEventHandlers } from '@intentflow/server'
import { placeOrderFlow } from './definition.ts'
import { ShopError } from './shop.ts'

const handlers = defineEventHandlers({
  flow: placeOrderFlow,
  handlers: {
    async CONFIRM({ context, session, idempotencyKey }) {
      try {
        const { id, customerFirstName, total, readyAt } = await shop.placeOrder({
          customerId: session.userId ?? '',
          lines: context.lines,
          paymentMethodId: context.paymentMethodId ?? '',
          idempotencyKey,
        })
        return { event: { type: 'SUCCESS', orderId: id, customerFirstName, total, readyAt } }
      } catch (error) {
        if (!(error instanceof ShopError)) throw error
        return { event: { type: 'FAILURE', message: error.message } }
      }
    },
    RETRY: 'CONFIRM', // the same work
  },
})
```

A handler gets the `event`, the `props`, the `context` and `state` after the event, the `session`, the
`instance`, an `idempotencyKey` and a `signal`. It answers with one of these, or both, or nothing:

- `event`: an internal event for the machine
- `props`: new values for some props. The rest stay as they are, and the result is checked against the schema

Events without a handler only move the machine. `CHANGE_QUANTITY` needs no more than that.

An event with a handler can have [consequences](../guides/agents.md#what-counts) outside the Flow, so a model may not
simply send it: an
[agent](../guides/agents.md#who-may-press-what) needs the user to have seen the Flow, and an [MCP
host](../guides/mcp-integration.md#who-confirms) asks them. If all handlers of a Flow only read, such as one that looks
up a status, say so with `defineEventHandlers({ flow, readOnly: true, handlers })`, and they are left out of that.

### When Something Goes Wrong

There are two kinds of failure, and they are handled differently:

- **The answer is no.** The card was declined, or the last croissant is gone. This is a part of your business,
  so give it an event and a state: `FAILURE` leads to `failed`, where the user can choose another card.
- **Something broke.** The handler throws. The instance goes back to the state before the event, and the
  client gets that snapshot with an error. Throw a `FlowError` to choose its code and message. The message of
  any other exception is not sent to the client, only to `onError` on the server.

A handler has 60 seconds (`handlerTimeoutMs`), after which it fails with `TIMEOUT`. Pass the `signal` to
`fetch`, so that the request ends too. The [error reference](../protocol/errors.md) lists the codes.

## Doing Something Only Once

Each event that a client sends has an `eventId`. When the same one arrives again, because the connection broke
off and the request was repeated, the server answers with the current snapshot and applies nothing. The events
of one Flow are applied one after another, so two quick presses can't both be taken in `reviewing`: the second
finds the Flow in `processing`, which has no `CONFIRM`.

That covers one server process that keeps running. A process can stop halfway through a payment, so give the
`idempotencyKey` to your payment provider as well. The server makes it from the instance, the event and the
`eventId`. Don't use the `eventId` by itself, since the client chooses it.

One case is left to you. **When a user tries again after a failure, that is a new event with a new key.** If
the first try timed out, the payment may have gone through all the same. Where doing it twice would hurt, look
for an earlier result before you start.

## A Click Counts for What the User Saw

A Flow can change while someone looks at it: an agent makes the latte large, a handler finishes, another tab adds a
croissant. A press on **Place Order** at that moment was meant for the order before.

So the client sends the `revision` on the screen with each click, as `expectedRevision`. If something else has changed
the Flow since, the server applies nothing. It answers with the current snapshot and a `STATE_CONFLICT`: "This changed in the
meantime. Please check it and try again." The user sees the order as it is now, and a second press counts for that.

What the user did just before is no conflict. Someone who presses **+** twice and then **Place Order**, faster than the
server answers, has seen none of the new snapshots, so the client names those earlier events in `pendingEventIds`.

`@intentflow/react` and the view in an MCP host do both by themselves. A client of your own has to, because without
`expectedRevision` an event is applied to whatever the Flow has become; see the
[`event` message](../protocol/messages.md#event).

## Prediction

By default a click shows its result when the server has answered, and `pending` is true until then. To show it
at once, give the client your definitions:

<!-- sample file flows.ts
import { cancelOrderFlow } from 'repo/examples/coffee-shop/flows/order/cancel/definition.ts'
import { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
export const definitions = [placeOrderFlow, cancelOrderFlow]
-->

```ts
import { createAgUiClient } from '@intentflow/react'
import { definitions } from './flows.ts'

const client = createAgUiClient({ url: '/agent', flows: definitions })
```

The client then runs the same machine on the last snapshot. The server's answer always replaces the guess, and
an error undoes it. Only the event is predicted, never the handler: a press on **Place Order** shows
`processing` at once, and `confirmed` when the server says so.

For this, a definition has to be pure. Guards, `assign` and the context may use the context and the event, but
no clock, no random number and no request.

## Child Flows

A state can hand over to another Flow and wait for it. In `order.place`, **Add Item** opens the menu:

<!-- sample setup
import type { EventUnion, FlowStateMeta } from '@intentflow/core'
import { setup } from 'xstate'
import * as z from 'zod'
const events = { ADD_ITEM: null }
const internalEvents = {
  'done.selected': z.object({
    output: z.object({ itemId: z.string(), size: z.string(), quantity: z.number() }),
  }),
  'done.dismissed': null,
}
-->

```ts
const machine = setup({
  types: {} as {
    events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    meta: FlowStateMeta
  },
}).createMachine({
  initial: 'reviewing',
  states: {
    reviewing: { on: { ADD_ITEM: 'choosingItem' } },
    choosingItem: {
      meta: { child: { intentId: 'menu.browse', displayMode: 'sheet' } },
      on: { 'done.selected': 'reviewing', 'done.dismissed': 'reviewing' },
    },
  },
})
```

When the machine enters `choosingItem`, the server opens `menu.browse` as a child. The child's hydrator gets
the parent's snapshot, so the menu knows that it is choosing for an order.

The child runs on its own until it ends. In the menu the user picks an item, sets its size and quantity, or goes
back to the list, and the order hears of none of it.

When the child reaches a final state, it closes, and the parent gets `done.` with the name of that state:
`menu.browse` ends in `selected`, so the event is `done.selected`, with the child's output in `output`: the item,
its size and how many. If the user closes the child, the parent gets `done.dismissed`. Handle both, or the parent can't go on.

`done.` events can have handlers. In the example, the one for `done.selected` looks up the price of the item
and answers with `ITEM_ADDED`. A handler for `done.*` takes every end that has none of its own.

To pass something to the child, give it entities, as `order.track` does when it opens `order.cancel`:

<!-- sample setup
import type { ChildMeta } from '@intentflow/core'
-->

```ts
const child: ChildMeta<{ status: string }, { order: { id: string } }> = {
  intentId: 'order.cancel',
  entities: ({ props }) => ({ orderId: props.order.id }),
}
```

Closing a parent closes its children. A parent isn't told about the steps of its child, only about its end.

## Follow-Ups

A final state can suggest what comes next. `order.place` ends with an offer to track the order:

<!-- sample setup
import type { FollowUpMeta } from '@intentflow/core'
-->

```ts
const followUp: FollowUpMeta<{ receipt: { orderId: string } | null }> = {
  intentId: 'order.track',
  label: 'Track Order',
  entities: ({ context }) => ({ orderId: context.receipt?.orderId }),
}
```

It goes in the state's `meta`, as `meta: { followUp }`, and the component shows it as a button that calls
`invokeFollowUp()` from `useFlow()`. A follow-up never opens by itself, and the new Flow is no child: the two
know nothing of each other.

Use a child when the first Flow needs the answer, and a follow-up when the first Flow is finished.

## More Than One Flow at a Time

- **Inline** Flows add up. There can be any number in a conversation.
- There is one **modal**, one **sheet** and one **fullscreen** Flow in a conversation. A new one takes the
  place of the old, which ends as `replaced`.
- A Flow that shows something, such as the status of order 1001, should be there once. An `instanceKey` in its
  hydrator says what it shows, and a new instance with the same key replaces the old one:

<!-- sample file track.ts
export { trackOrderFlow } from 'repo/examples/coffee-shop/flows/order/track/definition.ts'
-->

<!-- sample setup
import type { FlowEntities, FlowProps, Session } from '@intentflow/core'
import { trackOrderFlow } from './track.ts'
type Track = typeof trackOrderFlow
declare function findOrder(session: Session, orderId?: FlowEntities<Track>['orderId']): FlowProps<Track>['order']
-->

```ts
import { defineHydrator } from '@intentflow/server'

const hydrator = defineHydrator({
  flow: trackOrderFlow,
  hydrate: ({ entities, session }) => ({ order: findOrder(session, entities.orderId) }),
  instanceKey: ({ order }) => order.id,
})
```

## Whose Flow It Is

An instance belongs to its conversation (the thread) and, for someone who is signed in, to that user. Anyone
else who asks for it gets `INSTANCE_NOT_FOUND`, as if it had never existed. The user's
[permissions](registry.md#permissions) are checked again on every event.

Without a `userId`, the thread id is all that protects a Flow, so it has to be hard to guess. The client makes
a random one.

## Reloads and Lost Connections

The state is on the server, so a page that reloads only has to ask. `IntentFlowProvider` does that when it
mounts, for the thread of its client. Keep the thread id, and the open Flows come back:

```ts
import { createAgUiClient } from '@intentflow/react'

const stored = sessionStorage.getItem('thread')
const client = createAgUiClient({ url: '/agent', ...(stored && { threadId: stored }) })
sessionStorage.setItem('thread', client.threadId)
```

The Flows come back, but not the messages around them: those are kept by the client only.

If a connection breaks off after a click, the client can't know whether the event arrived. It asks the server
for the Flow's true state by itself. A handler that was running goes on, and its result is in the next
snapshot.

**With the default store, open Flows are lost when the server process stops.** The store keeps them in memory,
for one process. For more than that, implement `InstanceStore` on your database;
[Deployment](../guides/deployment.md) shows what it has to do. Running more than one server process hasn't
been tested.

## Every Click Is a Request

AG-UI streams from the server to the client, and has no way for a client to send something into a stream that
is running. So each action (a message, a click, a dismissal, a reload) is a request of its own, a *run*, that
ends when the server has answered. In between, nothing is open, and the server can't send anything by itself.
A Flow that follows something outside has to ask for news: `order.track` has an event `REFRESH` and a button
for it, and a component could also send it on a timer.

A WebSocket transport was part of the original design and is [not in this version](../reference/deferred.md).
The [protocol pages](../protocol/overview.md) have the messages in full.
