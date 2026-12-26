# @intentflow/core

Flow definitions, the state machine runtime and the wire protocol of
[IntentFlow](https://github.com/oojacoboo/intentflow), which finds the intent that a message asks for and
opens the Flow that answers it. The packages for the server, React and MCP build on this one. It uses no
Node and no DOM API, so the same definition runs on the server and in the client.

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/core xstate zod
```

## Defining a Flow

A Flow is the screen that answers an intent: the entities a caller may supply, the props its component
renders from, and a state machine that starts with those props as its input. `intentId` names the
intent, the thing someone asks for, such as `order.place`.

```ts
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const props = z.object({
  drink: z.string(),
  price: z.number(),
  paymentMethods: z.array(z.object({ id: z.string(), label: z.string() })).min(1),
})

// Events a client may send; null means no payload
const events = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  CONFIRM: null,
  RETRY: null,
  CANCEL: null,
}

// Events only the server can raise
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

const machine = setup({
  types: {} as {
    input: z.infer<typeof props>
    context: { paymentId: string | null; orderId: string | null; errorMessage: string | null }
    events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    output: { orderId: string | null }
  },
}).createMachine({
  context: ({ input }) => ({
    paymentId: input.paymentMethods[0]?.id ?? null,
    orderId: null,
    errorMessage: null,
  }),
  output: ({ context }) => ({ orderId: context.orderId }),
  initial: 'review',
  states: {
    review: {
      on: {
        SELECT_PAYMENT: { actions: assign({ paymentId: ({ event }) => event.id }) },
        CONFIRM: { target: 'processing', guard: ({ context }) => context.paymentId !== null },
        CANCEL: { target: 'cancelled' },
      },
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
    failed: { on: { RETRY: { target: 'processing' }, CANCEL: { target: 'cancelled' } } },
    confirmed: { type: 'final', meta: { followUp: 'order.track' } },
    cancelled: { type: 'final' },
  },
})

export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: {
    title: 'Place Order',
    description: 'Order one drink for pickup',
    displayMode: 'fullscreen',
  },
  entities: z.object({ drink: z.string().optional().describe('Menu item name') }),
  schema: props,
  events,
  internalEvents,
  machine,
  permissions: { auth: 'authenticated' },
})
```

`defineFlow` throws a `FlowDefinitionError` when a definition cannot work:

- Schemas must be Zod 4 object schemas that survive JSON and a second parse. Dates, maps, sets,
  bigints, custom types and transforms are refused; use `z.iso.datetime()` for a date.
- The machine must not use `invoke` or `after`. No actor or timer runs. Side effects belong in the
  server's event handlers, which answer with an internal event.
- An event needs a transition with a target or an action in some state. `REFRESH: {}` forbids the
  event; for one that only runs a server handler, write `REFRESH: { actions: assign({}) }`.
- A final state's `output` is lost unless the root of the machine has one too, such as
  `output: ({ event }) => event.output`.
- `permissions` may have `auth` (`'anonymous'` or `'authenticated'`), `roles`, `scopes` and `features`, and nothing
  else: a rule that is misspelt would let anyone in.
- `meta.displayMode` is `inline`, `modal`, `sheet` or `fullscreen`.

Custom machine actions are not executed; change the context with `assign`.

The machine's context and output are stored and sent as JSON. A date, map, set, bigint, `NaN` or class
instance in them is refused when it appears, as are spawned actors and delayed events, with a
`FlowError` whose `cause` names the Flow and the field. The client sees the whole context, so keep
secrets out of it.

## Running a machine

The runtime is a set of pure functions over plain JSON state.

```ts continue
import { acceptedEvents, applyEvent, startMachine } from '@intentflow/core'

let state = startMachine(placeOrderFlow, {
  drink: 'Latte',
  price: 5,
  paymentMethods: [{ id: 'visa', label: 'Visa' }],
})
acceptedEvents(placeOrderFlow, state) // ['SELECT_PAYMENT', 'CONFIRM', 'CANCEL']
;({ state } = applyEvent(placeOrderFlow, state, { type: 'CONFIRM' }))
state.value // 'processing'
```

`state.persisted` is what to store; `restoreMachine` reads it back, and throws a `STATE_CONFLICT`
when the machine cannot hold it.

`applyEvent` and `canAccept` take internal events too, and guards and actions see the event exactly as
it is given. Pass what a client sent through `parseClientEvent` first: it refuses an event that is not
in `flow.events`, parses the payload with its schema, and drops every other field.

```ts continue
import { parseClientEvent } from '@intentflow/core'

const parsed = parseClientEvent(placeOrderFlow, { type: 'SELECT_PAYMENT', id: 'visa' })
if (parsed.ok) ({ state } = applyEvent(placeOrderFlow, state, parsed.event))
else console.error(parsed.code, parsed.issues) // INVALID_EVENT or INVALID_PAYLOAD
```

## What a client has seen

A Flow can change while the user looks at it: an agent, another tab or a model over MCP may act on it. The
protocol lets a client say which state a click was meant for. Every snapshot has a `revision`, and

- an `event` or `dismiss` message can carry `expectedRevision`, the revision on the user's screen. When
  something else has changed the instance since, the server refuses it with `STATE_CONFLICT` and sends the
  current snapshot.
- `pendingEventIds`, next to it, names what the same user had done before and had no answer to yet. What those
  changed is no conflict. One that was sent to another Flow counts as well: a choice in a child Flow ends it,
  and that changes its parent.
- a prompt can carry the revision of every Flow on the screen, by instanceId, in the `forwardedProps` under
  `SHOWN_REVISIONS_KEY` (`intentflowShownRevisions`, checked with `shownRevisionsSchema`). An agent that may
  place an order only when the user saw it goes by these.
- the same prompt can carry the `pendingEventIds` of that moment, as a list under `PENDING_EVENT_IDS_KEY`
  (`intentflowPendingEventIds`, checked with `pendingEventIdsSchema`). A Flow that only those have changed
  counts as seen, unless one of them failed.

All of these are optional. An event without `expectedRevision` is applied to whatever the Flow has become, and a
prompt without revisions has shown nothing. The React client and the MCP view send them by themselves.

A server that runs event handlers of its own checks what they return with `parseHandlerResult(flow,
returned)`. It takes `{ event, props }`, refuses a client event, parses the payload of an internal one,
and gives the reason when something is wrong.
