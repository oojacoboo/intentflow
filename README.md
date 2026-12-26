# IntentFlow

Someone writes "Order two lattes", and your application opens its own order screen with two lattes in it.

IntentFlow is a TypeScript framework for that. An **intent** is one thing people can ask your application for, such
as `order.place`. A **Flow** is the screen that answers it: typed, and with a state machine. Keywords, a language
model or an agent in several steps finds the intent that a message asks for. Your server opens its Flow, fills it with
data and controls what happens next, and your own React component renders it. A model can choose an intent and say what
the user asked for. It cannot make up a screen or a price, and unless you allow it, it cannot place an order that the
user has not seen.

[Getting started](docs/getting-started.md) · [Documentation](docs/README.md) ·
[Example app](examples/coffee-shop/README.md)

## An Intent

You describe an intent by how people ask for it. Its name, `order.place`, is in the Flow below. This is `order.server.ts`:

```ts [order.server.ts]
import { defineIntent } from '@intentflow/server'
import { placeOrderFlow } from './order.ts'

export const placeOrderIntent = defineIntent({
  flow: placeOrderFlow,
  examples: ['Order two lattes', 'I would like a mocha'],
  keywords: ['order', 'latte', 'mocha'],
})
```

## Its Flow

`order.ts` says what the Flow takes and shows, and what can happen in it:

```ts [order.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const events = { CONFIRM: null, CANCEL: null } // What the browser may send
const internalEvents = { SUCCESS: z.object({ orderId: z.string() }) } // What only the server can raise

export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order one kind of drink for pickup' },
  // What can be read from the request
  entities: z.object({ drink: z.enum(['latte', 'mocha']), quantity: z.int().min(1).optional() }),
  // What the component shows, which your server fills in. Money is in cents
  schema: z.object({ drink: z.string(), quantity: z.int(), total: z.int() }),
  events,
  internalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { orderId: null },
    initial: 'reviewing',
    states: {
      reviewing: { on: { CONFIRM: 'processing', CANCEL: 'cancelled' } },
      processing: {
        on: { SUCCESS: { target: 'confirmed', actions: assign({ orderId: ({ event }) => event.orderId }) } },
      },
      confirmed: { type: 'final' },
      cancelled: { type: 'final' },
    },
  }),
})
```

The component is ordinary React. The hooks take their types from the definition:

```tsx
import { useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import type { placeOrderFlow } from './order.ts'

export function PlaceOrder() {
  const { drink, quantity, total } = useFlowProps<typeof placeOrderFlow>()
  const { context, matches, can } = useFlowState<typeof placeOrderFlow>()
  const dispatch = useFlowDispatch<typeof placeOrderFlow>()

  if (matches('confirmed')) return <p>Order {context.orderId} is being made.</p>
  return (
    <button disabled={!can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
      Order {quantity} × {drink} for ${(total / 100).toFixed(2)}
    </button>
  )
}
```

[Getting Started](docs/getting-started.md) adds the rest of the server half, which looks up the price and takes
the payment, and ends with a running app.

## How It Works

1. A message reaches your Flow server. A matcher finds the intent it asks for, `order.place`, and reads the
   **entities** from the message, such as `{ drink: 'latte', quantity: 2 }`. An [agent](docs/guides/agents.md) in its
   place does this too, and can also answer questions, use your own tools and change what is open.
2. The server opens the Flow of that intent: your **hydrator** turns the entities into complete **props** from your
   own data, the state machine starts, and a snapshot of the Flow goes to the client.
3. The client looks up the component for `order.place` and renders it.
4. A click sends an event. The server checks that the Flow declares it, that the state machine takes it now
   and that this user may do it. Then it runs your **handler** and sends the next snapshot.

The server owns the state, so a client only ever asks for changes.

## Try It Here

You need Docker and `make`, and nothing else: Node and all dependencies stay in containers. Docker means Engine 25 or
later with Compose 2.24 or later, which a current Docker Desktop has.

```sh
git clone https://github.com/oojacoboo/intentflow.git
cd intentflow
make init     # once: builds the image, installs the dependencies and asks how to use the example
make start    # starts it, and prints what to do next
```

