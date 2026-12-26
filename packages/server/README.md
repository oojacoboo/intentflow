# @intentflow/server

The Flow server for [IntentFlow](https://github.com/oojacoboo/intentflow). It finds the intent that
a message asks for, one thing your application can do such as `order.place`, opens the Flow that answers it,
loads its data, runs its state machine and streams the result over [AG-UI](https://docs.ag-ui.com). The
server owns the state: a client only ever asks for changes.

It uses nothing from Node, so it is meant for any runtime that has `Request` and `Response`: Node, Bun,
Deno, edge workers, and a page in the browser. It has been run in Node only.

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/server @intentflow/core xstate zod
```

## A complete server

```ts
import { defineFlow, type EventUnion } from '@intentflow/core'
import {
  createAgentHandler,
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  HydrationError,
} from '@intentflow/server'
import { assign, setup } from 'xstate'
import * as z from 'zod'

// Stands in for your own database and payment provider
const drinks = new Map([
  ['latte', { name: 'Latte', price: 4.5 }],
  ['mocha', { name: 'Mocha', price: 5 }],
])
const payments = {
  charge: async (_payment: { amount: number; idempotencyKey: string }) => ({ id: 'order-1042' }),
}

const events = { CONFIRM: null, CANCEL: null }
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

const orderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order a drink for pickup', category: 'orders' },
  // What the user asked for, in words
  entities: z.object({
    drink: z.enum(['latte', 'mocha']).optional(),
    quantity: z.int().min(1).max(10).optional(),
  }),
  // What the component shows
  schema: z.object({ drink: z.string(), quantity: z.int(), total: z.number() }),
  events,
  internalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null; message: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { orderId: null, message: null },
    initial: 'review',
    states: {
      review: { on: { CONFIRM: 'processing', CANCEL: 'cancelled' } },
      processing: {
        tags: ['busy'],
        on: {
          SUCCESS: { target: 'done', actions: assign({ orderId: ({ event }) => event.orderId }) },
          FAILURE: { target: 'review', actions: assign({ message: ({ event }) => event.message }) },
        },
      },
      done: { type: 'final' },
      cancelled: { type: 'final' },
    },
  }),
})

const registry = createRegistry({
  name: 'coffee-shop',
  version: '1.0.0',
  flows: [
    {
      flow: orderFlow,
      intent: defineIntent({
        flow: orderFlow,
        examples: ['Order a latte', 'I would like two mochas'],
        keywords: ['order', 'coffee'],
      }),
      // Turns what was asked for into complete props, with data only the server has
      hydrator: defineHydrator({
        flow: orderFlow,
        hydrate: async ({ entities }) => {
          const drink = drinks.get(entities.drink ?? 'latte')
          if (!drink) throw new HydrationError('That drink is sold out')
          const quantity = entities.quantity ?? 1
          return { drink: drink.name, quantity, total: drink.price * quantity }
        },
      }),
      // Runs after the machine accepted the user's event
      handlers: defineEventHandlers({
        flow: orderFlow,
        handlers: {
          CONFIRM: async ({ props, idempotencyKey }) => {
            const order = await payments.charge({ amount: props.total, idempotencyKey })
            return { event: { type: 'SUCCESS', orderId: order.id } }
          },
        },
      }),
    },
  ],
})

export const flows = createFlowServer({ registry })

