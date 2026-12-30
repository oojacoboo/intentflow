---
description: Build a small app with IntentFlow. Someone types "Order two lattes", and your own React component opens, filled in and connected to your API.
---

# Getting Started

At the end of this page you have a small app of your own. It has one **intent**, a thing people can ask for, here
ordering a drink, and the **Flow** that answers it: someone types "Order two lattes", and your React component opens
with the drink, the quantity and the price filled in.

You begin with an API, because that is what decides about an order. The page holds the Flow and calls the API like any
other client. Up to that point you need no model, and nothing of IntentFlow runs on a server. After that come an endpoint
that asks a model, and an MCP server, which is one more client of the same API.

To look at a finished app first, run the [coffee shop](../examples/coffee-shop/README.md) on your computer, from a clone of
the repo, with `make init` and `make start`. It can use a model of yours, or open in an agent you already have, such as Claude Code.

You need Node 22.18 or later, which runs TypeScript files directly. Until the packages are on npm you also
need `make` and Docker to build them: Docker Engine 25 or later with Compose 2.24 or later, which a current Docker
Desktop has.

## 1. Install the Packages

IntentFlow is not on npm yet. Build the packages from the repo and pack them into files that npm can install.
The build runs in a container, so nothing but Docker and `make` has to be on your computer:

```sh
git clone https://github.com/oojacoboo/intentflow.git
cd intentflow
make init
make pack
```

`make init` ends with a question about the example app; press Enter through it, as nothing here depends on the answer.
`make pack` writes `dist/intentflow-core-0.1.0.tgz` and one file for each other package. Now make an app
beside the repo and install two of them. Give them to npm in one command, because they depend on each other:

```sh
cd ..
mkdir coffee-counter && cd coffee-counter
npm init --yes
npm pkg set type=module
npm install ../intentflow/dist/intentflow-{core,react}-0.1.0.tgz \
  xstate zod react react-dom hono @hono/node-server
npm install --save-dev typescript vite @vitejs/plugin-react \
  @types/node @types/react @types/react-dom
```

In an app you already have, only the two `npm install` lines matter, without the parts you have. The [package
reference](reference/packages.md) says what each package is for.

## 2. Start With an API

An app that takes orders has an API already, and IntentFlow uses it as it is. This one stands in for yours: it lists the
menu and takes an order. Save it as `api.ts`:

```ts [api.ts]
import { Hono } from 'hono'
import * as z from 'zod'

// Prices are in cents
const menu = {
  latte: { name: 'Latte', price: 475 },
  mocha: { name: 'Mocha', price: 525 },
  chai: { name: 'Masala Chai', price: 450 },
}
const orderInput = z.object({
  drink: z.enum(['latte', 'mocha', 'chai']),
  quantity: z.int().min(1).max(10),
  // What the customer agreed to pay
  total: z.int(),
})

// Stands in for your database: the answer to each key
const answers = new Map<string, { orderId?: string; message?: string }>()

function decide(input: unknown) {
  const { data: order } = orderInput.safeParse(input)
  if (!order) return { message: 'This is not an order we can make.' }
  if (order.total !== menu[order.drink].price * order.quantity) {
    return { message: 'The price has changed. Please order again.' }
  }
  return { orderId: String(1001 + answers.size) }
}

export const api = new Hono()
  .get('/api/menu', (c) => c.json(menu))
  .post('/api/orders', async (c) => {
    const key = c.req.header('idempotency-key')
    if (!key) return c.json({ message: 'An idempotency-key is missing.' }, 400)
    const input: unknown = await c.req.json()
    // The same key again is the same order, so it gets the same answer. Nothing waits between the two lines, or two
    // requests at once would both find none
    const answer = answers.get(key) ?? decide(input)
    answers.set(key, answer)
    return c.json(answer, answer.orderId ? 201 : 409)
  })
```

It works out the price itself and refuses a total that is not right. It gives the same answer to the same key, so an order
that is sent twice is placed once. Those two are what keeps the shop safe, whatever the page does.
[Your API](guides/your-api.md) has the rest of what an API behind a Flow has to check.

Serve it on Node, in `server.ts`:

