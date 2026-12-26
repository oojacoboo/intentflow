---
layout: home
title: 'IntentFlow: Your App’s Own Screens, Opened by Asking'
titleTemplate: false
description: A framework that finds the intent a message asks for and opens its Flow, a screen of your own application that the server fills and controls.
pageClass: home-page
markdownStyles: false
---

<div class="website">

<section class="hero">
<div>

<h1>Your App’s Own Screens, Opened by Asking</h1>

<p class="lede">
An intent is one thing people can ask your application for. IntentFlow finds the one a message asks for
and opens its Flow: a typed screen with a state machine, which the server fills with data and controls.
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

<figure class="exchange" role="img" aria-label="Someone writes: I would like two lattes. The server finds the intent order.place and opens its Flow with a latte, a quantity of 2 and a total of 9 dollars. The application's own order component shows it, with a Place Order button, in the state review.">
<div class="station">
<p class="station-name">Someone writes</p>
<p class="bubble">I would like two lattes</p>
</div>
<div class="station">
<p class="station-name">The server finds the intent and fills its Flow</p>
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

<h2>Define, Serve, Render</h2>

<p>
<strong>The Flow</strong> is the screen that answers an intent. It says what can be read from the request,
what the screen shows, and which events are possible in each state.
</p>
<p>
<strong>The server</strong> defines the intent with <code>defineIntent</code>: how people ask for it, in
examples and keywords. It turns the request into complete data, runs the state machine and does the
work. Swap the keyword matcher for a language model, or for <a href="/docs/guides/agents">an agent</a> that
answers in several steps.
</p>
<p>
<strong>The component</strong> is ordinary React. It reads the Flow through hooks and sends events back.
</p>

</div>
<div class="vp-doc">

<!-- sample file shop.ts
// Stands in for your own database and payment provider
export const drinks = { latte: { name: 'Latte', price: 4.5 }, mocha: { name: 'Mocha', price: 5 } }
export const payments = {
  charge: async (_payment: { amount: number; idempotencyKey: string }) => ({ id: 'order-1042' }),
}
-->

::: code-group

```ts [flow.ts]
import { defineFlow, type EventUnion } from '@intentflow/core'
import { assign, setup } from 'xstate'
import * as z from 'zod'

const events = { CONFIRM: null, CANCEL: null }
// Only the server can raise these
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

```ts [server.ts]
import {
  createAgentHandler,
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/server'
import { orderFlow } from './flow.ts'
import { drinks, payments } from './shop.ts'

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
        hydrate: ({ entities: { drink, quantity = 1 } }) => {
          const { name, price } = drinks[drink]
          return { drink: name, quantity, total: price * quantity }
        },
      }),
      // Runs after the state machine accepted the event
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

/** (request: Request) => Promise<Response>, for any runtime with fetch-style handlers */
export const handler = createAgentHandler(createFlowServer({ registry }))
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
<h2>The Server Owns the State</h2>
<p>
A client can only ask for the events a Flow declares. The server checks each one against the state
machine and the person’s permissions, runs your handler, and answers with the whole new state.
</p>
</div>
<div>
<h2>The User Places the Order</h2>
<p>
An agent can open an order and change it. Unless you allow more, it cannot place one that the user has not
had in front of them, whatever the model was told: the server refuses.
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
Flows travel over <a href="https://docs.ag-ui.com">AG-UI</a>, so other AG-UI clients can talk to the
server. MCP Apps bring them into a chat host, and an optional adapter offers them to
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
<li>The example in Chromium, Firefox and WebKit, on keywords and on a scripted model</li>
<li>The MCP server, with the official SDK and a small host page of our own</li>
</ul>
</div>
<div>
<h3>Not Tested Yet</h3>
<ul>
<li>A live model, in a matcher or in the agent; the tests use prepared answers</li>
<li>Claude Code with a subscription behind the example’s web page; the tests use a stand-in</li>
<li>A real MCP host, such as Claude or ChatGPT</li>
<li>The server on a runtime other than Node, such as Bun or Deno</li>
<li>Safari on a Mac or a phone; the tests use its engine on Linux</li>
<li>React Native on a device</li>
<li>More than one server process</li>
</ul>
</div>
</section>

</div>
