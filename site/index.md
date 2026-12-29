---
layout: home
title: 'IntentFlow: Your App’s Own Screens, Opened by Asking'
titleTemplate: false
description: A framework that finds the intent a message asks for and opens its Flow, a screen of your own application that runs in your page and calls your API.
pageClass: home-page
markdownStyles: false
---

<div class="website">

<section class="hero">
<div>

<h1>Your App’s Own Screens, Opened by Asking</h1>

<p class="lede">
An intent is one thing people can ask your application for. IntentFlow finds the one a message asks for
and opens its Flow: a typed screen with a state machine, which runs in your page and calls your API.
Your own components render it, so a model can choose a screen but never write one.
</p>

<p class="actions">
<a class="action action-primary" href="#try-it">Run the Example</a>
<a class="action" href="/docs/">Read the Docs</a>
<a class="action" href="https://github.com/oojacoboo/intentflow">GitHub</a>
</p>

<p class="status-line">
Version 0.1, for TypeScript and React. <a href="#status">What is tested, and what is not yet</a>
</p>

<p class="status-line">
The example is a coffee shop that you order from in your own words. It runs on your computer, with
<code>make init</code> and then <code>make start</code>.
</p>

</div>

<figure class="exchange" role="img" aria-label="Someone writes: I would like two lattes. IntentFlow finds the intent order.place in the page and opens its Flow with a latte, a quantity of 2 and a total of 9 dollars, by the prices of the API. The application's own order component shows it, with a Place Order button, in the state review.">
<div class="station">
<p class="station-name">Someone writes</p>
<p class="bubble">I would like two lattes</p>
</div>
<div class="station">
<p class="station-name">The page finds the intent, your API fills its Flow</p>
<dl class="filled">
<dt>Intent</dt><dd>order.place</dd>
<dt>Asked for</dt><dd>drink: latte, quantity: 2</dd>
<dt>Filled in</dt><dd>drink: Latte, total: 9.00</dd>
</dl>
</div>
<div class="station station-active">
<p class="station-name">Your component renders it</p>
<div class="screen">
<p class="screen-title">Your Order</p>
<p class="screen-row"><span>2 × Latte</span><span>$9.00</span></p>
<span class="screen-button">Place Order</span>
<ol class="states">
<li class="state-current">review</li>
<li>processing</li>
<li>confirmed</li>
</ol>
</div>
</div>
</figure>
</section>

<section class="code">
<div class="code-text">

<h2>Define, Connect, Render</h2>

<p>
<strong>The Flow</strong> is the screen that answers an intent. It says what can be read from the request,
what the screen shows, and which events are possible in each state.
</p>
<p>
<strong>The client</strong> knows how people ask for the Flow, in examples and keywords, and what to call: your
API for the price, and your API to place the order. It runs in the page. Swap the keyword matcher for a language
model, or for <a href="/docs/guides/agents">an agent</a> that answers in several steps, behind one route of
your server.
</p>
<p>
<strong>The component</strong> is ordinary React. It reads the Flow through hooks and sends events back.
</p>

</div>
<div class="vp-doc">

<!-- sample file api.ts
// Stands in for the requests to your own API
const drinks = { latte: { name: 'Latte', price: 4.5 }, mocha: { name: 'Mocha', price: 5 } }
export const api = {
  getDrink: async (id: 'latte' | 'mocha') => drinks[id],
  placeOrder: async (_order: { drink: string; total: number }, _key: string) => ({ id: '1042' }),
}
-->

::: code-group

```ts [flow.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const events = { CONFIRM: null, CANCEL: null }
// Only a handler can raise these
const internalEvents = { SUCCESS: z.object({ orderId: z.string() }) }

export const orderFlow = defineFlow({
  intentId: 'order.place',
  meta: { title: 'Place Order', description: 'Order a drink for pickup' },
  // What can be read from the request
  entities: z.object({
    drink: z.enum(['latte', 'mocha']),
    quantity: z.int().min(1).max(10).optional(),
  }),
  // What the component shows
  schema: z.object({ drink: z.string(), quantity: z.int(), total: z.number() }),
  events,
  internalEvents,
  machine: setup({
    types: {} as {
      context: { orderId: string | null }
      events: EventUnion<typeof events> | EventUnion<typeof internalEvents>
    },
  }).createMachine({
    context: { orderId: null },
    initial: 'review',
    states: {
      review: { on: { CONFIRM: 'processing', CANCEL: 'cancelled' } },
      processing: {
        on: {
          SUCCESS: {
            target: 'confirmed',
            actions: assign({ orderId: ({ event }) => event.orderId }),
          },
        },
      },
      confirmed: { type: 'final' },
      cancelled: { type: 'final' },
    },
  }),
})
```