/** `(request: Request) => Promise<Response>`, for any runtime or framework with fetch-style handlers */
export const handler = createAgentHandler(flows, {
  resolveSession: (request) => {
    // Read your own cookie or token here
    const userId = request.headers.get('x-user-id')
    return userId ? { userId } : {}
  },
})
```

Serve `handler` with what your runtime has: `export default { fetch: handler }` on Bun, Deno and
Cloudflare Workers, `export const POST = handler` in a Next.js route, `app.post('/agent', (c) =>
handler(c.req.raw))` in Hono. Any AG-UI client can talk to it.

## What happens to an event

1. The instance is looked up for this thread and this user. Someone else's instance is
   `INSTANCE_NOT_FOUND`, the same as one that never existed.
2. The user's permissions are checked again.
3. An `eventId` that was seen before returns the current snapshot, with the error if that event
   failed, and does nothing else.
4. The event must be one of the Flow's client `events`. Internal events from a client are refused.
5. The machine takes it, and a snapshot with the new state goes out.
6. The handler runs. The event it raises and the props it changes become a second snapshot.

When a handler throws, the instance goes back to the state before the event, and the client gets that
snapshot and an error. Throw a `FlowError` to choose the code and the message. Anything else becomes a
general message, and the original goes to `onError` only.

Events for one instance are applied one after another. The event is saved before its handler runs, so the
handler starts once, also when two processes get the same event, provided that the `update` of your store
is atomic. That protects the start of the handler, not the call inside it: a provider can take the payment
and its answer get lost, or the process can stop halfway. So pass `idempotencyKey` to your payment provider,
and a second attempt with it does not charge again. The server makes it from the instance, the event and its
`eventId`. Never use the `eventId` alone: the client chooses it, and the same one can
arrive for another order.

A handler or hydrator that takes longer than `handlerTimeoutMs` (60 seconds) fails with `TIMEOUT`, and
the instance goes back as after any other failure. Nothing else can change the instance until then, not
even closing it, so give calls that may hang the `signal` that handlers and hydrators receive. The work
may still have succeeded by the time it is given up: `onError` hears of it when the handler finishes
late. A second try by the user is a new event with a new `idempotencyKey`, so check for an earlier
result first where doing it twice would hurt.

A handler must not wait for a change to its own instance. The common case is `flows.invoke` of a modal,
sheet or fullscreen Flow that takes the place of the one the handler works for: that one can only close
when its handler has finished, so a handler that awaits the new Flow waits until `handlerTimeoutMs` and
fails. The new Flow then opens all the same. To lead the user on to another Flow, raise an event that
ends in a final state with `meta: { followUp: { intentId } }`, which the client offers as the next step,
or let the client invoke it when it sees the result.

## Finding the intent

`createFlowServer({ registry, matcher })` takes any `IntentMatcher`. Three come with the package, and
`@intentflow/server/ai-sdk` has one that asks a language model. To hold a conversation instead of making
one choice for each message, give the server [an agent](#an-agent).

| Matcher                              | How it works                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| `keywordMatcher()`                   | Keywords and example requests, no model. The default                          |
| `embeddingMatcher({ embed })`        | Compares the message with the examples, using your embedding function         |
| `hybridMatcher({ fast, slow })`      | Keeps a sure answer from `fast`, and asks `slow` about the rest               |

A matcher only suggests. The server checks the entities, the permissions and whether the Flow exists.
Below a confidence of 0.5 it says what it can help with, and when candidates are within 0.1 of each
other it asks the user. `minimumConfidence` and `ambiguityMargin`, from 0 to 1, change these limits. A prompt may
have 4000 characters (`maximumPromptLength`).

"Confirm" acts on the open Flow; "don't confirm" and "what happens if I confirm?" do not. The matchers
without a model act only when the whole message asks for it, and otherwise ask whether to do it now.
Your own matcher can give an `event` or `dismiss` result a `confidence`; below the minimum, nothing
happens.

## Child Flows

A state with `meta: { child: { intentId } }` starts that Flow when the machine enters it. When the
child finishes, the parent gets `done.<final state>` with the child's output, and `done.dismissed` when
the user closed it. Handle both: an event the parent does not take is reported as an error.
`createRegistry` refuses a `child` or `followUp` that names a Flow it does not have.

`done.selected` and `done.dismissed` can have handlers too, and a `done.*` handler takes every end that
has none of its own. When one fails, the parent goes back and the child opens again, except after
`done.dismissed`: closing always stands. A child that is lost, because it expired or a process stopped
halfway, counts as dismissed the next time the thread is used.

## Instances

`createMemoryStore()` is the default and is for one process. For more, implement `InstanceStore` on
your database: `get`, `create`, `listByThread`, `delete`, and an `update` that saves only when the stored
revision is the expected one. An instance expires 30 minutes after its last change (`instanceTtlMs`),
and a parent and the child it waits for live as long as each other.

After a deploy, an instance whose state or Flow no longer exists is not shown to the user, does not get
in the way of others, can still be dismissed, and is reported to `onError`.

`sync` answers with the live instances of a thread, for a page that has just loaded. When a handler is
still at work, it stays open until that has finished and sends the result too, so a user who reloads
during a payment sees how it ended. It knows only the handlers of its own process: with more than one,
call `sync` again when an instance stays in a waiting state. With `instanceIds` it returns only those and
the child Flows below them, and does not wait for the handlers of others.

An event or dismissal can say which `revision` the user had before them, as `expectedRevision`. If something
else has changed the instance by the time it is applied, it is refused with `STATE_CONFLICT`, and the current
snapshot comes with the error. The clients of IntentFlow send it with every click. Pass it to `flows.send`
and `flows.dismiss` yourself when a user agreed to something outside the Flow's own screen, such as in a
confirmation dialog. Without it, the event is applied to whatever the Flow has become.

`pendingEventIds` names what the user had done before, in any Flow, and had no answer to yet. What those events
changed, and what their handlers changed, is not a conflict. That includes the parent of a child Flow that one of
them ended. When one of them has failed, an event that came after it is refused too, because it was chosen on the
strength of the first; a dismissal is not.

A signed-in user's instances belong to that user. Without a `userId` the thread id is all that
protects an instance, so make thread ids long and random, such as `crypto.randomUUID()`.

## Without HTTP

- `flows.invoke`, `send`, `dismiss`, `sync` and `prompt` return the steps, snapshots and errors as an
  async iterable; `flows.get` returns one snapshot.
- `runAgent(flows, input, session)` gives the AG-UI events, for another transport.
- `createLocalAgent(flows, { session })` is an AG-UI agent in the same process, for tests and for a
  page that runs its Flow server itself.
- `flows.watch({ threadId, session, signal })` returns a snapshot for every change of a Flow in a thread from
  the call on, whoever caused it. Use it to show in one connection what another one does. It knows only its
  own process, and leaves out what another user did and Flows this session may not use. Texts, questions,
  errors and the calls of an agent go only to the request they belong to. Read it or abort its `signal`: when
  1000 changes wait for a reader, the watch ends and its next read rejects with an error.

## Options of `createAgentHandler`

| Option           | Meaning                                                                           |
| ---------------- | --------------------------------------------------------------------------------- |
| `resolveSession` | Who is asking. Throw a `FlowError('AUTH_REQUIRED', ...)` to answer 401            |
| `cors`           | `{ origin, headers, credentials }`. Off by default                                |
| `keepAliveMs`    | Silence after which a comment keeps the connection open. 15 seconds by default, `Infinity` for none |
| `onError`        | Receives what breaks a request or a run. Handler failures go to `createFlowServer({ onError })` |

The body must be `application/json`. A bad request gets a 4xx status and a JSON error before any
stream starts. The size of the body is not limited here, because it is read by then: set a limit in your
server or proxy, such as 1 MB.

## Several open Flows

Inline Flows stay open beside each other in a thread. A matcher gets the last one changed as
`activeFlow` and the other inline ones as `otherFlows`; it can set `instanceId` on an `event` result to
act on one of those. The keyword and embedding matchers do: after an order and its tracker, "confirm"
still reaches the order, while a bare "yes" is only taken for the last Flow. `llmMatcher` acts on
`activeFlow` only, and an agent on any of them.

A Flow that shows something, such as a tracker, should not be in a thread twice with two different
states. Give its hydrator an `instanceKey`, and a new instance with the same key closes the one before
with the reason `replaced`:

<!-- sample setup
import { defineFlow } from '@intentflow/core'
import { defineHydrator } from '@intentflow/server'
import { createMachine } from 'xstate'
import * as z from 'zod'
const trackOrder = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is' },
  entities: z.object({ orderId: z.string() }),
  schema: z.object({ order: z.object({ id: z.string() }) }),
  machine: createMachine({ initial: 'viewing', states: { viewing: {} } }),
})
declare function findOrder(orderId: string): Promise<{ id: string }>
-->

```ts
defineHydrator({
  flow: trackOrder,
  hydrate: async ({ entities }) => ({ order: await findOrder(entities.orderId) }),
  instanceKey: ({ order }) => order.id,
})
```

## Lists, and what was not understood

Entities and event payloads may hold a list of objects, which the keyword matcher fills from "a large
latte and two bagels". Each object is found by its first required `enum` property; the words around it
fill the others.

A matcher drops the words it cannot read. To tell the user about them, declare an optional string with
the `x-unread` keyword, and the matcher puts them there:

<!-- sample setup
import * as z from 'zod'
-->

```ts
z.object({
  lines: z.array(z.object({ quantity: z.int().optional(), item: z.enum(['latte', 'bagel']) })),
  leftOut: z.string().meta({ 'x-unread': true }).optional().describe('What is not on the menu'),
})
```

"A latte and a frappe" then arrives with `leftOut: 'frappe'`. A model fills the property from its
description.

## LLM matching

`llmMatcher` from `@intentflow/server/ai-sdk` asks a language model, through the
[AI SDK](https://ai-sdk.dev). Install `ai` and a provider package. With the `registry` from above, and
`ANTHROPIC_API_KEY` in the environment:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/server'
declare const registry: FlowRegistry
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer, hybridMatcher, keywordMatcher } from '@intentflow/server'
import { llmMatcher } from '@intentflow/server/ai-sdk'

export const flows = createFlowServer({
  registry,
  matcher: hybridMatcher({
    // Answers what it is sure about without a model
    fast: keywordMatcher(),
    slow: llmMatcher({
      model: anthropic('claude-opus-5-6'),
      instructions: 'You work for a coffee shop that is open from 7 to 18.',
    }),
  }),
})
```