```ts [server.ts]
import { serve } from '@hono/node-server'
import { api } from './api.ts'

serve({ fetch: api.fetch, port: 4000 }, ({ port }) => {
  console.log(`API on http://localhost:${port}`)
})
```

Start it with `node server.ts` and order something, before there is any user interface:

```sh
curl http://localhost:4000/api/orders \
  --header 'content-type: application/json' --header 'idempotency-key: try-1' \
  --data '{ "drink": "latte", "quantity": 2, "total": 950 }'
```

It answers with `{"orderId":"1001"}`, and with the same number when you send it again.

## 3. Define the Flow

A Flow is what a person goes through to get an intent done, here `order.place`: what can be read from the request, what
the screens show, and a state machine that says which step comes next. Save this as `flows/order.ts`:

```ts [flows/order.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const drink = z.enum(['latte', 'mocha', 'chai'])

// What the user can do; null means no payload
const events = { CONFIRM: null, CANCEL: null }
// What only the Flow's own handler can raise
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order one kind of drink for pickup' },
  // What can be read from the request
  entities: z.object({ drink, quantity: z.int().min(1).max(10).optional() }),
  // What the component shows. Money is in cents
  schema: z.object({ drink, name: z.string(), quantity: z.int(), total: z.int() }),
  events,
  internalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null; failure: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { orderId: null, failure: null },
    initial: 'reviewing',
    states: {
      reviewing: { on: { CONFIRM: 'processing', CANCEL: 'cancelled' } },
      processing: {
        on: {
          SUCCESS: {
            target: 'confirmed',
            actions: assign({ orderId: ({ event }) => event.orderId }),
          },
          FAILURE: {
            target: 'reviewing',
            actions: assign({ failure: ({ event }) => event.message }),
          },
        },
      },
      confirmed: { type: 'final' },
      cancelled: { type: 'final' },
    },
  }),
})
```

## 4. Connect It to the API

Three things join the definition: the **intent** (`defineIntent` says how people ask for it, with example requests and
keywords), the **hydrator** (which turns what they asked for into complete props) and the **handlers** (which do the work
when the state machine has accepted an event). Both functions call your API. Save this as `flows/shop.ts`:

```ts [flows/shop.ts]
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/core/runtime'
import { placeOrderFlow } from './order.ts'

type Menu = Record<string, { name: string; price: number }>

/** The Flows of the shop. A page has the API at its own address; any other client names it */
export function createShop(url = '') {
  return createRegistry({
    name: 'coffee-counter',
    version: '1.0.0',
    flows: [
      {
        flow: placeOrderFlow,
        intent: defineIntent({
          flow: placeOrderFlow,
          examples: ['Order a latte', 'I would like two mochas', 'Can I get a chai?'],
          keywords: ['order', 'latte', 'mocha', 'chai'],
        }),
        hydrator: defineHydrator({
          flow: placeOrderFlow,
          async hydrate({ entities: { drink, quantity = 1 }, signal }) {
            const response = await fetch(`${url}/api/menu`, { signal })
            if (!response.ok) throw new Error(`The menu answered with ${response.status}`)
            const { name, price } = ((await response.json()) as Menu)[drink]!
            return { drink, name, quantity, total: price * quantity }
          },
        }),
        handlers: defineEventHandlers({
          flow: placeOrderFlow,
          handlers: {
            async CONFIRM({ props: { drink, quantity, total }, idempotencyKey, signal }) {
              const response = await fetch(`${url}/api/orders`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
                body: JSON.stringify({ drink, quantity, total }),
                signal,
              })
              if (response.status >= 500) throw new Error('The order was not answered')
              const { orderId, message = 'This was refused.' } = (await response.json()) as {
                orderId?: string
                message?: string
              }
              return { event: orderId ? { type: 'SUCCESS', orderId } : { type: 'FAILURE', message } }
            },
          },
        }),
      },
    ],
  })
}
```

This file is a part of the page, and anyone can read it there. So it holds no secret and no database. That is what your
API is for.

## 5. Render It

The component takes no props. It reads its Flow through hooks, which get their types from the definition. Save
it as `web/place-order.tsx`:

```tsx [web/place-order.tsx]
import { useFlowDispatch, useFlowError, useFlowProps, useFlowState } from '@intentflow/react'
import type { placeOrderFlow } from '../flows/order.ts'

