# MCP Integration

`@intentflow/mcp` offers the Flows you already have to an [MCP](https://modelcontextprotocol.io) host, such as Claude or
ChatGPT. Each Flow becomes a tool. A host with
[MCP Apps](https://github.com/modelcontextprotocol/ext-apps) shows your own component in the conversation, and
any other host gets the Flow as text. The definitions, the hydrators and the handlers stay as they are.

**The MCP server is one more client of your API**, like the page and the app. It calls your API for the user who asks, and
it keeps no Flow between two calls. There is no matcher and no [agent](agents.md) here: the host's own model picks the
tools, and it is the host that pays for it.

| What | Who has it |
|---|---|
| The conversation and the model | The host |
| The open Flow, and what the user pressed | The card that shows it, which is called a view |
| Hydrators, handlers, and the token for your API | The MCP server |
| Orders, prices, permissions | Your API |

**No real host has run this yet.** The server was tested with the official MCP SDK as the client, over HTTP
and stdio, and the view in the engines of Chrome, Firefox and Safari, inside a small host page built on the official
`AppBridge`. It has not been tried in Claude, ChatGPT or any other product. Where this page says what a host does, that
comes from the specification or from the vendor's documentation.

## Installing

The packages are not on npm yet; [Getting Started](../getting-started.md#1-install-the-packages) packs them from the
repo. In the folder of an app that lies beside it:

```sh
npm install ../intentflow/dist/intentflow-{core,server,react,ui,mcp}-0.1.0.tgz \
  @modelcontextprotocol/server @modelcontextprotocol/node
npm install --save-dev vite @vitejs/plugin-react vite-plugin-singlefile
```

`@modelcontextprotocol/node` is for HTTP on Node, and the second line for [the view](#the-view).

## A Server

`createMcpServer` takes your registry and returns a factory, which the MCP SDK calls for each connection or request. Save
this as `mcp/server.ts`. `createShopRegistry` stands for the function that makes your registry with a client of your API, as
[Building Flows](building-flows.md) has one. The page that it reads is made under [The View](#the-view), and the server does
not start before that is built:

<!-- sample file flows/registry.ts
import { createShopFlows } from 'repo/examples/coffee-shop/flows/registry.ts'
import { createShopClient } from 'repo/examples/coffee-shop/shop/client.ts'
export const createShopRegistry = (options: { url: string; token: string }) =>
  createShopFlows(createShopClient({ url: options.url, customerId: options.token }))
-->

```ts [mcp/server.ts]
import { readFile } from 'node:fs/promises'
import { createMcpServer, type McpCaller } from '@intentflow/mcp'
import { createShopRegistry } from '../flows/registry.ts'

export interface Customer {
  userId: string
  /** A token of your API for this user */
  apiToken: string
}

const url = 'https://shop.example.com'
const html = await readFile(new URL('../dist/view/index.html', import.meta.url), 'utf8')

export const createShopMcp = (findCustomer: (caller: McpCaller) => Customer) =>
  createMcpServer({
    // Made for each request, so that a handler calls the API as the user who asks
    registry: (caller) => createShopRegistry({ url, token: findCustomer(caller).apiToken }),
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession: (caller) => ({ userId: findCustomer(caller).userId }),
    // Leave it out for a server that is text only
    view: { html },
    // At least 32 random bytes
    secret: process.env.MCP_SECRET,
  })
```

Over **stdio**, for a host that starts your server as a program, `mcp/stdio.ts`:

```ts [mcp/stdio.ts]
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createShopMcp } from './server.ts'

// Whoever started the process is the user. Write nothing to stdout, it carries the protocol
const customer = { userId: 'ada', apiToken: process.env.API_TOKEN ?? '' }
serveStdio(createShopMcp(() => customer))
```

Over **HTTP**, for everybody else. Authentication goes in front of the handler, and `resolveSession` and `registry` read
what it found. This is `mcp/http.ts`:

```ts [mcp/http.ts]
import { createServer } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import {
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server'
import { createShopMcp, type Customer } from './server.ts'

const mcp = createMcpHandler(
  createShopMcp(({ authInfo }) => authInfo?.extra as unknown as Customer),
)

const authenticate = requireBearerAuth({
  verifier: {
    async verifyAccessToken(token) {
      // Verify the signature, the audience and the expiry of your own tokens here
      if (token !== process.env.DEMO_TOKEN) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown token')
      }
      const expiresAt = Math.floor(Date.now() / 1000) + 3600
      // A token of your API for this user. Never hand on the one that the host sent
      const extra = { userId: 'ada', apiToken: process.env.API_TOKEN ?? '' }
      return { token, clientId: 'demo', scopes: [], expiresAt, extra }
    },
  },
})

async function fetch(request: Request): Promise<Response> {
  const authInfo = await authenticate(request)
  return authInfo instanceof Response ? authInfo : mcp.fetch(request, { authInfo })
}

const handle = toNodeHandler({ fetch })
createServer((request, response) => void handle(request, response)).listen(4102)
```

- **The token of your API is its own.** Do not pass on the one that the host sent: it was issued for the MCP server, and the
  MCP specification forbids to hand it on.
- `mcp.fetch` takes a `Request` and returns a `Response`, so other runtimes need neither `node:http` nor
  `toNodeHandler`.
- A server on localhost without sign-in has to check the `Host` and `Origin` headers, or any
  website the user visits can call it. [The example's server](../../examples/coffee-shop/mcp/app.ts) does that.
- `secret` signs what a view needs to call the server, and the questions to the user. Without one, each process makes one
  up, and a card from before a restart can call nothing.

## Tools and Results

| Tool | Who calls it | What it does |
|---|---|---|
| `order_place`, one for each Flow | The model | Opens the Flow with these entities |
| `flow_send_event` | The model | Opens a Flow and sends events in it; see [below](#in-words) |
| `flow_ui_run` | The view | Runs one hydrator or one event handler for what the user pressed. Hosts hide it from the model |

A tool is named after its `intentId` with underscores, because MCP hosts and model providers do not all accept
dots. A user sees only the tools of Flows they have permission for. A Flow with `contextRequires` is left out,
since a host has no open page for it to belong to.

Every result carries the same thing twice: the [snapshot](../protocol/overview.md#flowsnapshot) as `structuredContent`, and a
text with the title, the state, what the user can do next, the output, the context and the props. In the text,
output and context are cut at 8,000 characters each and the props at 16,000, and it says so. A failure is a tool
error with the usual [error payload](../protocol/errors.md), so the model can explain it or correct itself.

**The model reads all props and all context.** On the web they are visible to the user only, unless you use
a model there too. Go through them before you offer a Flow here, and keep them small. Claude's documentation says
that it replaces a result of more than about 150,000 characters with a file, and then the view would not
open. `onError` hears of every result that is longer.

A result has two entries of ours in its `_meta`, which hosts pass to the view and not to the model. You need them only when you
read the traffic, or write a view without `mountFlowView`:

| Key | What it holds |
|---|---|
| `ing.intentflow/view` | On a result with a Flow: the signed token for `flow_ui_run`, the Flow with its children, which events have a handler, the name of the MCP server as `server`, and what the Flow replaces |
| `ing.intentflow/forModel` | On an error: whether its text was written for the model. The view then shows the user nothing of it |

## In Words

The host's model talks with the user, and calls the tools for what they say. Words never reach into a card that is open. They
lead to a new one, made from what the model knows.

**To open a Flow**, it calls the tool of the Flow with what the user said.

**To change an open one**, it calls the same tool again, with the whole input as it should be now, and names the old Flow in
`replaces`. The result is a new card at the end of the conversation, and the old one [closes when the host lets
it](#older-cards).

**To press a button for the user**, it calls `flow_send_event`. As the server holds no Flow, the call says all that leads to it:
the tool, its whole input, and the events in order.

```json
{
  "tool": "order_place",
  "input": { "lines": [{ "item": "latte", "size": "large" }] },
  "events": [
    { "event": "SELECT_PAYMENT", "payload": { "id": "gift-card" } },
    { "event": "CONFIRM" }
  ],
  "unmatched": [],
  "confidence": 1
}
```

The server opens the Flow with what your API says now, applies the events, and returns it like a Flow that was opened. Only
the last event may have consequences. An event that opens another Flow is refused.

That has consequences for how you design a Flow:

- **Give every choice of the screen a place in the entities, or an event.** A new card is made from the input. A size that the
  user picked in the old card, and that no entity holds, is lost with that card.
- **The model can be behind.** The view tells the host what changed, half a second after the last press, and the host hands
  that to the model with the user's next message, or when the model asks. When the model opens the Flow again without it,
  what the user pressed last is lost.
- **In a host that shows no Flows, only one step with consequences can be taken in words.** A Flow that asks for a second one
  after the first was done cannot be finished there, because no card holds it in between.

### When a Request Does Not Fit

The host's model says with each call how well it fits. The tools have two more
fields, both required: `unmatched`, what the user asked for that no field holds, and `confidence`, from 0 to 1. The
server judges them [as a page does](ai-orchestration.md#when-a-request-does-not-fit), with the same
settings. For "a cappuccino with cinnamon", in a shop without cinnamon, nothing opens. The model gets a tool error with
`NEEDS_CLARIFICATION`, which tells it to say what is not offered, to offer what comes close, and to ask.

- This comes **before the user is asked to confirm** something, so nobody confirms what is then refused.
- A call without the two fields does nothing, and the model is told what is missing.
- With `whenUnmatched: 'proceed'` the call goes ahead, and the model is told to say what was left out.
- A host with MCP Apps may draw a card for a refused call too. It stays empty, because the model asks in the conversation.

The names `unmatched` and `confidence` are therefore taken, and so is `replaces`: no entity can have a field with one of them.

## The View

The view is one HTML page with your definitions and components in it. `mountFlowView` connects it to the host and runs the
Flow that the tool opened. Save this as `mcp/view/main.tsx`. `flows/index.ts` stands for the module that has your
definitions and your client registry, made with `createClientRegistry`:

<!-- sample file flows/index.ts
import type { FlowDefinition } from '@intentflow/core'
import type { ClientRegistry } from '@intentflow/react'
export declare const components: ClientRegistry
export declare const definitions: FlowDefinition[]
-->

```tsx [mcp/view/main.tsx]
import { mountFlowView } from '@intentflow/mcp/view'
import { ThemeProvider } from '@intentflow/ui'
// The same as on the web: the definitions, and which component renders which Flow
import { components, definitions } from '../../flows/index.ts'

mountFlowView({
  flows: definitions,
  registry: components,
  container: ({ children, accessibilityLabel }) => (
    <ThemeProvider>
      <article aria-label={accessibilityLabel}>{children}</article>
    </ThemeProvider>
  ),
})
```

`mcp/view/index.html` loads it:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Coffee Shop</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

A host loads one file and blocks the rest, so the build puts scripts and styles inside the page. Save this as
`mcp/view/vite.config.ts`:

```ts [mcp/view/vite.config.ts]
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), viteSingleFile()],
  build: { outDir: '../../dist/view', emptyOutDir: true },
})
```

Build the page before you start the server, and again after each change to a component:

```sh
npx vite build --config mcp/view/vite.config.ts
```

- **Definitions and components only.** Hydrators, handlers and tokens stay in the MCP server.
- **No overlays.** The page is as high as its content, so a modal has no room. Every Flow in a view is
  `inline`. A child Flow appears below its parent; the example's
  [container](../../examples/coffee-shop/mcp/view/shop-flow.tsx) shows it in the parent's place, with a Close
  button.
- **Images and APIs** need their origins listed:
  `view: { html, csp: { resourceDomains: ['https://images.example.com'] } }`.
- **Colors and fonts** of the host arrive as CSS variables such as `--color-text-primary`, with `data-theme` on
  `<html>`. `useRenderContext().platform` is `mcp`.

### What Runs Where

The machine of a Flow runs in the view. A press without a handler, such as another size, is applied there, and nothing is
sent. A press with one calls `flow_ui_run` through the host: the MCP server runs the handler, your API decides, and the
answer goes back to the view. When that call fails, the Flow goes back to where it was and shows the error, and the next
press has the same [idempotency key](../concepts/state-and-events.md#doing-something-only-once).

### When a Host Draws a Card Again

A host sends the tool result again when it draws a card again, for example after a reload, and not what the user did since. So
the view keeps its Flows in the view state of the host, where the host has one, and otherwise in `localStorage`, for the
last 20 cards. With neither, the card is shown as it was opened: an order that was placed has its button again. A press then
sends the idempotency key of the first time, so an API that knows its keys gives the first answer again and makes no second
order.

This is a convenience, and no host promises it. What must not be lost belongs in your API.

## Older Cards

A host draws one card for each tool call. Nothing can remove a card or move it: not the server, not the model, and not a
later card. A card can only change itself. When the cards of one app can hear each other, in `localStorage` and over a
`BroadcastChannel`, an older one makes room:

- **It closes** when a newer one takes its place, and shows "There is a newer one below." That is when the model names it in
  `replaces`, or when the newer one is of the same intent with the same
  [`instanceKey`](../concepts/state-and-events.md#more-than-one-flow-at-a-time). A Flow that is finished does not close, so
  the receipt stays. One whose handler is at work shows how that ends, and closes then if it is still open.
- **It collapses** to a line when you pass a `strip`, by the [`collapseOn`](../concepts/flows.md#when-a-flow-collapses) of its
  Flow, as it does [on your own page](../concepts/rendering.md#collapsing-older-flows). Without a `strip`, nothing collapses.

Which card is newer goes by the time at which the MCP server opened its Flow. Two that were opened in the same millisecond are
ordered by their `instanceId`, so that both come to the same answer.

Write the component that draws the line, here in `mcp/view/strip.tsx`, and pass it to `mountFlowView` in `main.tsx`, as
`strip: Strip` beside the `registry`:

```tsx [mcp/view/strip.tsx]
import type { FlowViewStripProps } from '@intentflow/mcp/view'

export function Strip({ snapshot, isCollapsed, onToggle }: FlowViewStripProps) {
  const { instanceId, title } = snapshot
  return (
    <button type="button" aria-expanded={!isCollapsed} aria-controls={instanceId} onClick={onToggle}>
      {title}
    </button>
  )
}
```

The strip is there from the first time the Flow collapses, inside your `container`. The Flow is hidden below it in an element
with its `instanceId` as the id, and keeps what was typed in it.

IntentFlow does not remember what is collapsed. In a host the feed belongs to the host, and **no host promises that its cards
hear each other**:

| Host | What its documentation says | Tried |
|---|---|---|
| Claude | The cards of one connector in a conversation share an origin, and it names a `BroadcastChannel` as the way for an older one to step back | No |
| ChatGPT | The origin comes from the address of the MCP server, so conversations share it. It names the conversation in `_meta["openai/session"]`, and cards of another one do not count then | No |
| Any other | The specification of MCP Apps asks a web host for a sandbox where this can work | No |

Where it does not work, nothing closes or collapses. An older card then keeps its button, and a press on it is the user's
own, on a card that says what it orders.

## Who Confirms

A model must not place an order because it misread a sentence. So the server divides events in two, by the same rule as for
[an agent on your page](agents.md#what-counts). An event **has consequences** when it can run a handler that may change
something. The others only move the state machine.

| Event | In the example | From the model | From a press in the view |
|---|---|---|---|
| Without consequences | "Make it large", or a tracker's `REFRESH` | Applied | Applied |
| With consequences | "Place the order" (`CONFIRM`) | The host asks the user first | Applied |
| With consequences, in a host that cannot ask | The same | The Flow comes back as a card, with everything before it done, and the user presses the button | Applied |
| With consequences, in a host that cannot ask and shows no Flows | The same | Refused with `PERMISSION_DENIED`, and the model is told to send the user to your application | |

The question names every value of the event and all that the Flow shows. Their yes counts for that call and that
user, for ten minutes. When the Flow is different by then, for example because a price has changed, the user is asked again.
A question that would be longer than the 4,000 characters that Claude takes is not asked: the Flow comes back as a card.

By itself the question lists the props and the context by their names. `describeFlow` of `createMcpServer` puts it into the
words of your application, and with those of the coffee shop the user reads this:

```text
Do "Confirm" in Place Order? 1 × Espresso, large, with honey and oat milk. Total $4.50, paid with Visa ending 4242.
```

It gets the snapshot of the Flow, and for one that it returns nothing for, the question stays as it was. **You are responsible
for these words then.** They have to name everything the user agrees to, such as each line, the total and how it is
paid, because nothing else is shown to them.

**When a handler breaks or takes too long, nobody knows whether your API did it.** The user then gets the card as it was
before the event, with a sentence about that, and a press there has the same idempotency key. In a host that shows no Flows,
the model is told not to send it again and to have the user look in your application. A refusal of your API, such as
`RATE_LIMITED`, is passed on.

**Keep the time of now, and anything random, out of the props.** The Flow would be a different one each time, and the user
would be asked without end.

An event has consequences when its Flow has a handler for it, or when it can end a child Flow and a parent handles that end.
Handlers that only read do not count. Say so where they are defined, with `defineEventHandlers({ flow, readOnly: true,
handlers })`, or for this server alone with `readOnlyFlows: ['order.track']`.

**Opening a Flow is not asked about**, with one exception: a Flow whose first state starts a child Flow, while some
registered Flow handles the end of one. That can run a handler before the user has done anything, so the host asks first, with
the values that the model gave: `Open Refund, with order number "A1"?` The names come from the schema, as
[From a Prompt to a Flow](ai-orchestration.md#from-a-prompt-to-a-flow) says.

### The Same Order Twice

- **In one card, or with one yes**, there is one idempotency key, however often the call arrives. Your API makes one order.
- **An order that was placed in the card can be placed again in words**, when the model has not heard of it yet. The user is
  asked, and a yes makes a second order: these are two cards with two keys, so your API cannot tell them apart. Let the
  user see it in the question, for example with a line in the props that names the last order: "Your last order: 1042, two
  lattes". Leave out how long ago that was, for the reason above.
- **`confirm: 'trust-host'`** applies whatever the model sends, without a question of ours. It is for a host that has the user
  approve each call. Think twice: nobody but the host then stands between a repeated call and a second order. A call
  without `replaces` that is sent twice makes two orders. The same call with the same `replaces` counts as one, also when
  the user meant it twice.

All of this relies on the host. One that shows `_meta` to its model, or answers the question by itself, takes the
decision away from its user. What a caller may do at all is for your API to decide.

## What a Host Must Support

| For | The host needs |
|---|---|
| Flows as text | Tools |
| Flows as your components | MCP Apps, tool calls from the view, and `_meta` passed on to it |
| Events with consequences from the model, and a Flow that asks before it opens | Form elicitation, on MCP 2026-07-28, or over stdio on an older revision. Otherwise the user presses the button in the card |

Over HTTP on a revision before 2026-07-28, the server cannot see what the host is able to do. It takes such a host for one that
shows views and cannot ask.

## Resources and Prompts

`createMcpServer` makes tools, and the page of the view as a resource. For others, wrap its factory and
register them on the server it makes, which is an ordinary `McpServer` of the SDK. In `mcp/with-menu.ts`:

```ts [mcp/with-menu.ts]
import type { FlowMcpServerFactory } from '@intentflow/mcp'
import { createShopMcp } from './server.ts'

const customer = { userId: 'ada', apiToken: process.env.API_TOKEN ?? '' }
const createFlowTools = createShopMcp(() => customer)

export const createServer: FlowMcpServerFactory = async (context) => {
  const server = await createFlowTools(context)
  server.registerResource(
    'menu',
    'menu://current',
    { title: 'Menu', mimeType: 'application/json' },
    ({ href }) => ({
      contents: [{ uri: href, text: JSON.stringify([{ name: 'Latte', price: 475 }]) }],
    }),
  )
  server.registerPrompt('quick-order', { description: 'Order the usual' }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Order my usual large latte' } }],
  }))
  return server
}
```

Pass `createServer` to `serveStdio` or `createMcpHandler` in place of the factory. A tool that only reads, such as the
example's `find_usual_order`, helps the model to fill in the input of a Flow. A prompt is only text that the
host offers its user; the model still opens the Flow with a tool.

## Try It With the Example

The coffee shop has an MCP server of its own, with everything on this page. `make init` asks where you want to use the
example; choose **In My Own Agent, Through MCP**:

```sh
make init    # once; `make configure` asks again
make start
```

`make start` prints how to connect each agent. For Claude Code it is the address of the server:

```sh
claude mcp add --transport http coffee-shop http://localhost:4102/mcp
```

For Codex it is a command that starts the MCP server over stdio, here with the path of your copy of the repo:

```sh
codex mcp add coffee-shop -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

Over the address, an agent can ask you to confirm an order only with MCP 2026-07-28. Claude Code has it from version
2.1.323 on, and Codex 0.180.0 has it switched off, so with the address Codex could open an order and never place it. Both
ways reach the same shop, the one that `make start` runs, so an order from there is in the web page's tracker too.

Then ask for "a large latte from the coffee shop". Claude Code is not on the MCP project's list of hosts with MCP
Apps (as of December 2026), so expect the order as text, and a question before it is placed.

The server answers only programs on this computer. Claude Desktop calls its custom connectors from Anthropic's servers,
so it cannot reach a localhost address; it starts the server itself, from an entry in its configuration file that
`make start` prints with the paths of your computer. That takes `make build` once. [The example's
README](../../examples/coffee-shop/README.md#connect-your-agent) has the entry and the other hosts.

**How far this was tried:** Claude Code 2.1.358 and Codex 0.180.0 accept the command above that is theirs. The entry for
Claude Desktop was not tried, and none of the three has used the shop. If you try one, tell us what happened in
[an issue](https://github.com/oojacoboo/intentflow/issues).

All options, and the details of the view, are in the
[README of the package](../../packages/mcp/README.md).