`claude-haiku-5-5` is the cheaper and faster choice for routing alone. A model given as a string goes to
Vercel AI Gateway, unless you set another default provider in the AI SDK.

Each message takes one model call. The model may start a Flow the user is allowed to open, send an event
that the open Flow accepts, close that Flow, ask a question, or just answer in text. It never writes
props, and what it picks goes through the same checks as any other matcher's answer.

By default the model also reads the props and context of the open Flow, so that "use my Visa" leads to
the id of that payment. They are sent as JSON, up to 4000 characters. **This sends what is on the user's
screen to the model's provider.** Where that is not allowed, set `includeActiveFlowData: false`; the
model then knows only the Flow's title, its state and the events it accepts. A matcher of your own finds
the same data in `activeFlow.props` and `activeFlow.context`.

- Several Flows in one answer become a question about which one the user means. An event together with
  anything else is not sent; the user is asked what to do first.
- Closing the open Flow together with anything unclear, such as two Flows to open next or input that
  cannot be read, is not done either. The Flow stays open and the user is asked first.
- A model that fails, an answer that was cut off, or one whose tool calls are all unusable goes to
  `onError`, and the user is asked to try again. When one call opens a Flow and another names a tool that
  does not exist, the Flow opens and the other call is left out without a report.

| Option                  | Meaning                                                                          |
| ----------------------- | -------------------------------------------------------------------------------- |
| `model`                 | Any AI SDK language model                                                        |
| `instructions`          | About your application, added to the matcher's own instructions                  |
| `includeActiveFlowData` | Whether the model sees the props and context of the open Flow. `true` by default |
| `maxHistory`            | How many earlier messages the model sees. 20 by default, and see [their length](#how-much-of-the-conversation-a-model-reads) |
| `settings`              | AI SDK call settings, such as `{ reasoning: 'low', maxRetries: 1 }`              |

`aiSdkEmbed(model)` is the `embed` function for `embeddingMatcher`. Anthropic has no embedding model, so
this takes another provider: `embeddingMatcher({ embed:
aiSdkEmbed(openai.embeddingModel('text-embedding-3-small')) })` with `@ai-sdk/openai`.

### How much of the conversation a model reads

The client sends the earlier messages, and a model costs money for each character. So `llmMatcher` and
`aiSdkAgent` read at most 4000 characters of each earlier message and 40,000 of all of them together, the
latest first, besides the number in `maxHistory`. A message that is cut says so to the model. The server has no
other limit on them: a matcher or an agent of your own gets all that the client sent, so cut them there.

## An agent

A matcher makes one choice for each message, such as an intent, or something to do in the open Flow. An
agent answers the message: it can talk, take several steps, open a Flow, act in one that is open, and use
tools of your own. `aiSdkAgent` runs that loop on a language model of the AI SDK, and takes the place of the
matcher:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/server'
declare const registry: FlowRegistry
declare function searchHelpPages(query: string): Promise<{ title: string; text: string }[]>
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool } from 'ai'
import * as z from 'zod'