`make init` asks where you want to try the [coffee shop example](examples/coffee-shop/README.md):

- **In your own agent.** `make start` starts an MCP server and prints how to connect Claude Code, Codex, Claude Desktop or
  another agent to it. For Claude Code it is
  `claude mcp add --transport http coffee-shop http://localhost:4102/mcp`. Then ask it for a large latte.
- **In the browser.** `make start` prints the address of the shop, <http://localhost:4100>, and starts the MCP server
  as well. You choose what answers there: a Claude or OpenAI model with your API key, Claude Code with your own
  subscription (experimental, for your own use), or keywords, which need no account.

`make configure` asks again. `make stop` stops everything, and `make help` lists the other commands, such as `make check`
for types, lint and unit tests, and `make test-e2e` for the example in a browser.

## Packages

| Package | What it is for |
| --- | --- |
| [`@intentflow/core`](packages/core/README.md) | `defineFlow`, the state machine runtime and the wire protocol |
| [`@intentflow/server`](packages/server/README.md) | `defineIntent`, the registry, hydrators, handlers, matchers, the agent loop and the endpoint |
| [`@intentflow/react`](packages/react/README.md) | The client, the hooks and the components that render Flows |
| [`@intentflow/ui`](packages/ui/README.md) | Optional: a few accessible primitives, a theme, and modals and sheets |
| [`@intentflow/mcp`](packages/mcp/README.md) | Optional: your Flows as tools and components in an MCP host |

They are ES modules for React 19, Zod 4 and XState 5. The server uses nothing from Node, so it is meant for any
runtime that has `Request` and `Response`. It has been run in Node only.

## How It Relates to Other Protocols

- **[AG-UI](https://docs.ag-ui.com)** carries everything between client and server. A Flow is an AG-UI
  activity, so any AG-UI client can receive one. IntentFlow adds what the activity holds, and the rules by
  which it changes.
- **[MCP Apps](https://github.com/modelcontextprotocol/ext-apps)** let an MCP host show a page from a server.
  `@intentflow/mcp` uses them to render your components inside the host. A host without them gets each Flow as
  text.
- **[A2UI](https://github.com/a2ui-project/a2ui)** describes a screen as JSON for a host to draw. IntentFlow
  does not need it: your components are code you wrote. An optional adapter, `@intentflow/server/a2ui`, offers
  your Flows to an A2UI host that has registered those components.

## Status

This is v0.1.0. The API can still change, and the packages are not on npm yet; [Getting
Started](docs/getting-started.md#1-install-the-packages) shows how to install them from this repo.

The website, <https://intentflow.ing>, will have a home page and this documentation, and is not online yet. Until it is,
`make build-site` and then `make preview-site` serve it on <http://localhost:4103>. The coffee shop is not part of the
website: it runs on your own computer, as [above](#try-it-here).

Every package has unit and integration tests, and the example app is tested in Chromium, Firefox and WebKit, on
keywords, on a scripted model, and in a small MCP host page of our own. These have not been tried:

- a live model, in a matcher or in the agent (the tests use mocks and prepared answers)
- Claude Code with a subscription as what answers in the browser (the tests use a stand-in for it)
- a real MCP host, such as Claude or ChatGPT; Claude Code and Codex accept the commands that connect them, and nobody has
  ordered through them yet
- Safari itself, on a Mac or a phone; the tests use its engine on Linux
- React Native on a device
- more than one server process (two Flow servers with one store, in one process, are tested)
- Deno, Bun, Cloudflare Workers and other runtimes besides Node

What was left out of this version on purpose is in [Deferred](docs/reference/deferred.md).

## Documentation

- [Getting Started](docs/getting-started.md): from an empty folder to a Flow in your own app
- [Philosophy](docs/philosophy.md): why Flows, and why the model may only choose
- [Concepts](docs/README.md#concepts): intents, Flows, state and events, the registry, rendering
- [Guides](docs/README.md#guides): building Flows, models, agents, MCP, testing, native apps, deployment
- [Protocol](docs/README.md#protocol): what goes over the wire, for a client or server of your own

Questions and bug reports are welcome in the [issues](https://github.com/oojacoboo/intentflow/issues).

## License

[MIT](LICENSE)
