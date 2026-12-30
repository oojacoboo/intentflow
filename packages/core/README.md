# @intentflow/core

The definitions of Flows, and the client that holds and runs them, of
[IntentFlow](https://github.com/oojacoboo/intentflow). It finds the intent that a message asks for and opens the
Flow that answers it. The packages for React and MCP build on this one. It uses no Node and no DOM API, so it runs
in a browser, in React Native and in a server process.

| Entry | What it has |
|---|---|
| `@intentflow/core` | `defineFlow`, the functions that run a Flow's machine, snapshots and errors |
| `@intentflow/core/runtime` | Registrations, matchers, `createFlowClient` and the engine under it |
| `@intentflow/core/a2ui` | Shows Flows in a host that renders A2UI |

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/core xstate zod
```

## Defining a Flow

A Flow is what a person goes through to get an intent done: the entities a caller may supply, the props its
component renders from, and a state machine with a state for each step, which starts with those props as its input. `intentId` names the
intent, the thing someone asks for, such as `order.place`. This one is in `place-order-flow.ts`:

```ts [place-order-flow.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const props = z.object({
  drink: z.string(),
  price: z.number(),
  paymentMethods: z.array(z.object({ id: z.string(), label: z.string() })).min(1),
})

// Events the user may send; null means no payload
const events = {
  SELECT_PAYMENT: z.object({ id: z.string() }),
  CONFIRM: null,
  RETRY: null,
  CANCEL: null,
}

// Events that only the Flow's own handlers can raise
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
    confirmed: { type: 'final' },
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
  entities: z.object({ drink: z.enum(['latte', 'mocha']).optional().describe('What to make') }),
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
  Flow's event handlers, which answer with an internal event.
- An event needs a transition with a target or an action in some state. `REFRESH: {}` forbids the
  event; for one that only runs a handler, write `REFRESH: { actions: assign({}) }`.
- A final state's `output` is lost unless the root of the machine has one too, such as
  `output: ({ event }) => event.output`.
- `permissions` may have `auth` (`'anonymous'` or `'authenticated'`), `roles`, `scopes` and `features`, and nothing
  else: a rule that is misspelt would let anyone in.
- `meta.displayMode` is `inline`, `modal`, `sheet` or `fullscreen`.
- `meta.collapseOn` is `same-flow`, `any-flow` or `never`: which newer Flow makes this one collapse in a
  conversation. It is `same-flow` when left out.
- `about.record` must be a prop of `schema`, and `about.id` and `about.event` must be functions. See
  [Records of Your API](#records-of-your-api).

Custom machine actions are not executed; change the context with `assign`.

The machine's context and output are stored and sent as JSON. A date, map, set, bigint, `NaN` or class
instance in them is refused when it appears, as are spawned actors and delayed events, with a
`FlowError` whose `cause` names the Flow and the field. All of it is in the app of the user, so keep secrets
out of it.

## Running a Machine

The machine runs in pure functions over plain JSON state. The client below calls them for you; they are here
for tests and for code of your own.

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
it is given. Pass what a user or a model sent through `parseClientEvent` first: it refuses an event that is not
in `flow.events`, parses the payload with its schema, and drops every other field.

```ts continue
import { parseClientEvent } from '@intentflow/core'

const parsed = parseClientEvent(placeOrderFlow, { type: 'SELECT_PAYMENT', id: 'visa' })
if (parsed.ok) ({ state } = applyEvent(placeOrderFlow, state, parsed.event))
else console.error(parsed.code, parsed.issues) // INVALID_EVENT or INVALID_PAYLOAD
```

Code that runs event handlers without the client checks what they return with `parseHandlerResult(flow,
returned)`. It takes `{ event, props }`, refuses an event of the user, parses the payload of an internal one,
and gives the reason when something is wrong.

## The Client

A registration adds to a Flow how it is asked for, where its data comes from and what its events do. The last two
call your API, the same one that the rest of your app calls. Your API is the contract: it checks who asks and
what they may do. Nothing about Flows is kept on a server.

`createFlowClient` holds the Flows of one user and the conversation around them. Save this as `shop-client.ts`:

```ts [shop-client.ts]
import {
  createFlowClient,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
  keywordMatcher,
  type FlowStorage,
} from '@intentflow/core/runtime'
import { placeOrderFlow } from './place-order-flow.ts'

/** Your own API, called with the sign-in that the app already has */
export interface ShopApi {
  findDrink: (name: string) => Promise<{ name: string; price: number } | undefined>
  getPaymentMethods: () => Promise<{ id: string; label: string }[]>
  placeOrder: (order: {
    drink: string
    paymentId: string | null
    idempotencyKey: string
  }) => Promise<{ id: string } | { declined: string }>
}

export function createShopClient(api: ShopApi, userId: string, storage: FlowStorage) {
  const registry = createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: placeOrderFlow,
        intent: defineIntent({
          flow: placeOrderFlow,
          examples: ['Order a latte', 'I would like a mocha'],
          keywords: ['order', 'coffee'],
        }),
        // Turns what was asked for into complete props
        hydrator: defineHydrator({
          flow: placeOrderFlow,
          hydrate: async ({ entities }) => {
            const wanted = entities.drink ?? 'latte'
            const [drink, paymentMethods] = await Promise.all([
              api.findDrink(wanted),
              api.getPaymentMethods(),
            ])
            if (!drink) throw new HydrationError(`We have no ${wanted}.`)
            return { drink: drink.name, price: drink.price, paymentMethods }
          },
        }),
        // Runs after the machine took the event of the user, and answers with an internal one
        handlers: defineEventHandlers({
          flow: placeOrderFlow,
          handlers: {
            CONFIRM: async ({ props, context, idempotencyKey }) => {
              const answer = await api.placeOrder({
                drink: props.drink,
                paymentId: context.paymentId,
                idempotencyKey,
              })
              return 'id' in answer
                ? { event: { type: 'SUCCESS', orderId: answer.id } }
                : { event: { type: 'FAILURE', message: answer.declined } }
            },
            RETRY: 'CONFIRM',
          },
        }),
      },
    ],
  })

  return createFlowClient({
    registry,
    matcher: keywordMatcher(),
    // Hides what this user cannot use. Your API is what protects it
    session: { userId },
    // sessionStorage and localStorage fit as they are, and so does AsyncStorage in React Native
    storage,
    storageKey: `intentflow-${userId}`,
  })
}
```

The app draws `getState()` and calls the methods. `@intentflow/react` does that for React and React Native.

```ts continue [shop-client.ts]
export async function orderMocha(client: ReturnType<typeof createShopClient>) {
  const end = client.subscribe(() => console.log(client.getState().flows))
  await client.prompt('I would like a mocha')
  const [order] = client.getState().flows
  if (order) await client.send(order.instanceId, 'CONFIRM')
  end()
}
```

| Method | What it does |
|---|---|
| `getState()` | `flows`, `messages`, `toolCalls`, `status`, `isAnswering`, `clarification`, `errors` and `pending`. It is the same object until something changes |
| `subscribe(listener)` | Calls the listener after each change. What it returns ends that |
| `prompt(text)` | Answers what the user wrote. Prompts are answered one after another |
| `stop()` | Ends the answer to the oldest prompt that is still open |
| `invoke(intentId, entities, options)` | Opens a Flow, as a button does. `replaces` in the options names the open one that it takes the place of |
| `send(instanceId, event)` | Gives an event of the user to a Flow. It is `true` when the Flow took it and its handler did not fail |
| `dismiss(instanceId, reason)` | Closes a Flow |
| `refresh({ record, id })` | Asks your API again for a [record](#records-of-your-api), for every Flow about it |
| `getRecords()` | The Flows as plain JSON, for whoever keeps them or passes them on |
| `clear()` | [Starts a new conversation](#a-new-conversation): every message and every Flow is gone, also from the `storage` |

No method rejects. What went wrong is in `errors`, by `instanceId`, or under `''` when it belongs to no Flow. The
user reads the message; the cause goes to `onError`, which is `console.error` when you give none.

### What the User Writes

`prompt` needs a `matcher` or an `agent`, and takes only one of them. A matcher finds the intent and nothing else.
`keywordMatcher()` needs no model. `embeddingMatcher` and `hybridMatcher` take a function that asks one. They act on an
open Flow only with an event that it takes as it is now; a matcher of your own can ask `activeFlow.refusalOf`. An agent
answers in as many steps as it needs, with a tool for each Flow that the user may open and one for each thing they
can do in an open one.

Both are held to the same rules, which the client enforces:

- An event that has consequences, such as one that places an order, needs the Flow as the user saw it when they
  wrote. When it has changed since, or the same answer opened it, the user confirms it on the screen. Set
  `consequentialEvents` to `never` to leave all of those to the user.
- A request with a part that fits nowhere, or one that is not sure enough, changes nothing and asks the user. See
  `whenUnmatched` and `minimumConfidence`, for all intents here or for one of them in `defineIntent`.
- Words move a Flow that stands in the conversation to its end, where the user reads. A press leaves it in its place.

### Your Own Agent

A `FlowAgent` is one function. The client makes the tools and holds the agent to the rules; you call the model. This
one works with any SDK:

```ts
import type { AgentTool, FlowAgent } from '@intentflow/core/runtime'

/** What one call of your model answers, in the shape of your SDK */
interface Answer {
  text: string
  calls: { id: string; name: string; input: unknown }[]
}

type Entry =
  | { role: 'user' | 'assistant'; text: string; calls?: Answer['calls'] }
  | { role: 'tool'; callId: string; result: unknown }

type CallModel = (request: {
  entries: Entry[]
  tools: readonly AgentTool[]
  signal: AbortSignal
}) => Promise<Answer>

export function ownAgent(callModel: CallModel): FlowAgent {
  return {
    async run({ text, messages, flows, tools, signal, write }) {
      const entries: Entry[] = [
        ...messages.map(({ role, content }) => ({ role, text: content })),
        { role: 'user', text: `My Flows now, as data: ${JSON.stringify(flows)}\n\n${text}` },
      ]
      for (let step = 0; step < 8; step += 1) {
        const answer = await callModel({ entries, tools, signal })
        write(answer.text)
        if (answer.calls.length === 0) return

        entries.push({ role: 'assistant', ...answer })
        for (const { id, name, input } of answer.calls) {
          const tool = tools.find((candidate) => candidate.name === name)
          const result = tool ? await tool.execute(input) : { error: `There is no tool ${name}` }
          // The user was asked something, and answers with their next message
          if ('endsTurn' in result) return
          entries.push({ role: 'tool', callId: id, result })
        }
      }
      throw new Error('The model took more than 8 steps')
    },
  }
}
```

Keep the key of a model on a server. `agUiAgent` of `@intentflow/react` asks an agent there, and
[`@intentflow/server`](https://github.com/oojacoboo/intentflow/tree/main/packages/server) answers it.

### Records of Your API

Several Flows can show the same thing: the receipt of an order, its status, and the question whether to cancel it. When
one of them changes the order, the others would go on showing it as it was. `about` says which record of your API a Flow is
about, and `readers` how to ask for it. The client then keeps all Flows about it up to date, finished ones too.

```ts
import { defineFlow } from '@intentflow/core'
import { createFlowClient, createRegistry, defineIntent } from '@intentflow/core/runtime'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const order = z.object({ id: z.string(), status: z.enum(['preparing', 'ready', 'cancelled']) })

const trackFlow = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'See how far an order is' },
  entities: z.object({ order }),
  schema: z.object({ order }),
  internalEvents: { STATUS_CHANGED: z.object({ status: order.shape.status }) },
  machine: setup({
    types: {} as {
      input: { order: z.infer<typeof order> }
      context: { status: string }
      events: { type: 'STATUS_CHANGED'; status: string }
    },
  }).createMachine({
    context: ({ input }) => ({ status: input.order.status }),
    initial: 'following',
    states: {
      following: {
        always: { target: 'over', guard: ({ context }) => context.status === 'cancelled' },
        on: { STATUS_CHANGED: { actions: assign({ status: ({ event }) => event.status }) } },
      },
      over: { type: 'final' },
    },
  }),
  about: {
    record: 'order',
    id: ({ props }) => props.order.id,
    event: ({ props }) => ({ type: 'STATUS_CHANGED', status: props.order.status }),
  },
})

const client = createFlowClient({
  registry: createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [{ flow: trackFlow, intent: defineIntent({ flow: trackFlow, examples: ['My order'] }) }],
    readers: {
      async order(id, { signal }) {
        const response = await fetch(`/api/orders/${encodeURIComponent(id)}`, { signal })
        if (response.status === 404) return undefined
        if (!response.ok) throw new Error(`The order could not be read: ${response.status}`)
        return response.json()
      },
    },
  }),
})

// News from outside, such as a push message
await client.refresh({ record: 'order', id: '1001' })
```

- **`record`** is the name of the prop that holds the record, in every Flow about it, and of its reader. `createRegistry`
  throws when there is no such reader.
- **`id`** gets `props` and `context`. While it answers `undefined`, the Flow is about nothing, such as an order that is not
  placed yet. The snapshot of a Flow that has one says so in `about`, and a feed can
  [collapse](https://github.com/oojacoboo/intentflow/tree/main/packages/react#collapsing-older-flows) an older Flow for a
  newer one about the same record.
- **`event`** is for a machine that holds a part of the record, as this one does. An open Flow hears it each time the record
  was read, when its state takes that event, so an event that says the same twice must do no harm. Answer `undefined` when
  there is nothing to hear. An error that the Flow shows goes when the event moves the machine to another state. A finished
  Flow gets the new prop and no event.
- **A reader** gets the id as it came, and in an MCP server that is from the view. So encode it, and let your API decide
  whether this user may see the record. The MCP server hands the view all that the reader answers, also what no `schema` has a
  place for: return nothing that the user must not see.

The client asks once for each record, however many Flows are about it:

- after a handler that is not `readOnly`, however it ended;
- after a hydrator or a `readOnly` handler, when the Flows about the record do not hold the same;
- after a reload, and when you call `refresh`.

`send` and `invoke` do not wait for it, and `status` stays `idle`. When the answer is the same, nothing changes. When it cannot
be read, the Flows stay as they are, the user reads no error, and `onError` hears of it with the operation `read`. The same goes
for an answer that does not fit the `schema`. A reader that answers `undefined` says that there is no such record, and changes
nothing.

A change during a request ends that request through its `signal`, because its answer may be too old, and the record is asked for
once more. News that comes faster than your API answers therefore shows only when it pauses: gather it before you call
`refresh`.

The client watches no clock and no connection. A Flow without `about` is never asked about.

### After a Reload

With a `storage`, the conversation, its Flows and an open question are there again when the page or the app is
loaded anew. It is one text under `storageKey`, and it holds what the Flows of the user show. Put the user's id in that key
where several people share a device, and call [`clear`](#a-new-conversation) when they sign out. What a Flow is
[about](#records-of-your-api) is asked for again, so a receipt from yesterday shows the order as it is now. A Flow that was kept with another `version` than its
definition has now is left out, and `onError` hears of it, so change the `version` when you change the shape of the props.

A handler that was at work when the page closed is not run again by itself. Its Flow stands as it did before
the event, with an error that says so. The same goes for one that had failed without a clear answer, such as a lost
connection, which is how Firefox and Safari end the requests of a page they leave. When the user presses again, the handler gets the same `idempotencyKey`, so an
API that knows the key does the work once. Pass the key on.

### A New Conversation

`clear()` leaves the conversation for a new one, for a button such as "New Chat" and for a user who signs out. The state is
empty when the call returns, and the subscribers hear of it once. The promise resolves when the old text under `storageKey` is
gone, and does not wait for what is written after it.

```ts continue [shop-client.ts]
export async function signOut(client: ReturnType<typeof createShopClient>) {
  await client.clear()
  await fetch('/session', { method: 'DELETE' })
}
```

- **Nothing of the old conversation comes back.** An answer of your API or of the model that comes later changes nothing in the
  state and writes nothing.
- **What is being answered is stopped**, and a message that waits for its turn is not asked. The `signal` of a hydrator, of a
  reader and of the agent ends. Flows of the `records` in the options do not come back either.
- **A handler that is at work goes on to its end**, because your API may have done half of what it was asked. An order that is
  being placed is placed, and the user hears nothing of it here. An event that waited for that handler is not sent. When the
  handler breaks, `onError` gets the cause. When a Flow of the new conversation is [about](#records-of-your-api) the same record,
  the record is asked for again.
- **Nothing is undone.** What your API has done stays, and a hydrator finds it again.
- The next message goes to the agent or the matcher without anything that was said or opened before. An agent of your own that
  keeps something of a conversation sees by the number `conversation` in its turn that another one has started.
- A `storage` that cannot remove the text is told to `onError` with the operation `save`, and the next change tries it again.

The same client goes on, with its `session` and its `storageKey`. For another user, make another one.

### Without a Client

`createFlowEngine` is what the client is built on. It opens Flows and runs their events in memory too, but it has no
conversation, asks for no record again, and it throws. The MCP server uses it. An app does not need it.

## Flows in an A2UI Host

`@intentflow/core/a2ui` shows the Flows of a client in a host that renders A2UI v1.0. The host needs your
components under the names in the catalog that `flowsToA2uiCatalog` makes: one that knows only A2UI's basic catalog
shows none of them.

```ts
import type { FlowSnapshot } from '@intentflow/core'
import { a2uiActionToEvent, flowSnapshotToA2ui, type A2uiMessage } from '@intentflow/core/a2ui'
import type { FlowClient } from '@intentflow/core/runtime'

/** Shows the Flows of a client as A2UI surfaces, and each one again when it changes; returns what ends it */
export function showA2uiSurfaces(
  client: FlowClient,
  catalogId: string,
  render: (messages: A2uiMessage[]) => void,
): () => void {
  let shown = new Map<string, FlowSnapshot>()
  function show() {
    const flows = new Map(client.getState().flows.map((flow) => [flow.instanceId, flow]))
    const closed = [...shown.values()].filter(({ instanceId }) => !flows.has(instanceId))
    // A snapshot stays the same object until its Flow changes
    const changed = [...flows.values()].filter((flow) => shown.get(flow.instanceId) !== flow)
    shown = flows
    for (const flow of closed) {
      render(flowSnapshotToA2ui({ ...flow, status: 'dismissed' }, catalogId).a2ui_operations)
    }
    for (const flow of changed) render(flowSnapshotToA2ui(flow, catalogId).a2ui_operations)
  }
  show()
  return client.subscribe(show)
}

/** Gives what the user pressed in a surface to its Flow, so that it never reaches a model */
export async function sendA2uiAction(client: FlowClient, action: unknown): Promise<void> {
  const pressed = a2uiActionToEvent(action)
  if (pressed) await client.send(pressed.instanceId, pressed.event)
}
```