export const flows = createFlowServer({
  registry,
  agent: aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    instructions: 'You work for a coffee shop that is open from 7 to 18.',
    tools: {
      search_help: tool({
        description: 'Search the help pages about opening hours, allergens and refunds',
        inputSchema: z.object({ query: z.string() }),
        execute: ({ query }) => searchHelpPages(query),
      }),
    },
  }),
})
```

Its tests use the mock models of the AI SDK. It has not been run against a provider yet.

Use a matcher when each message asks for one thing: it takes one model call or none, and
the answer is easy to predict. Use an agent when users ask questions, change their mind, or want several
things at once. A server has one or the other.

| Option                | Meaning                                                                             |
| --------------------- | ----------------------------------------------------------------------------------- |
| `model`               | Any AI SDK language model that can call tools                                       |
| `instructions`        | About your application, added to the agent's own instructions                       |
| `tools`               | Your own AI SDK tools, or [a function](#tools-that-know-who-is-asking) that makes them for one message. Each needs an `execute` function |
| `toolNames`           | The names of all tools the function can return. Needed with a function only         |
| `maxSteps`            | How many model calls one message may take. 8 by default                             |
| `maxHistory`          | How many earlier messages the model sees. 20 by default, and see [their length](#how-much-of-the-conversation-a-model-reads) |
| `includeFlowData`     | Whether the model sees the props, context and output of the Flows. `true` by default |
| `consequentialEvents` | When the agent may place an order and the like, see below. `'shown'` by default     |
| `settings`            | AI SDK call settings, such as `{ maxOutputTokens: 2000, timeout: 60_000 }`          |

No sampling or reasoning setting is sent unless you set it, because some current models refuse them.

Two options of `createFlowServer` hold for every agent, also one of your own:

| Option             | Meaning                                                                                |
| ------------------ | -------------------------------------------------------------------------------------- |
| `agentTimeoutMs`   | How long the whole answer to one message may take. 5 minutes by default                 |
| `maximumToolCalls` | How many tools it may call for one message, its own included. 50 by default. A further call is not carried out and answers `RATE_LIMITED`, and `onError` hears of it once for that message |

### Tools that know who is asking

An AI SDK tool gets the input the model wrote, and nothing about the user. Give `tools` a function when a tool
answers for one user, such as with their earlier orders. It is called for each message with the `session` and
the `threadId`:

<!-- sample setup
import type { LanguageModel } from 'ai'
declare const model: LanguageModel
declare function findOrders(userId: string | undefined): Promise<{ id: string; drink: string }[]>
-->

```ts
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool } from 'ai'
import * as z from 'zod'

