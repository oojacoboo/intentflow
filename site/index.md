---
layout: home
title: 'IntentFlow: Your App’s Own Screens, Opened by Asking'
titleTemplate: false
description: 'A framework that finds the intent a message asks for and opens its Flow: the steps that get it done, on screens of your own application that run in your page and call your API.'
pageClass: home-page
markdownStyles: false
---

<div class="website">

<section class="hero">
<div class="introduction">

<h1>Your App’s Own Screens, Opened by Asking</h1>

<p class="lede">
An intent is one thing people can ask your application for. IntentFlow finds the one a message asks for
and opens its Flow: the steps that get it done, each a screen of your own, typed and held together by a state
machine. It runs in your page and calls your API. Your own components render it, so a model can choose a Flow but
never write a screen.
</p>

<p class="actions">
<a class="action action-primary" href="#try-it">Run the Example</a>
<a class="action" href="#film">Watch the Film</a>
<a class="action" href="/docs/">Read the Docs</a>
<a class="action" href="https://github.com/oojacoboo/intentflow">GitHub</a>
</p>

<p class="status-line">
Version 0.1, for TypeScript and React. Its API can still change, and the packages are not on npm yet.
</p>

<p class="status-line">
The example is a coffee shop that you order from in your own words. It runs on your computer, with
<code>make init</code> and then <code>make start</code>.
</p>

</div>

<figure class="exchange" role="img" aria-label="Someone writes: I would like two lattes. IntentFlow finds the intent order.place in the page and opens its Flow with a latte, a quantity of 2 and a total of 9 dollars, by the prices of the API. The application's own order component shows it, with a Place Order button, in the state review.">
<p class="step">Someone writes</p>
<p class="bubble">I would like two lattes</p>
<p class="step">The page finds the intent, your API fills its Flow</p>
<dl class="filled">
<dt>Intent</dt><dd>order.place</dd>
<dt>Asked for</dt><dd>drink: latte, quantity: 2</dd>
<dt>Filled in</dt><dd>drink: Latte, total: 9.00</dd>
</dl>
<p class="step">Your component renders it</p>
<div class="screen">
<p class="screen-title">Your Order</p>
<div class="screen-body">
<p class="screen-row"><span>2 × Latte</span><span>$9.00</span></p>
<span class="screen-button">Place Order</span>
</div>
<ol class="states">
<li class="state-current">review</li>
<li>processing</li>
<li>confirmed</li>
</ol>
</div>
</figure>
</section>

<section class="film">
<div class="film-text">

<h2 id="film">Their Words. Your Screens.</h2>

<p id="film-description">
A minute with the coffee shop of the example. One order is said to Siri, then tracked and cancelled in ChatGPT.
Another is typed into a web app and changed by asking, with keywords and no model. Each time, the shop’s own
screen&nbsp;opens.
</p>

</div>
<video controls playsinline preload="none" poster="/promo-poster.webp" width="1920" height="1080" aria-label="The IntentFlow Film" aria-describedby="film-description">
<source src="/promo.mp4" type="video/mp4">
<a href="/promo.mp4">Watch the Film</a>
</video>
</section>

<section class="targets">
<div class="targets-text">

<h2 id="targets">One Flow, Wherever They Ask</h2>

<p>
You define a Flow once: what it needs, its steps, and its calls to your API. What changes from place to place is who
hears the request and who draws the screens.
</p>
<p>
A web page and an MCP host are what IntentFlow is built for. On a phone it runs in React Native, which is experimental,
and the code for the assistant is yours to write.
</p>
<p>
<a href="/docs/targets/">Compare the targets</a>
</p>

</div>
<div class="places">
<article class="place">
<p class="place-kind">React</p>
<h3><a href="/docs/targets/web-apps">Web Apps</a></h3>
<p>
A chat, a search box or a plain button opens the Flow where your users already are. Keywords find the intent in the
page, or a model does, behind one route of your server.
</p>
<dl>
<dt>You write</dt><dd>The Flow, and its React components</dd>
<dt>You ship</dt><dd>Static files, beside your API</dd>
</dl>
</article>
<article class="place">
<p class="place-kind">MCP Apps</p>
<h3><a href="/docs/targets/mcp-hosts">MCP Hosts</a></h3>
<p>
Claude, ChatGPT, Gemini, Grok and others. The host’s own model picks the Flow as a tool, and your components show as
cards in the conversation. A host without cards gets the Flow as text.
</p>
<dl>
<dt>You write</dt><dd>One MCP server and one bundled page, for every host</dd>
<dt>You ship</dt><dd>A public address with a sign&#8209;in, and a listing with each vendor</dd>
</dl>
</article>
<article class="place">
<p class="place-kind">App Intents</p>
<h3><a href="/docs/targets/siri-and-app-intents">Siri</a></h3>
<p>
Somebody says a phrase with your app’s name, and the app opens on the Flow, through an App Intent of yours. The order
is theirs to place.
</p>
<dl>
<dt>You write</dt><dd>The intent in Swift, in a React Native app</dd>
<dt>You ship</dt><dd>A build for the App Store</dd>
</dl>
</article>
<article class="place">
<p class="place-kind">AppFunctions</p>
<h3><a href="/docs/targets/android">Android</a></h3>
<p>
Gemini calls a function of your app through AppFunctions, and the app opens on the Flow. A phone with ChatGPT or Claude
is an MCP host, and needs no code for Android.
</p>
<dl>
<dt>You write</dt><dd>The function in Kotlin, in a React Native app</dd>
<dt>You ship</dt><dd>A release on Google Play, inside Google’s preview</dd>
</dl>
</article>
</div>
</section>