```ts [client.ts]
import {
  createFlowClient,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  keywordMatcher,
} from '@intentflow/core/runtime'
import { api } from './api.ts'
import { orderFlow } from './flow.ts'

const registry = createRegistry({
  name: 'coffee-shop',
  version: '1.0.0',
  flows: [
    {
      flow: orderFlow,
      // How people ask for it
      intent: defineIntent({
        flow: orderFlow,
        examples: ['Order a latte', 'I would like two mochas'],
        keywords: ['order', 'latte', 'mocha'],
      }),
      // Turns what was asked for into complete props
      hydrator: defineHydrator({
        flow: orderFlow,
        async hydrate({ entities: { drink, quantity = 1 } }) {
          const { name, price } = await api.getDrink(drink)
          return { drink: name, quantity, total: price * quantity }
        },
      }),
      // Runs after the state machine accepted the event. Your API checks the total
      handlers: defineEventHandlers({
        flow: orderFlow,
        handlers: {
          CONFIRM: async ({ props, idempotencyKey }) => {
            const order = await api.placeOrder(props, idempotencyKey)
            return { event: { type: 'SUCCESS', orderId: order.id } }
          },
        },
      }),
    },
  ],
})

/** Holds the conversation and its Flows, in the page */
export const client = createFlowClient({ registry, matcher: keywordMatcher() })
```

```tsx [place-order.tsx]
import { useFlowDispatch, useFlowError, useFlowProps, useFlowState } from '@intentflow/react'
import type { orderFlow } from './flow.ts'

export function PlaceOrder() {
  const { drink, quantity, total } = useFlowProps<typeof orderFlow>()
  const { context, matches, can, pending } = useFlowState<typeof orderFlow>()
  const dispatch = useFlowDispatch<typeof orderFlow>()
  const error = useFlowError()

  if (matches('confirmed')) return <p>Order {context.orderId} is on its way.</p>
  return (
    <section>
      <h2>Your Order</h2>
      <p>
        {quantity} × {drink}: ${total.toFixed(2)}
      </p>
      {error && <p role="alert">{error.message}</p>}
      <button disabled={pending || !can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Place Order
      </button>
    </section>
  )
}
```

:::

</div>
</section>

<section class="reasons">
<div>
<h2>The API Decides</h2>
<p>
A Flow lives in the page, so it protects nothing by itself. Your API checks prices, stock and permissions, as
it does for any client. An event that only changes the screen makes no request.
</p>
</div>
<div>
<h2>The User Places the Order</h2>
<p>
An agent can open an order and change it. Unless you allow more, it cannot place one that the user has not
had in front of them, whatever the model was told: the page refuses.
</p>
</div>
<div>
<h2>One Definition, Several Places</h2>
<p>
The same Flow and the same components run on the web and inside MCP hosts that support MCP Apps. React
Native is experimental, and nobody has run it on a device yet.
</p>
</div>
<div>
<h2>Built on Open Protocols</h2>
<p>
The page asks a model over <a href="https://docs.ag-ui.com">AG-UI</a>, so an AG-UI agent you have can
answer. MCP Apps bring Flows into a chat host, and an optional adapter offers them to
<a href="https://a2ui.org">A2UI</a> hosts.
</p>
</div>
</section>

<section class="status">
<div>
<h2 id="status">Status</h2>
<p>
This is version 0.1, and its API can still change. The packages are not on npm yet.
</p>
<h3 id="try-it">Try It on Your Computer</h3>
<p>
You need Docker (Engine 25 and Compose 2.24, or later) and Make, and nothing else. <code>make init</code> asks where you want the example: in an agent you
have, such as Claude Code or Codex, or in the browser, with your own model or with keywords. <code>make start</code>
then prints how to connect the agent, or the link to open.
</p>
</div>
<div class="vp-doc">

```sh
git clone https://github.com/oojacoboo/intentflow.git
cd intentflow
make init
make start
```

</div>
<div>
<h3>Tested</h3>
<ul>
<li>Every package, with unit and integration tests</li>
<li>The example in Chromium, Firefox and WebKit, on keywords and with a scripted model</li>
<li>The MCP server, with the official SDK and a small host page of our own</li>
</ul>
</div>
<div>
<h3>Not Tested Yet</h3>
<ul>
<li>A live model, in a matcher or in the agent; the tests use prepared answers</li>
<li>Claude Code with a subscription behind the example’s web page; the tests use a stand-in</li>
<li>A real MCP host, such as Claude or ChatGPT, past one card in the Claude desktop app and a few orders in Claude Code</li>
<li>The endpoint and the MCP server on a runtime other than Node, such as Bun or Deno</li>
<li>Safari on a Mac or a phone; the tests use its engine on Linux</li>
<li>React Native on a device</li>
<li>A screen reader</li>
</ul>
</div>
</section>

</div>