export const agent = aiSdkAgent({
  model,
  toolNames: ['find_orders'],
  tools: ({ session }) => ({
    find_orders: tool({
      description: 'Find the earlier orders of the user',
      inputSchema: z.object({}),
      execute: () => findOrders(session.userId),
    }),
  }),
})
```

**Never take a user id from the input of a tool.** The model writes it, and text in a message or a Flow can make
it write another one.

`toolNames` lets the server find a name that is taken when it starts. A tool that the function returns without
its name in the list fails the message, and `onError` gets the reason.

The server reads `consequentialEvents` and `includeFlowData` from the agent it was given. When you put an
`aiSdkAgent` inside an agent of your own, set them on the outer one. If the inner one was given another value,
every message fails and `onError` says which setting it is.

### What the agent can do

The server makes the tools for each message, for this user and this thread:

- one for each Flow the user may start, by its name with underscores, such as `order_place`
- `send_event`, for an event of a Flow that is open
- `dismiss_flow`, which closes one
- `ask_clarification`, which asks a question with buttons and ends the turn

What a model asks for goes through the same checks as what a client sends: the schemas, the user's
permissions and the state machine. A refusal goes back to the model as the result of that call, so it can
correct its input or tell the user. When the model itself fails, declines or runs out of steps, the user
reads a plain sentence and `onError` gets the cause. So it is when a message leaves the user with nothing: no
text after the last tool call, no Flow that the agent opened or changed, and no question. A call that
`maximumToolCalls` refuses is a tool call too. A Flow that the agent opened and closed again is nothing, and one
that it closed for the user is something.

The model reads the earlier messages as they were written, without the tool calls behind them. With the
latest message it gets the Flows as they are now, because the user works in them too. They are sent as
JSON, the first three with their props and context, each cut off at 4000 characters. **This sends what is
on the user's screen to the model's provider.** With `includeFlowData: false` the model knows only the titles, states and events.
What your own tools return goes to the model in any case, and to the user's browser as well.

### What only the user does

An event has consequences when it can run a handler:

- its Flow has a handler for it,
- it can end a child Flow, and its parent has a `done.*` handler, or can end by that itself while the Flow above
  it has one, and so on up, or
- it can start a child Flow, in its own Flow or in the next step of a Flow above, and any registered Flow has a
  `done.*` handler. A child can fail to open or take the place of another one, and that is a `done.dismissed`.

Closing a Flow counts in the same way, also when a new modal, sheet or fullscreen Flow takes its place.
The server reads this from the machine, for the state the Flow is in. Where the machine does not show what will
happen, as with a history state or an action that raises an event, the answer is yes.
An agent sends such an event only when `consequentialEvents` allows it:

| Value      | The agent sends an event with consequences                                          |
| ---------- | ----------------------------------------------------------------------------------- |
| `'shown'`  | when the user had the Flow on the screen as it is now, when they wrote              |
| `'never'`  | not at all; the user presses the button                                             |
| `'always'` | whenever the Flow accepts it                                                        |

So with the default, "order a latte and pay" opens the order and stops there, and "yes, confirm" after
that places it. The server checks this, whatever the model was told.

An event that can start a child Flow, or close one whose parent then starts the next, needs more under `'shown'`:
the child can take the place of a modal, sheet or fullscreen Flow that is open or waits. So the user must have seen
each of those that is not free to close, or the agent is refused and told which one it is.

Opening a Flow has no consequences, except when its first state starts a child Flow and any registered Flow has
a `done.*` handler. The agent opens such a Flow only with `'always'`. Otherwise it is told to offer it as an
option of `ask_clarification`, which the user presses. The server writes the label of that option itself, whatever
`consequentialEvents` is: the title of the Flow with its input, such as `Refund, with order number "A1"`,
and the description `This can change something as soon as it opens.` Each entity is named by the `title` of its schema
(`.meta({ title: 'Order number' })`), else by the start of its `description`, else by its key. A question is refused when the input of such an
option does not fit the `entities` of its Flow, or when the label would be longer than 200 characters.

What the user had on the screen is what their client says: a prompt carries the revision of each Flow it
shows, in `forwardedProps.intentflowShownRevisions` over AG-UI and as `shownRevisions` in `flows.prompt`. The
server compares these with the Flow as it is, and for a child Flow with the Flows above it as well. A Flow
that the agent, another tab or a handler has changed since is not the one the user said yes to, so the
agent is told to ask. What the user did right before they wrote is no such change when the prompt names it, in
`forwardedProps.intentflowPendingEventIds` or as `pendingEventIds`, and it did not fail. The React client sends
both by itself. **A client that sends none has shown
nothing, so under `'shown'` the agent can send no event with consequences for it.** With another AG-UI client,
send them, or let the user press the button.

Matchers do not use this rule: a typed "confirm" acts on the Flow as it is when the message arrives.

This covers events of Flows only. Your own tools run without asking anyone, so give an agent tools that
read, and make a Flow of what changes something.

A handler that only reads, such as one that refreshes a status, can be declared so. Its events are then
free to send, unless what the handler raises can end the Flow or start a child with the effect above:

<!-- sample setup
import { defineFlow } from '@intentflow/core'
import { defineEventHandlers } from '@intentflow/server'
import { createMachine } from 'xstate'
import * as z from 'zod'
const trackOrder = defineFlow({
  intentId: 'order.track',
  meta: { title: 'Track Order', description: 'Show where an order is' },
  schema: z.object({ status: z.string() }),
  events: { REFRESH: null },
  machine: createMachine({ initial: 'viewing', states: { viewing: { on: { REFRESH: 'viewing' } } } }) as never,
})
declare function readStatus(): Promise<string>
-->

```ts
defineEventHandlers({
  flow: trackOrder,
  // For all handlers of the Flow
  readOnly: true,
  handlers: { REFRESH: async () => ({ props: { status: await readStatus() } }) },
})
```

`hasConsequences(flows, { snapshot, event, session, threadId })` answers the same question for code of
your own that sends events for a model. Leave `event` out to ask about closing the Flow. The answer holds
for the revision of that snapshot, so send the event with it as `expectedRevision`.
`openingHasConsequences(registry, { intentId })` answers it for opening a Flow. `@intentflow/mcp` uses both.

### An agent of your own

`agent` takes any object with a `run` function, so another SDK or a program can take the place of the AI
SDK. It gets the message, the user's Flows and the tools, and writes its answer in pieces. This is a whole
one, around a function that calls your model once:

```ts
import type { AgentTool, FlowAgent } from '@intentflow/server'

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