export function PlaceOrder() {
  const { name, quantity, total } = useFlowProps<typeof placeOrderFlow>()
  const { context, matches, can, pending } = useFlowState<typeof placeOrderFlow>()
  const dispatch = useFlowDispatch<typeof placeOrderFlow>()
  const error = useFlowError()

  if (matches('confirmed')) return <p>Order {context.orderId} is being made.</p>
  if (matches('cancelled')) return <p>Nothing was ordered.</p>
  const problem = error?.message ?? context.failure
  return (
    <section>
      <h2>Your Order</h2>
      <p>
        {quantity} × {name}: ${(total / 100).toFixed(2)}
      </p>
      {problem && <p role="alert">{problem}</p>}
      <button disabled={pending || !can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Place Order
      </button>
      <button disabled={pending || !can('CANCEL')} onClick={() => void dispatch('CANCEL')}>
        Cancel
      </button>
    </section>
  )
}
```

`web/client.ts` makes the client, which holds the open Flows and the conversation. `keywordMatcher` finds the intent in a
message by your keywords and examples:

```ts [web/client.ts]
import { keywordMatcher } from '@intentflow/core/runtime'
import { createFlowClient } from '@intentflow/react'
import { createShop } from '../flows/shop.ts'

export const client = createFlowClient({
  registry: createShop(),
  matcher: keywordMatcher(),
  // Keeps the conversation and its Flows over a reload of the page
  storage: sessionStorage,
})
```

`web/main.tsx` says which component renders the Flow of which intent, and draws the conversation. `FlowHost` renders the
Flows that are open:

```tsx [web/main.tsx]
import { createClientRegistry, FlowHost, IntentFlowProvider, useIntentFlow } from '@intentflow/react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { client } from './client.ts'
import { PlaceOrder } from './place-order.tsx'

const components = createClientRegistry({ 'order.place': PlaceOrder })

function Chat() {
  const { messages, isAnswering, clarification, errors, prompt, invoke } = useIntentFlow()
  const [text, setText] = useState('')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setText('')
        void prompt(text)
      }}
    >
      {messages.map((message) => message.role !== 'flow' && <p key={message.id}>{message.text}</p>)}
      {clarification?.options?.map(({ label, intentId, entities, replaces, text: answer }) => (
        <button
          key={label}
          type="button"
          onClick={() =>
            void (intentId ? invoke(intentId, entities, { replaces }) : prompt(answer ?? label))
          }
        >
          {label}
        </button>
      ))}
      {errors[''] && <p role="alert">{errors[''].message}</p>}
      <input aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
      <button disabled={isAnswering}>Send</button>
    </form>
  )
}

