# IntentFlow

Someone writes "Order two lattes", and your application opens its own order screen with two lattes in it.

IntentFlow is a TypeScript framework for that. An **intent** is one thing people can ask your application for, such
as `order.place`. A **Flow** is the screen that answers it: typed, and with a state machine. Keywords, a language
model or an agent in several steps finds the intent that a message asks for. Your page, app or MCP server opens its Flow
with what your API says, and your own React component renders it. The Flow lives there, and your API decides what may
happen, as it does today. A model can choose an intent and say what the user asked for. It cannot make up a screen or a
price, and unless you allow it, it cannot place an order that the user has not seen.

[Getting started](docs/getting-started.md) · [Documentation](docs/README.md) ·
[Example app](examples/coffee-shop/README.md)

## An Intent

You describe an intent by how people ask for it. Its name, `order.place`, is in the Flow below. This is `order-intent.ts`:

```ts [order-intent.ts]
import { defineIntent } from '@intentflow/core/runtime'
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

const events = { CONFIRM: null, CANCEL: null } // What the component may send
const internalEvents = { SUCCESS: z.object({ orderId: z.string() }) } // What only a handler can raise

export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order one kind of drink for pickup' },
  // What can be read from the request
  entities: z.object({ drink: z.enum(['latte', 'mocha']), quantity: z.int().min(1).optional() }),
  // What the component shows, filled in from your API. Money is in cents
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

[Getting Started](docs/getting-started.md) adds the calls of your API, which look up the price and place the order, and ends
with a running app.

## How It Works

1. Someone writes a message. A matcher finds the intent it asks for, `order.place`, and reads the
   **entities** from the message, such as `{ drink: 'latte', quantity: 2 }`. An [agent](docs/guides/agents.md) in its
   place does this too, and can also answer questions, use your own tools and change what is open.
2. The Flow of that intent opens: your **hydrator** calls your API and turns the entities into complete **props**, and the
   state machine starts.
3. The component for `order.place` renders it.
4. A press sends an event to the state machine. Most of them only change the screen, and make no request. For one that does
   something, your **handler** calls your API, and its answer moves the Flow on.

All of this runs in the client: the page, the app, or an MCP server. **The client holds the Flow, and your API decides.** It
checks prices, stock and permissions for every request, because [a Flow protects nothing](docs/guides/your-api.md). When a
model answers, one route of your server asks it, with your key. That route stores nothing.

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

- **In your own agent.** `make start` starts an MCP server, and you add it to your agent by hand. For Claude Code that is
  `claude mcp add --transport http coffee-shop http://localhost:4102/mcp`, and there is
  [an entry for each of the others](examples/coffee-shop/README.md#connect-your-agent), such as Claude Desktop, Codex, the
  ChatGPT desktop app, Cursor and Visual Studio Code. Then ask it for a large latte. Claude and ChatGPT on the web call from
  the internet and cannot reach your computer.
- **In the browser.** `make start` prints the address of the shop, <http://localhost:4100>, and starts the MCP server
  as well. You choose what answers there: a Claude or OpenAI model with your API key, Claude Code with your own
  subscription (experimental, for your own use), or keywords, which need no account.

The same shop is also a [React Native app](examples/coffee-shop-native/README.md) for Expo Go, with `make start-native` beside
`make start`. It has run in the iPhone simulator with keywords, and not on a device.

`make configure` asks again. `make stop` stops everything, and `make help` lists the other commands, such as `make check`
for types, lint and unit tests, and `make test-e2e` for the example in a browser.

## Packages

| Package | What it is for |
| --- | --- |
| [`@intentflow/core`](packages/core/README.md) | `defineFlow`, and in `./runtime` what holds and runs Flows: `defineIntent`, the registry, hydrators, handlers, matchers and the client |
| [`@intentflow/react`](packages/react/README.md) | The hooks and the components that render Flows, and the way to an endpoint for a model |
| [`@intentflow/ui`](packages/ui/README.md) | Optional: a few accessible primitives, a theme, and modals and sheets |
| [`@intentflow/server`](packages/server/README.md) | Optional: the endpoint that asks a model, and the agent loop on the AI SDK |
| [`@intentflow/mcp`](packages/mcp/README.md) | Optional: your Flows as tools and components in an MCP host |

They are ES modules for React 19, Zod 4 and XState 5. `server` and `mcp` use nothing from Node, so they are meant for any
runtime that has `Request` and `Response`. They have been run in Node only.

## How It Compares

These are the widely used projects that a screen like this could be built with. CopilotKit, Agent-Native and the AI SDK
are libraries for an application. AG-UI, MCP Apps and A2UI are protocols: a "No" under one of them means that it leaves
this to whoever builds on it, which is what IntentFlow does on AG-UI and MCP Apps. The first six rows are what a Flow is
and does, and the last four are where one definition of it renders.

| | IntentFlow | [CopilotKit](https://github.com/CopilotKit/CopilotKit) | [Agent-Native](https://www.agent-native.com) | [AI SDK](https://ai-sdk.dev) | [AG-UI](https://docs.ag-ui.com) | [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) | [A2UI](https://github.com/a2ui-project/a2ui) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Finds what a sentence asks for without a model | Yes | No | No | No | No | No | No |
| Opens a screen only above a confidence limit you set, and asks when part of a request has no place in it | Yes | No | A score helper, no limit | For model fallback only | No | No | For layouts, experimental |
| A screen declares its states, and the events each one takes | Yes | No | A helper, not for screens | No | No | No | No |
| Draws your own components | Yes | Yes | Yes | Yes | The client decides | Yes, as a page | Inside a JSON layout |
| What a screen shows comes from your API, not from the model | Yes | Opt-in | Mostly | Partly | No | Partly | Opt-in |
| Keeps a model from an action with consequences | By default | Opt-in approval | Opt-in approval | Opt-in approval | Opt-in interrupt | Opt-in, or the host asks | Rules for hosts |
| Renders in your own web app | Yes | Yes | Yes | Yes | Events only | If you build a host | Yes |
| Renders in React Native, with native components | Yes, not yet on a device | Yes | Its own widgets only | Yes | Events only | No | Community renderer |
| Renders inside Claude, ChatGPT and other MCP hosts | Yes, one card in Claude so far | No | Yes | No | No | Yes | You bundle the renderer |
| Becomes text where a host shows no UI | Yes | Chat channels only | Yes | In a terminal | Interrupts only | You write the text | You write the text |

"By default" stands for two rules, which the client enforces. [On a page](docs/guides/agents.md#who-may-press-what), an
event with consequences that a model or a matcher chose goes through only when the Flow is as the user saw it when they
wrote. In an [MCP host](docs/guides/mcp-integration.md#who-confirms), the user is asked for a yes first. The confidence
limit and what happens to a request that does not fit are in
[When a Request Does Not Fit](docs/guides/ai-orchestration.md#when-a-request-does-not-fit).

A Flow lives in the client, so it protects nothing by itself. [Your API](docs/guides/your-api.md) decides what is allowed
and what it costs, as it does for any page or app.

[mcp-use](https://github.com/mcp-use/mcp-use) and other frameworks for MCP Apps answer much as the MCP Apps column does.

The other projects have what IntentFlow does not have yet: releases on npm, people who use them, and runs in real hosts
and on devices. CopilotKit and A2UI also draw in frameworks other than React. The cells were read from each project's
documentation on 2026-12-26, and these projects change every month.

## How It Relates to Other Protocols

- **[AG-UI](https://docs.ag-ui.com)** is how the page asks an endpoint for the answer of a model. The Flows are
  tools of the page there, so an AG-UI agent that you already have can open them.
- **[MCP Apps](https://github.com/modelcontextprotocol/ext-apps)** let an MCP host show a page from a server.
  `@intentflow/mcp` uses them to render your components inside the host. A host without them gets each Flow as
  text.
- **[A2UI](https://github.com/a2ui-project/a2ui)** describes a screen as JSON for a host to draw. IntentFlow
  does not need it: your components are code you wrote. An optional adapter, `@intentflow/core/a2ui`, offers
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
- a real MCP host, such as Claude or ChatGPT, past an order that was placed, tracked and cancelled in the cards of the Claude desktop
  app, and a few that Claude Code opened and changed; Codex accepts the command that connects it, and nobody has placed an order
  through either of these two yet
- Safari itself, on a Mac or a phone; the tests use its engine on Linux
- React Native on a device, and on Android; the [app](examples/coffee-shop-native/README.md) ran in the iPhone simulator with keywords,
  is tested in Node and is bundled for iOS and Android
- a screen reader
- Deno, Bun, Cloudflare Workers and other runtimes besides Node

What was left out of this version on purpose is in [Deferred](docs/reference/deferred.md).

## Documentation

- [Getting Started](docs/getting-started.md): from an empty folder to a Flow in your own app
- [Philosophy](docs/philosophy.md): why Flows, and why the model may only choose
- [Concepts](docs/README.md#concepts): intents, Flows, state and events, the registry, rendering
- [Your API](docs/guides/your-api.md): what it has to check and do, now that a Flow protects nothing
- [Guides](docs/README.md#guides): building Flows, models, agents, MCP, testing, native apps, deployment
- [Protocol](docs/README.md#protocol): the snapshot of a Flow, errors, and the request to an endpoint that asks a model

Questions and bug reports are welcome in the [issues](https://github.com/oojacoboo/intentflow/issues).

## License

[MIT](LICENSE)