- `tools` are plain objects: `name`, `description`, `inputSchema` (JSON Schema) and `execute`, which never
  rejects. They are bound to this user, so an agent cannot reach anyone else's Flows.
- `runTool(name, input, work)` runs a tool of your own and shows the call to the client. List the names in
  `toolNames`, and the server refuses to start when one is taken.
- Pass `signal` on. It is aborted when the user has stopped the answer or left, or the time is up.
- The user can click while your agent works. Each result of `tools` has the Flows as they are by then.
- Throw to end the turn. The user reads the message of a `FlowError`, and a general one for anything else.
- `consequentialEvents` and `includeFlowData` are properties of the agent and work as above. The turn has the
  values that the server applies.
- `messages` has all earlier messages the client sent, at any length. Pass on only as many as you want to pay for.

An agent can also act through a connection of its own, such as an MCP client that a program brings along.
While it answers, the Flows it changes in the thread that way are part of the answer, as long as both
connections use the same Flow server object. What the user does meanwhile is shown too, but is no answer: the
AG-UI endpoint and the view of `@intentflow/mcp` mark it with `byUser: true`. Do the same when an endpoint of
your own calls `flows.invoke`, `send` or `dismiss` for a click.

## A2UI

`@intentflow/server/a2ui` publishes Flows to a host that renders [A2UI](https://a2ui.org) v1.0, such as a
CopilotKit app. `flowsToA2uiCatalog(registry, catalogId)` is the catalog, with one component for each
Flow: `order.place` becomes `OrderPlace`. `flowSnapshotToA2ui(snapshot, catalogId)` is an instance as a
surface.

It has a limit: it only helps a host that has registered your own Flow components under those names. A
host that knows nothing but A2UI's basic catalog renders none of them. A surface carries the props, state
and context. The display mode, the accepted events and the follow-up have no place in A2UI.

`createAgentHandler` and `runAgent` do not speak A2UI either: an action posted to them runs the last
user message again. So translate the action before the run, and each snapshot after it. This uses the types of `@ag-ui/core`,
which you have to install yourself (`npm install @ag-ui/core`):

```ts
import { EventType, type RunAgentInput } from '@ag-ui/core'
import {
  CLIENT_MESSAGE_KEY,
  FLOW_ACTIVITY_TYPE,
  type FlowSnapshot,
  type Session,
} from '@intentflow/core'
import { runAgent, type AgUiEvent, type FlowServer } from '@intentflow/server'
import {
  A2UI_ACTION_NAME,
  A2UI_ACTIVITY_TYPE,
  a2uiActionToClientMessage,
  flowSnapshotToA2ui,
} from '@intentflow/server/a2ui'

/** Runs the agent for an A2UI host: its clicks reach the Flow, and each snapshot comes as a surface too */
export async function* runA2uiAgent(
  flows: FlowServer,
  input: RunAgentInput,
  session: Session,
  catalogId: string,
): AsyncGenerator<AgUiEvent> {
  const action = input.forwardedProps?.a2uiAction?.userAction
  const forwardedProps =
    action?.name === A2UI_ACTION_NAME
      ? { ...input.forwardedProps, [CLIENT_MESSAGE_KEY]: a2uiActionToClientMessage(action) }
      : input.forwardedProps

  for await (const event of runAgent(flows, { ...input, forwardedProps }, session)) {
    yield event
    if (event.type === EventType.ACTIVITY_SNAPSHOT && event.activityType === FLOW_ACTIVITY_TYPE) {
      yield {
        ...event,
        // The Flow's own activity already has the instanceId
        messageId: `${A2UI_ACTIVITY_TYPE}-${event.messageId}`,
        activityType: A2UI_ACTIVITY_TYPE,
        content: { ...flowSnapshotToA2ui(event.content as FlowSnapshot, catalogId) },
      }
    }
  }
}
```

A component sends an event as an action named `intentflow.event` (`A2UI_ACTION_NAME`), with the context
`{ event, payload, eventId }`. Only `event` is required. Without an `eventId`, the same event from the
same component at the same time counts as one, so give each its own where a user may repeat it quickly.
An action does not say which revision was on the screen, so it is applied to the Flow as it is.
