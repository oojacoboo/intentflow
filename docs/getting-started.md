---
description: Build a small app with IntentFlow. Someone types "Order two lattes", and your own React component opens, filled in by your server.
---

# Getting Started

At the end of this page you have a small app of your own. It has one **intent**, a thing people can ask for, here
ordering a drink, and the **Flow** that answers it: someone types "Order two lattes", and your React component opens
with the drink, the quantity and the price filled in. It is eight short files, and no model is needed.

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
beside the repo and install three of them. Give them to npm in one command, because they depend on each other:

```sh
cd ..
mkdir coffee-counter && cd coffee-counter
npm init --yes
npm pkg set type=module
npm install ../intentflow/dist/intentflow-{core,server,react}-0.1.0.tgz \
  xstate zod react react-dom @hono/node-server
npm install --save-dev typescript vite @vitejs/plugin-react \
  @types/node @types/react @types/react-dom
```

In an app you already have, only the two `npm install` lines matter, without the parts you have. The [package
reference](reference/packages.md) says what each package is for.

## 2. Define the Flow

A Flow is the screen that answers an intent, here `order.place`: what can be read from the request, what the screen
shows, and a state machine that says what can happen next. Save this as `flows/order.ts`:

```ts [flows/order.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

// What the browser may send; null means no payload
const events = { CONFIRM: null, CANCEL: null }
// What only the server can raise
const internalEvents = {
  SUCCESS: z.object({ orderId: z.string() }),
  FAILURE: z.object({ message: z.string() }),
}

export const placeOrderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order one kind of drink for pickup' },
  // What can be read from the request
  entities: z.object({
    drink: z.enum(['latte', 'mocha', 'chai']),
    quantity: z.int().min(1).max(10).optional(),
  }),
  // What the component shows. Money is in cents
  schema: z.object({ drink: z.string(), quantity: z.int(), total: z.int() }),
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

The server and the browser both import this file. It holds no prices and no secrets.

## 3. Register It on the Server

The server adds three things to the definition: the **intent** (`defineIntent` says how people ask for it, with
example requests and keywords), the **hydrator** (which turns what they asked for into complete props) and the
**handlers** (which do the work when the state machine has accepted an event). Save this as `flows/order.server.ts`:

```ts [flows/order.server.ts]
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '@intentflow/server'
import { placeOrderFlow } from './order.ts'

// Stands in for your own database and payment provider
const menu = {
  latte: { name: 'Latte', price: 475 },
  mocha: { name: 'Mocha', price: 525 },
  chai: { name: 'Masala Chai', price: 450 },
}
async function charge(_payment: { amount: number; idempotencyKey: string }) {
  return { isPaid: true, orderId: String(1000 + Math.floor(Math.random() * 1000)) }
}

export const placeOrder: FlowRegistration = {
  flow: placeOrderFlow,
  intent: defineIntent({
    flow: placeOrderFlow,
    examples: ['Order a latte', 'I would like two mochas', 'Can I get a chai?'],
    keywords: ['order', 'latte', 'mocha', 'chai'],
  }),
  hydrator: defineHydrator({
    flow: placeOrderFlow,
    hydrate({ entities: { drink, quantity = 1 } }) {
      const { name, price } = menu[drink]
      return { drink: name, quantity, total: price * quantity }
    },
  }),
  handlers: defineEventHandlers({
    flow: placeOrderFlow,
    handlers: {
      async CONFIRM({ props, idempotencyKey }) {
        const { isPaid, orderId } = await charge({ amount: props.total, idempotencyKey })
        return isPaid
          ? { event: { type: 'SUCCESS', orderId } }
          : { event: { type: 'FAILURE', message: 'Your card was declined.' } }
      },
    },
  }),
}
```

Then put the Flow in a registry and serve it. `createAgentHandler` returns a function from a `Request` to a
`Response`, so it fits any server; here it is Node, in `server.ts`:

```ts [server.ts]
import { serve } from '@hono/node-server'
import { createAgentHandler, createFlowServer, createRegistry } from '@intentflow/server'
import { placeOrder } from './flows/order.server.ts'

const registry = createRegistry({
  name: 'coffee-counter',
  version: '1.0.0',
  flows: [placeOrder],
})
const flows = createFlowServer({ registry })

serve({ fetch: createAgentHandler(flows), port: 4000 }, ({ port }) => {
  console.log(`Flow server on http://localhost:${port}`)
})
```

Start it with `node server.ts` and send it a message, before there is any user interface:

```sh
curl --no-buffer http://localhost:4000 \
  --header 'content-type: application/json' \
  --data '{
    "threadId": "try-1", "runId": "run-1", "state": {}, "tools": [], "context": [],
    "messages": [{ "id": "1", "role": "user", "content": "Order two lattes" }]
  }'
```

The answer is a stream of [AG-UI](https://docs.ag-ui.com) events. One of them carries the Flow, with the props
your hydrator made. Shortened:

```json
{
  "type": "ACTIVITY_SNAPSHOT",
  "activityType": "intentflow.flow",
  "content": {
    "intentId": "order.place",
    "revision": 1,
    "state": "reviewing",
    "events": ["CONFIRM", "CANCEL"],
    "props": { "drink": "Latte", "quantity": 2, "total": 950 }
  }
}
```

## 4. Render It

The component takes no props. It reads its Flow through hooks, which get their types from the definition. Save
it as `web/place-order.tsx`:

```tsx [web/place-order.tsx]
import { useFlowDispatch, useFlowError, useFlowProps, useFlowState } from '@intentflow/react'
import type { placeOrderFlow } from '../flows/order.ts'

