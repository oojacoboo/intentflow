# State and Events

Every open Flow has a state, and it lives in the client: in the page, in the app, or in the card inside a chat. A press
sends an **event** to the Flow's state machine, which says whether that is possible now and what comes next.

Most presses need nobody else. This is what happens in the [coffee shop example](../../examples/coffee-shop/README.md):

```text
Page                                    Your API
  │  CHANGE_QUANTITY                       │
  │  the order shows 2 lattes, at once     │
  │                                        │
  │  CONFIRM                               │
  │  the state is "processing", at once    │
  │  the handler asks for the order        │
  ├───────────────────────────────────────►│  checks everything, takes the payment
  │◄───────────────────────────────────────┤  order 1001
  │  the handler raises SUCCESS            │
  │  the state is "confirmed"              │
```

## Which Presses Make a Request

| What happens | A request |
| --- | --- |
| An event without a handler: another size, another payment method, a filter | None. It has been applied when `send` returns |
| An event with a handler: placing the order, refreshing its status | What the handler sends to your API. After one that may change something, also the record that the Flow is [about](#flows-about-the-same-record) |
| A Flow opens, with a hydrator that asks your API | What the hydrator asks for |
| A Flow closes | None, unless its parent has a handler for that |
| Someone writes a message | None with keywords. With an agent, one to the endpoint, and a new one each time the model has called a tool of the page |

So a Flow is quick and works while the connection is down, up to the point where it needs your API. It also means that
nothing you do in a Flow is known anywhere else. The API hears of an order when it is placed, and not before.

## The Snapshot

The client describes an open Flow with a **snapshot**: plain data, always complete, and a new one after each change. The
hooks read it for you. This one is of `order.track`, with the order shortened to its number:

```json
{
  "v": 1,
  "instanceId": "51ff7ce54db1f69229f58a03a8bf885f",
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
  "collapseOn": "never",
  "about": { "record": "order", "id": "1001" },
  "updatedAt": "2026-12-25T09:12:26.157Z"
}
```

`events` lists what the user may send right now. The component asks `can('CONFIRM')` and disables the button
otherwise, so the rule is in the machine only. `revision` grows with every change. The [protocol
pages](../protocol/overview.md#flowsnapshot) list all fields.

Props and context are different things:

| | Props | Context |
| --- | --- | --- |
| Holds | Data from your API | What the user did, and what came of it |
| Made by | The hydrator, and handlers that return new `props` | The state machine, with `assign` |
| In the example | Payment methods and the pickup place | The lines, the chosen payment method, the order number |

The user can read both, so neither may hold a secret.

`about` names the record of your API that the Flow [is about](#flows-about-the-same-record), once it has one.

## Client Events and Internal Events

A Flow declares its events in two lists:

```ts
import * as z from 'zod'

// What a user can do
const events = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  CONFIRM: null,
  RETRY: null,
}

// What the Flow finds out. Only its handlers or a child Flow raise these
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}
```

`SUCCESS` moves the machine to `confirmed`. Neither a component nor a model can send it, so a mistake of theirs shows no
receipt for an order that nobody placed.

This keeps a Flow right. **It does not keep it safe.** The machine runs on the user's device, and someone who changes the
page can put it into any state they like, on their own screen. What counts is that your API has not taken an order.
[Your API](../guides/your-api.md) says what it has to check.

An event that the present state does not take, such as `RETRY` before anything failed, does nothing: `dispatch` resolves
with `false`. A payload that doesn't fit its schema is refused. A valid payload can still be wrong, as the id of a payment
method that belongs to someone else would be. That is for a guard, and in the end for your API.

## Handlers

The machine only says what is possible. The work is done by a **handler**, which runs after the machine has
taken the event and the screen shows the new state:

<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

<!-- sample file shop/client.ts
export * from 'repo/examples/coffee-shop/shop/client.ts'
-->

<!-- sample file shop/order.ts
export * from 'repo/examples/coffee-shop/shop/order.ts'
-->

<!-- sample file shop/shop-error.ts
export * from 'repo/examples/coffee-shop/shop/shop-error.ts'
-->

<!-- sample setup
import type { ShopApi } from './shop/client.ts'
declare const api: ShopApi
-->

```ts
import { defineEventHandlers } from '@intentflow/core/runtime'
import { placeOrderFlow } from './definition.ts'
import { requestedItem, totalOf } from './shop/order.ts'
import { ShopError } from './shop/shop-error.ts'

const handlers = defineEventHandlers({
  flow: placeOrderFlow,
  handlers: {
    async CONFIRM({ context, idempotencyKey, signal }) {
      try {
        const { id: orderId, ...order } = await api.placeOrder(
          {
            lines: context.lines.map(requestedItem),
            paymentMethodId: context.paymentMethodId ?? '',
            total: totalOf(context.lines),
          },
          { idempotencyKey, signal },
        )
        const { customerFirstName, lines, total, paidWith, readyAt } = order
        return {
          event: { type: 'SUCCESS', orderId, customerFirstName, lines, total, paidWith, readyAt },
        }
      } catch (error) {
        if (!(error instanceof ShopError)) throw error
        const { message, paymentMethodId } = error
        return { event: { type: 'FAILURE', message, paymentMethodId } }
      }
    },
    RETRY: 'CONFIRM', // the same work
  },
})
```

A handler gets the `event`, the `props`, the `context` and `state` after the event, the `instance`, an `idempotencyKey`
and a `signal`. It answers with one of these, or both, or nothing:

- `event`: an internal event for the machine
- `props`: new values for some props. The rest stay as they are, and the result is checked against the schema

Handlers are in the page's bundle like the rest of the Flow, so they hold no secret and open no database. They call your
API, with the credentials that your page has already.

An event with a handler can have [consequences](../guides/agents.md#what-counts) outside the Flow, so a model may not
simply send it: an
[agent](../guides/agents.md#who-may-press-what) needs the user to have seen the Flow, and an [MCP
host](../guides/mcp-integration.md#who-confirms) asks them. If all handlers of a Flow only read, such as one that looks
up a status, say so with `defineEventHandlers({ flow, readOnly: true, handlers })`, and they are left out of that.

### When Something Goes Wrong

There are two kinds of failure, and they are handled differently:

- **The answer is no.** The card was declined, or the last croissant is gone. This is a part of your business,
  so give it an event and a state: `FAILURE` leads to `failed`, where the user can choose another card.
- **Something broke.** The handler throws, because your API is down or gave no answer. The Flow goes back to the state
  before the event. What the user changed in the meantime without a handler, such as another size, stays. The component
  gets the error from `useFlowError()`.

The user reads the message of a `FlowError` that you throw. Any other exception is shown as "Something went wrong. Please
try again.", and `onError` of the client gets the cause.

A handler has 60 seconds (`handlerTimeoutMs`), after which it fails with `TIMEOUT`. Pass the `signal` to
`fetch`, so that the request ends too. The [error reference](../protocol/errors.md) lists the codes.

## Doing Something Only Once

When the connection breaks off after a press on **Place Order**, nobody on the page can know whether the order was placed.
The user will press again. So each run of a handler gets an `idempotencyKey`, and your handler sends it along. An API that
knows the key gives its first answer again and places nothing.

The key names **the event and its try**: the instance, the type of the event, and how many answers there have been to it.

| What happened | The next press |
| --- | --- |
| The connection broke, the time ran out, or the page was reloaded meanwhile | Has the same key. It is the same try |
| Your API said yes or no, and the handler returned an event for it | Has a new key. A declined card can be tried again |

**The key says nothing about what was sent.** Someone whose first answer was lost can change the quantity and press again,
and the same key comes with another order. An API must not carry that out as a new one. It gives the first answer again,
or refuses in words. In the coffee shop the receipt then shows the order as it was taken, with a line that says so: "Your
first try had already gone through, so this is the order as it was then."

Handlers of one Flow run one after another, so two quick presses can't both be taken in `reviewing`: the second
finds the Flow in `processing`, which has no `CONFIRM`.

## Where a Change Shows

A **press** changes a Flow where it stands, under the finger.

**Words** move it. When someone writes "make it two" and a matcher or an agent changes the open order, the order leaves
its place and stands at the end of the conversation, as the latest answer. It is the same Flow with the same `instanceId`,
and nothing the user did in it is lost. That holds for inline Flows; a modal has no place in the conversation.

Someone can also press while a model is still thinking about their words. What the words were about is the Flow as it was
when they were written, so an event that has consequences counts only when the Flow is still as it was then. If it has
changed, nothing is sent, and the model reads why. Any other event is applied to the Flow as it is now.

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

When the machine enters `choosingItem`, the client opens `menu.browse` as a child. The child's hydrator gets
the parent's snapshot, so the menu knows that it is choosing for an order.

The child runs on its own until it ends. In the menu the user picks an item, sets its size and quantity, or goes
back to the list, and the order hears of none of it.

When the child reaches a final state, the parent gets `done.` with the name of that state:
`menu.browse` ends in `selected`, so the event is `done.selected`, with the child's output in `output`: the item,
its size and how many. If the user closes the child, the parent gets `done.dismissed`. Handle both, or the parent can't go on.

A child that has reached its end closes in the same change in which the parent goes on. When the parent has a handler for
that end, this is once the handler has answered or failed. Until then the child is still among the Flows, as `done`, so
that nobody sees a parent that does not know yet what came of it. It takes no events, `FlowHost` lets nobody close it, and
its component decides what it shows for that moment: `awaitsParent(flow, client.getState())` of `@intentflow/core/runtime`
says whether a Flow waits like this. The coffee shop's question goes on saying "Cancelling". A child that the user closes
is gone at once.

What comes with `done.` is parsed by its schema in `internalEvents`. One that does not fit the output of the child makes a
handler for that event fail with `INVALID_PAYLOAD`, and `onError` gets the reason.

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
  hydrator says what it shows. A new instance with the same key removes the old card, and is the latest answer:

<!-- sample file track.ts
export { trackOrderFlow } from 'repo/examples/coffee-shop/flows/order/track/definition.ts'
-->

<!-- sample setup
import type { FlowProps } from '@intentflow/core'
import { trackOrderFlow } from './track.ts'
type Track = typeof trackOrderFlow
declare function requireOrder(orderId?: string, signal?: AbortSignal): Promise<FlowProps<Track>['order']>
-->

```ts
import { defineHydrator } from '@intentflow/core/runtime'

const hydrator = defineHydrator({
  flow: trackOrderFlow,
  hydrate: async ({ entities, signal }) => ({ order: await requireOrder(entities.orderId, signal) }),
  instanceKey: ({ order }) => order.id,
})
```

- One Flow can take the place of another by name: `invoke('order.place', entities, { replaces: instanceId })`. The old one
  closes once the new one has opened. A model does that when the user wants something else and no event of the open Flow
  can make the change. A finished Flow, such as a receipt, is not taken away.
- An older inline Flow can also **collapse** to a line, by the [`collapseOn`](flows.md#when-a-flow-collapses) of its
  definition. By default it does so when a newer Flow of the same intent opens, or one about the same record.

A key, `collapseOn` and a record do different things:

| | Says | What it does to an older Flow |
| --- | --- | --- |
| `instanceKey` of the hydrator | What this Flow shows, among those of its own intent | Removes the one with the same key |
| `collapseOn` of the definition | When it is out of the way | Collapses it, and removes nothing |
| `about` of the definition | Which record of your API it shows, whatever its intent | Keeps it up to date, and collapses it when it is `same-flow` |

A Flow whose key tells things apart mostly wants `collapseOn: 'never'`. Without it, the tracker of order 1002 would
collapse the tracker of order 1001, which the key has just kept beside it.

### Flows About the Same Record

In the coffee shop, three Flows show an order: its receipt, its tracker, and the question whether to cancel it. When the
order is cancelled in one of them, the others must not go on saying that it was placed. So each of them names the order in
`about`, and the client keeps the prop of that name as your API has it:

<!-- sample setup
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { orderSchema } from './shop/order.ts'
const { status } = orderSchema.shape
const internalEvents = { STATUS_CHANGED: z.object({ status }) }
const machine = setup({
  types: {} as {
    input: { order: z.infer<typeof orderSchema> }
    context: { status: z.infer<typeof status> }
    events: EventUnion<typeof internalEvents>
  },
}).createMachine({
  context: ({ input }) => ({ status: input.order.status }),
  on: { STATUS_CHANGED: { actions: assign({ status: ({ event }) => event.status }) } },
})
-->

```ts
const trackOrderFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is', collapseOn: 'never' },
  schema: z.object({ order: orderSchema }),
  internalEvents,
  machine,
  about: {
    record: 'order',
    id: ({ props: { order } }) => order.id,
    event: ({ props: { order } }) => ({ type: 'STATUS_CHANGED', status: order.status }),
  },
})
```

- **`record`** is the name of a prop, the same in every Flow about the record, and of the
  [reader](registry.md#the-flows) that asks your API for it.
- **`id`** says which one, from the props or the context. While it answers `undefined`, the Flow is about nothing: an order
  has no number before it is placed.
- **`event`** is only for a machine that holds a part of the record itself. An open Flow hears it when the record was read. Answer
  `undefined` when the machine has nothing to hear.

After a handler that may change something, the client asks for the record **once** and gives it to every Flow about it,
finished ones too. A finished Flow takes no event any more, but its props still change: the receipt of a cancelled
order can say so. What the Flow did, in its context, stays as it was.

**Take from the record what is true now, and from the context what the user did.** The receipt of the coffee shop has its
lines and its total from the context. Only whether the order was cancelled comes from the record. How far the order is
stays with the tracker, or two cards would tell the same news.

An error on an open Flow goes when the record moves its machine to another state: "The connection was lost" is over once the
order is known to be cancelled.

When the record cannot be read, the Flows stay as they are, and `onError` hears of it with the operation `read`. The
[README of the package](../../packages/core/README.md#records-of-your-api) has all the rules.

## After a Reload

Without a `storage`, a conversation and its Flows live as long as the page. With one, they are there again after a
reload:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/core/runtime'
declare const registry: FlowRegistry
declare const user: { id: string }
-->

```ts
import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'

const client = createFlowClient({
  registry,
  matcher: keywordMatcher(),
  storage: sessionStorage,
  storageKey: `intentflow-${user.id}`,
})
```

- **`sessionStorage` is the one to take in a browser.** It belongs to one tab and is gone with it. `localStorage` keeps
  everything on the device, and two tabs would write over each other. `AsyncStorage` fits in React Native.
- **It holds what the Flows show**: orders, names, amounts. Put the user's id into the `storageKey`, and
  [clear the client](#starting-over) when somebody signs out.
- **What a Flow is [about](#flows-about-the-same-record) is asked for again**, once for each record. A receipt from yesterday
  shows the order as it is now.
- **Nothing else is.** A Flow from last week still shows last week's price, so your API has to refuse a total that is no
  longer right.
- A handler that was running when the page closed is not run again by itself. The Flow stands as before the press, with
  the error "This was interrupted, and we could not see whether it went through. Press again to find out." The next
  press has the same key, so your API knows it. The same goes for one that had failed without a clear answer before the
  reload, such as a lost connection: Firefox and Safari end the requests of a page before they leave it.
- **The end of a [child](#child-flows) is different, as there is nothing to press again.** The parent takes it once more by
  itself after the reload, and its handler gets the same key. After a failure without a clear answer this holds until the
  child is open again, or something else happens to the parent.
- A Flow whose state is no longer in its definition, because you deployed another one, is left out, and `onError`
  hears of it. The props are not checked again. **When you change their shape, give the Flow another `version`**: a Flow
  that was kept with another one, or with none, is left out in the same way. The rest of the conversation stays. A
  definition without a `version` takes every Flow that was kept.

A Flow is in one client. It does not follow the user to another tab or another device, and a page that closes while your
API is still at work never shows the answer. What must not be lost is in your API: an order that was taken is found again
with `order.track`.

## Starting Over

`clear` starts a new conversation, for a button such as "New Chat" and for a user who signs out:

<!-- sample setup
import type { FlowClient } from '@intentflow/core/runtime'
declare const client: FlowClient
-->

```ts
await client.clear()
```

Every message and every Flow is gone at once, and the text in the `storage` by the time the promise resolves. What was under way
does not bring any of it back: answers are stopped, and the user hears nothing of what ends later. The next message is the first
one that a model hears of.

It ends the conversation, and undoes nothing. An order that was placed is still in your API, and "Where is my order?" opens
it again. So is one whose handler was at work: that goes on to its end, because the payment may have been taken already.

The client keeps its `session` and its `storageKey`, so make another one for the next user.

What the page keeps besides the client is its own to clear, such as a text in the message box or
[what the user collapsed](../../packages/react/README.md#keeping-what-the-user-collapsed).

## News From Outside

The client watches no clock and no connection. When your page hears that something has changed, from a push message or a live
connection that it has already, tell the client which record it is, and every Flow about it is up to date:

<!-- sample setup
import type { FlowClient } from '@intentflow/core/runtime'
declare const client: FlowClient
-->

```ts
await client.refresh({ record: 'order', id: '1001' })
```

A Flow can also ask by itself: `order.track` has an event `REFRESH` with a handler that only reads, and a button for it, and
a component can send it on a timer. What it finds goes to the other Flows about the order too. A Flow about no record hears
only of what is sent to it, with `client.send(instanceId, 'REFRESH')` for example.