createRoot(document.querySelector('#root')!).render(
  <IntentFlowProvider client={client} registry={components}>
    <Chat />
    <FlowHost />
  </IntentFlowProvider>,
)
```

`web/index.html` loads it:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Coffee Counter</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

And `vite.config.ts` serves the page and passes on what is for your API, and `/agent`, which you add further down:

```ts [vite.config.ts]
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:4000', '/agent': 'http://localhost:4000' } },
})
```

For type checking with `npx tsc`, add a `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "es2024",
    "lib": ["es2024", "dom", "dom.iterable"],
    "module": "nodenext",
    "jsx": "react-jsx",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "types": ["node"]
  }
}
```

## 6. Try It

Keep `node server.ts` running, run `npx vite` in a second terminal, and open the address it prints.

| Write | What happens |
| --- | --- |
| "Order two lattes" | The Flow opens with two lattes for $9.50 |
| "confirm" | The same as pressing **Place Order**. The order is placed |
| "I want to order" | `drink` is required, so you are asked which one, with a button for each |
| "don't confirm", with an order open | Nothing is changed. You are asked whether you want to do it now |
| "Tell me a joke" | Nothing matches, so the page says what it can help with |

The keyword matcher compares the message with your `keywords` and `examples`, and reads enum values and numbers into the
entities. It runs in the page, costs nothing and always gives the same answer, which also makes it good for tests.

Reload the page with an order open, and it is still there. Stop the API and press **Place Order**: the Flow goes back to
your order with an error, and the button works again once the API does.

## 7. Add a Model

A language model understands what the keywords miss, and it can answer questions and change what is open. A page cannot
call one by itself, because your key would be in the browser. So the model gets one endpoint, which passes the
conversation on and remembers nothing. The Flows stay in the page.

Install the server package, the AI SDK and a provider:

```sh
npm install ../intentflow/dist/intentflow-{core,react,server}-0.1.0.tgz ai @ai-sdk/anthropic
```

The endpoint is a function from a `Request` to a `Response`, so it fits any server. The whole of `server.ts` is now:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { serve } from '@hono/node-server'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { Hono } from 'hono'
import { api } from './api.ts'

const agent = createAgentHandler(
  aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    instructions: 'You take orders at the counter of a coffee shop. Answer briefly.',
  }),
)
const app = new Hono().route('/', api).post('/agent', (c) => agent(c.req.raw))

serve({ fetch: app.fetch, port: 4000 }, ({ port }) => {
  console.log(`API and endpoint on http://localhost:${port}`)
})
```

In `web/client.ts`, the client gets an `agent` in place of the `matcher`:

<!-- sample file web/model-client.ts -->

```ts
import { agUiAgent, createFlowClient } from '@intentflow/react'
import { createShop } from '../flows/shop.ts'

export const client = createFlowClient({
  registry: createShop(),
  agent: agUiAgent({ url: '/agent' }),
  storage: sessionStorage,
})
```

Start the server with `ANTHROPIC_API_KEY` in its environment. The model gets a tool for each Flow. It names the intent and
fills in the `entities`, the page checks that and opens the Flow, and your hydrator still makes the props. The model cannot
place an order that the user has not seen.

By default the model also reads what the open Flows show; `includeFlowData: false` in the client turns that off. The
endpoint is open to anybody who finds it, and each request costs you money, so give it a sign-in before others use it.
[Agents](guides/agents.md) has the rest, [AI Orchestration](guides/ai-orchestration.md) says when a matcher does better,
and [Deployment](guides/deployment.md#the-endpoint) what to set.

## 8. Add an MCP Server

People who already have an agent, such as Claude Code, can order from there. An MCP server is one more client of your
API: it lists a tool for each Flow, and it keeps no Flow between two calls.

```sh
npm install ../intentflow/dist/intentflow-{core,react,server,mcp}-0.1.0.tgz @modelcontextprotocol/server
```

Save this as `mcp.ts`. The host starts it as a program:

```ts [mcp.ts]
import { createMcpServer } from '@intentflow/mcp'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createShop } from './flows/shop.ts'

// Write nothing to stdout, it carries the protocol
serveStdio(
  createMcpServer({
    registry: createShop('http://localhost:4000'),
    name: 'coffee-counter',
    version: '1.0.0',
    resolveSession: () => ({}),
  }),
)
```

With `node server.ts` running, add it to an agent, such as Claude Code:

```sh
claude mcp add coffee-counter -- node "$PWD/mcp.ts"
```

Without a view the Flows are text there, and the user is asked before an order is placed. [MCP
Integration](guides/mcp-integration.md) shows how a host can draw your React component instead.

## What This App Leaves Out

- **Who is asking.** Your API does not know the customer, and anybody can order. Use the sign-in you have: the page sends
  its cookie or its token with each request, as it would without IntentFlow. See [Your API](guides/your-api.md).
- **What each user may see.** `session` and `permissions` keep a Flow out of the way of those who cannot use it. They
  protect nothing. See [Registry](concepts/registry.md#permissions).
- **Modals, sheets and a theme.** `@intentflow/ui` has them. See [Rendering](concepts/rendering.md).

Next, read [Intents](concepts/intents.md) and [Flows](concepts/flows.md) for the two definitions you wrote here, or
follow [Building Flows](guides/building-flows.md) to write a larger Flow. When it is time to ship,
[Where Your Flows Can Run](targets/README.md) has a page for each target: web apps, MCP hosts, Siri and Android.