export function PlaceOrder() {
  const { drink, quantity, total } = useFlowProps<typeof placeOrderFlow>()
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
        {quantity} × {drink}: ${(total / 100).toFixed(2)}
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

`web/main.tsx` connects a client to the server, says which component renders the Flow of which intent, and draws the
conversation. `FlowHost` renders the Flows that are open:

```tsx [web/main.tsx]
import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useIntentFlow,
} from '@intentflow/react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PlaceOrder } from './place-order.tsx'

const client = createAgUiClient({ url: '/agent' })
const registry = createClientRegistry({ 'order.place': PlaceOrder })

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
      {clarification?.options?.map(({ label, intentId, entities, text: answer = label }) => (
        <button
          key={label}
          type="button"
          onClick={() => void (intentId ? invoke(intentId, entities) : prompt(answer))}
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
  <IntentFlowProvider client={client} registry={registry}>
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

And `vite.config.ts` serves the page and passes `/agent` on to your server:

```ts [vite.config.ts]
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: { proxy: { '/agent': 'http://localhost:4000' } },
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

## 5. Try It

Keep `node server.ts` running, run `npx vite` in a second terminal, and open the address it prints.

| Write | What happens |
| --- | --- |
| "Order two lattes" | The Flow opens with two lattes for $9.50 |
| "confirm" | The same as pressing **Place Order**. The order is placed |
| "I want to order" | `drink` is required, so the server asks which one, with a button for each |
| "don't confirm", with an order open | Nothing is changed. The server asks whether you want to do it now |
| "Tell me a joke" | Nothing matches, so the server says what it can help with |

The server uses `keywordMatcher()` unless you give it another matcher. It compares the message with your
`keywords` and `examples`, and reads enum values and numbers into the entities. It costs nothing and always
gives the same answer, which also makes it good for tests.

## 6. Switch to a Model

A language model understands what the keywords miss. There are two ways to use one: a **matcher** makes one choice for
each message, such as which intent it asks for, and an **agent** answers in several steps. Both need the AI SDK and a
provider:

```sh
npm install ai @ai-sdk/anthropic
```

### A Matcher

This one asks the model only when the keywords are not sure. The whole of `server.ts` is now:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { serve } from '@hono/node-server'
import {
  createAgentHandler,
  createFlowServer,
  createRegistry,
  hybridMatcher,
  keywordMatcher,
} from '@intentflow/server'
import { llmMatcher } from '@intentflow/server/ai-sdk'
import { placeOrder } from './flows/order.server.ts'

const registry = createRegistry({
  name: 'coffee-counter',
  version: '1.0.0',
  flows: [placeOrder],
})
const flows = createFlowServer({
  registry,
  matcher: hybridMatcher({
    fast: keywordMatcher(),
    slow: llmMatcher({
      model: anthropic('claude-haiku-5-5'),
      instructions: 'You take orders at the counter of a coffee shop. Answer briefly.',
    }),
  }),
})

serve({ fetch: createAgentHandler(flows), port: 4000 }, ({ port }) => {
  console.log(`Flow server on http://localhost:${port}`)
})
```

Start the server with `ANTHROPIC_API_KEY` in its environment. Nothing else changes: the model picks an intent and
fills in `entities`, and your hydrator still makes the props. By default the model also reads what the open
Flow shows; `includeActiveFlowData: false` turns that off.

### An Agent

An agent also answers questions, changes what is open, and uses tools of your own. Replace the `matcher` in `server.ts`
with an `agent`:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/server'
declare const registry: FlowRegistry
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'

const flows = createFlowServer({
  registry,
  agent: aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    instructions: 'You take orders at the counter of a coffee shop. Answer briefly.',
  }),
})
```

It takes one or more model calls for each message, and works without the keywords. It cannot place an order that the user
has not seen. [Agents](guides/agents.md) has the rest, and [Deployment](guides/deployment.md#an-agent-in-production) what
to set before others use it.

The tests of both use mocked models and prepared provider responses. Neither has been run against a live model yet.

## What This App Leaves Out

- **Who is asking.** Without `resolveSession` every request is anonymous. Pass it to `createAgentHandler`, and
  set `permissions` on the Flows that need them. See [Registry](concepts/registry.md#permissions).
- **Storage.** Open Flows are kept in the memory of the server process. See
  [Deployment](guides/deployment.md).
- **Reloads.** The client starts a new thread on each page load. Keep `client.threadId` and pass it back as
  `threadId`, and the open Flows return. See [State and
  Events](concepts/state-and-events.md#reloads-and-lost-connections).
- **Modals, sheets and a theme.** `@intentflow/ui` has them. See [Rendering](concepts/rendering.md).

Next, read [Intents](concepts/intents.md) and [Flows](concepts/flows.md) for the two definitions you wrote here, or
follow [Building Flows](guides/building-flows.md) to write a larger Flow.