<section class="code">
<div class="code-text">

<h2>Define, Connect, Render</h2>

<p>
<strong>The Flow</strong> is what a person goes through to get an intent done. It says what can be read from the
request, what the screens show, and which events are possible at each step.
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
The definition, the calls to your API and the rule about who may place an order are the same in a page, a card and
an app. A web page and a card in an MCP host share the components too.
<a href="#targets">See where a Flow can open</a>.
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

<section class="example">
<div class="example-text">

<h2 id="example">The Example Is a Coffee Shop</h2>

<p>
Friendly Face takes orders in a chat. You write what you want, and the shop answers with working screens: a menu,
an order with payment, a tracker, and a question before it cancels.
</p>
<p>
The shop itself is an API. It knows what things cost, who ordered what, and whether an order can still be cancelled.
The Flows run in what the customer has in front of them, and call that API like any other client: a web page, a
React Native app, or an agent you already use, through MCP.
</p>

</div>
<dl class="listing">
<dt><code>menu.browse</code></dt>
<dd>The menu. Choose an item, then set its size, extras and quantity.</dd>
<dt><code>order.place</code></dt>
<dd>An order with payment. Change it by asking or with its buttons, add items from the menu, pay, and get a receipt.</dd>
<dt><code>order.track</code></dt>
<dd>A tracker that follows the order until it is ready for pickup, and leads to cancelling it.</dd>
<dt><code>order.cancel</code></dt>
<dd>Asks before it cancels an order, and says why when it is too late.</dd>
</dl>
<div class="try">
<div>
<h3 id="try-it">Try It on Your Computer</h3>
<p>
You need Docker (Engine 25 and Compose 2.24, or later) and Make, and nothing else. <code>make init</code> builds the
image, installs the dependencies and asks where you want the shop: in an agent you have, such as Claude Code or Codex,
or in the browser, with your own model or with keywords, which need no account. <code>make start</code> then prints how
to connect the agent, or the link to open.
</p>
<p>
<code>make configure</code> asks the same questions again when you want another answer, and <code>make stop</code>
stops the shop.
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
</div>
<div class="things">
<div>
<h3>Things to Say</h3>
<ul>
<li>“Two small cappuccinos, please”, then “make it large”, then “confirm”</li>
<li>“A large latte, two croissants and a frappe”. There is no frappe, so the shop asks before it opens anything</li>
<li>“Add a mocha” or “take off the croissants” while the order is open</li>
<li>“Cancel my order” once it is placed</li>
</ul>
</div>
<div>
<h3>Things to Do</h3>
<ul>
<li>Pay with the Mastercard. It is always declined, so you can see a payment fail and try another way</li>
<li>Load the page again in the middle of an order. The conversation and the order are still there</li>
<li>Open Under the Hood. It lists what you did and what came of it: the state of the Flow before and after, and each request with its answer</li>
</ul>
</div>
</div>
</section>

<section class="docs">
<div class="docs-text">

<h2 id="docs">Read the Docs</h2>

<p>
This page is the short version. The documentation goes from an empty folder to a Flow in your own app, and on to
language models, agents, MCP hosts and tests.
</p>

<p class="actions">
<a class="action action-primary" href="/docs/getting-started">Get Started</a>
<a class="action" href="/docs/">All the Docs</a>
</p>

</div>
<dl class="listing">
<dt><a href="/docs/getting-started">Getting Started</a></dt>
<dd>From an empty folder to a Flow in your own app</dd>
<dt><a href="/docs/concepts/flows">Flows</a></dt>
<dd>What a definition holds, and the life of a Flow</dd>
<dt><a href="/docs/guides/building-flows">Building Flows</a></dt>
<dd>A complete Flow, step by step</dd>
<dt><a href="/docs/guides/your-api">Your API</a></dt>
<dd>What it has to check, because a Flow protects nothing</dd>
<dt><a href="/docs/guides/agents">Agents</a></dt>
<dd>A model that takes several steps, and what it may do</dd>
<dt><a href="/docs/guides/mcp-integration">MCP Integration</a></dt>
<dd>Your Flows as tools and components for an MCP host</dd>
<dt><a href="/docs/targets/">Targets</a></dt>
<dd>Web apps, MCP hosts, Siri and Android, and what it takes to ship to each</dd>
</dl>
</section>

</div>
