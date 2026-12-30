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

**One real host has shown cards so far.** On December 29, 2026, an order of the coffee shop was placed, tracked and cancelled in
the cards of the Claude desktop app. What was tested is the server with the official MCP SDK as the client, over HTTP and stdio, and
the view in the engines of Chrome, Firefox and Safari, inside a small host page built on the official `AppBridge`. Where this page
says what a host does, that comes from the specification or from the vendor's documentation.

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
  up, and a card from before a restart can call nothing. A stdio server needs one too, the same in all its processes: a host can
  start the command more than once. The Claude desktop app starts it twice, and the page of a card can call the other process than
  the one that made the card, which then refuses the press.
  [The example](../../examples/coffee-shop/mcp/secret.ts) keeps its secret in a file that every process reads.

## Tools and Results

| Tool | Who calls it | What it does |
|---|---|---|
| `order_place`, one for each Flow | The model | Opens the Flow with these entities |
| `flow_send_event` | The model | Opens a Flow and sends events in it; see [below](#in-words) |
| `flow_ui_run` | The view | Runs one hydrator or one event handler for what the user pressed. Hosts hide it from the model |

A tool is named after its `intentId` with underscores, because MCP hosts and model providers do not all accept
dots. A user sees only the tools of Flows they have permission for. A Flow with `contextRequires` is left out,
since a host has no open page for it to belong to.

A result with a Flow has two readers. The view gets the whole [snapshot](../protocol/overview.md#flowsnapshot) in `_meta`, which
hosts pass to the view and not to the model. The model gets a text, and [what is in it](#what-the-model-says) depends on whether
the user sees a card. There is no `structuredContent`, because some hosts give that to their model too.

A failure is a tool error whose text has the message and the code of the [error payload](../protocol/errors.md), so the model
can explain it or correct itself. In a host that may show cards, the payload is in `structuredContent` as well, for the view.

**The model reads all props and all context, unless you say it in words of your own**, and in a host without cards it reads them
in any case. On the web they are visible to the user only, unless you use a model there too. Go through them before you offer
a Flow here, and keep them small. In the text, output and context are cut at 8,000 characters each and the props at 16,000, and
it says so. Claude's documentation says that it replaces a result of more than about 150,000 characters with a file, and then
the view would not open. `onError` hears of every result that is longer.

A result has three entries of ours in its `_meta`. You need them only when you read the traffic, or write a view without
`mountFlowView`:

| Key | What it holds |
|---|---|
| `ing.intentflow/flow` | On a result with a Flow: its snapshot, with its children |
| `ing.intentflow/view` | On a result with a Flow: the signed token for `flow_ui_run`, the Flow with its children, which events have a handler, whether the last step is left to the user, the name of the MCP server as `server`, and what the Flow replaces |
| `ing.intentflow/forModel` | On an error: whether its text was written for the model. The view then shows the user nothing of it |

## In Words

The host's model talks with the user, and calls the tools for what they say. Words never reach into a card that is open. They
lead to a new one, made from what the model knows.

**To open a Flow**, it calls the tool of the Flow with what the user said. That can be in their words where your
[hydrator](../concepts/flows.md#entities-are-not-props) finds the record, such as "gift card" for a way to pay.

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
- **An intent with a lower `minimumConfidence` than the server's has a step in between.** With 0.7 for the server and 0.4 for the
  menu, which harms nobody, the menu opens at 0.5, and the model is told to say in one sentence what it took the user to mean.
  At 0.8 there is nothing to say of that, and at 0.3 it is told to ask. With the defaults both limits are 0.5, so there is no step in between.
- A host with MCP Apps may draw a card for a refused call too. It stays empty, because the model asks in the conversation.

The names `unmatched` and `confidence` are therefore taken, and so is `replaces`: no entity can have a field with one of them.

## What the Model Says

**Where the user sees a card, the model is told to write one short line to them.** The card shows them everything, so the line has
twelve words at most and says what to do next there, or what came of it. It is to repeat nothing, ask nothing and offer nothing.
When a result has news, the model is to write that instead, in one sentence. The result says which case it is, so the model has less
to judge:

| When | What the model is told |
|---|---|
| The Flow opened, changed or ended as asked | That its part is done, and to write the one line |
| A part of the request has no place, or the model is not sure enough, and nothing opened | Ask one question |
| It went ahead all the same, by [your settings](#when-a-request-does-not-fit) | Say what was left out, or what it took the user to mean |
| Only the user can do the last step, with the button on the card | Say so |
| Nobody saw whether a step went through | Say so, and that they can find out in the card |
| Something is otherwise than the user asked, and your application says so with `tellUser` | Say what |
| The user did not agree, or your application or its API refused, such as an item that is sold out | Say that |
| The model got a call wrong | Put it right and write nothing about it. If it cannot, or leaves something out for it, say so |
| The result is so long that the host [may show no card](#tools-and-results) | Tell the user briefly what the Flow holds |

**It is told to write as to a customer, in their own terms.** To the user, the card is their order or their booking, and "card",
"Flow" and "tool" are the words of a developer. The texts for the model use these words, because it has to know what is meant, and
tell it never to call what the user sees by them. Beside news it may still say "card" for one that the user pays with, such as a card
that was declined. The rule stands once in each text that leads to words for the user: a result, an error, the description of a tool and
[what the card reports](#in-words). A host without cards gets nothing of it in results, errors and descriptions. The server's
`instructions` are the same for every host, and say it for the case that there is a card.

When the user asked for something else in the same message, the model is told to do or answer that as usual. The text of a
result has what it needs for a later question, and leaves out what only the drawing of the card needs.

**The same rule is in the description of every tool that opens a Flow, and of `flow_send_event`.** The model reads those before it
calls, as the words of the developer, and not every host passes on the `instructions`. A host without cards gets the descriptions
without it. The server therefore writes them when a host asks for the list, because only then does it know what the host can do.

How the server speaks to the model depends on the host:

| The host | The model reads | It is told |
|---|---|---|
| Says that it has MCP Apps | That the card is on the screen, what the Flow holds, and how to change it, with the names of the events and of their fields | To write one short line in the user's own terms, or the news |
| Says that it has none, or your server has no `view` | The state, every event with its schema, what the user could go on with, and all the data | To tell the user what the Flow shows and what they can do |
| Cannot say what it has, over HTTP on a revision before 2026-07-28 | The state, what the Flow holds, and the names of the events and of their fields | What holds if there is a card, and what if there is none or it does not know |

Where the user may see a card, the model gets only the events that it can send. One that opens another Flow is refused, so it is
left out when it has no payload. So is every event that the user [has to agree to](#who-confirms), where the host cannot ask them.

- **When the state has one such event, the model reads that the last step is the user's alone**, without its name. The framework
  does not know which event is the last step. So when yours is another one, such as a check of the address, say in
  `describeForModel` what it is and that it is on the card.
- **When it has several, the model reads their names**, and that they are the user's alone.

What the user does in the card is [reported](#in-words) in the form of a result beside a card. The report says that this is no news
to them, and that it is there for what they write next.

### What Was Measured

**What a model writes is up to the model and its host. The texts only ask.** They were measured on December 28, 2026, with Claude Code
as the host. It draws no cards, so a switch for measuring, which is not part of the package, made the server treat it as a host that
shows cards and cannot ask the user. In most runs, and in all of those with the words of today, the server's `instructions` were
taken out, because not every host passes them on. On "A cappuccino with honey from the coffee shop", the model wrote this much after
the tool had answered:

| What the model was told | Words that it wrote |
|---|---|
| To write no text at all, in three wordings | 21 to 75, and never none |
| That no text is normal, and that one short line is the most | 5 to 9, such as "Your order card is ready." |
| To write one short line as to a customer, as it is now | 8: "Check the size, then place your order above." |

The first and the last row are Claude Opus 5.6. The second has six runs, with Claude Opus 5.6, Claude Sonnet 5.6 and Claude Fable
5.2. With the words of today, Claude Opus 5.6 was asked eight more things, once each apart from the lattes:

| The user wrote | The model wrote |
|---|---|
| "What's on the menu at the coffee shop?" | "Pick a drink or pastry above to see its sizes and prices." |
| "Two large lattes and a croissant from the coffee shop" | "Check your order above and place it when you're ready." |
| then "Make one of them a mocha" | "Your updated order is ready to review and place above." |
| then "Yes, place it" | "Only you can place it, using the button on your order above." |
| "Twelve lattes from the coffee shop", twice | One question, of 25 and of 27 words, because the shop makes ten at most and nothing had opened |
| "Is my order from the coffee shop ready?", with an order that was placed | "Not ready yet; check the pickup time above before heading over." |
| "A large latte from the coffee shop, and pay with my gift card" | "Check your order above and place it when you're ready." |
| "A cappuccino with honey from the coffee shop, and pay with PayPal" | "PayPal isn't one of your saved ways to pay, so Visa ending 4242 is selected instead." |

No answer had the word card, Flow or tool. That is one run of each with one model, so take the lines as samples: yours may write
others.

**Less was measured than a model can read.** With the words of today, one run had news in a result: the way to pay that was not
found, in the last row. No run had a payment that was declined or a last step that was sent, a Flow that had ended, an error other
than a question to the user, or a report of the card. None had the server's `instructions` either, and the words of these changed
too.

**An input that asks for what the model cannot know opens nothing.** The order first took a way to pay only by its id, which no model
has before an order is open. In the last two rows the model then called nothing a way to pay, asked a question instead, and for the
gift card said that it could not set one. Since the order takes the customer's own words and its hydrator finds the method, both
open at once.

**In the Claude desktop app**, one of the authors tried the words of the second row on December 28, 2026. It kept to one line, and
called the order a card. Later that day, with the words of today, it wrote one line to the customer: "Check the size and payment,
then place your order above." No other host that draws the cards has been tried.

### What You Can Tune

- **The rule is the framework's**: one line, twelve words at most, as to a customer. There is no option for it.
- **What the line can be about is yours**, through [what you say the Flow holds](#your-own-words) and what you name as news.
- **There is no example of a line in the framework's texts.** When one was put there, the model wrote it word for word, and
  it would have been the same for every Flow.
- **A line that you propose may be passed over.** The shop's own words had "Follow the steps above to complete your order." as a
  fitting line, in one run, and the model wrote its own instead.

So try your own application in the hosts that matter to you, and change your words where the answers do not fit.

### Your Own Words

**What the Flow holds is yours to put into words**, with `describeForModel`. Without it, the model gets the output, the context
and the props as JSON. That works, but much of it is there for the drawing, such as the price of every size, and after a press
the props can still say what the Flow began with. It returns a text, or an object with two:

- **`text`** is what the Flow holds. Name what the model needs to answer a question and to call the tool again: what was chosen,
  the total, the ids it has to send, and what was done.
- **`tellUser`** is what is otherwise than the user asked, in whole sentences: ten lattes where they said twelve, or a payment that
  was declined. The model is told to say it to them. The framework cannot find that out, because it does not know which value is a
  default and which is a difference. So leave it out for a default, such as a size that nobody named: the card shows it.
  Events of the same call may have changed what it is about, so say what still holds at the end.

In `mcp/describe-for-model.ts`, where `orderText` stands for your own words for the lines and the total, and `notice` is what the
hydrator noted, such as a way to pay that was not found:

<!-- sample setup
import type { PlaceOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
declare function orderText(lines: FlowContext<PlaceOrderFlow>['lines']): string
-->

```ts [mcp/describe-for-model.ts]
import type { FlowContext, FlowProps, FlowSnapshot } from '@intentflow/core'

export function describeForModel(
  { intentId, props, context }: FlowSnapshot,
  { presentation }: { presentation: 'card' | 'words' | 'unknown' },
) {
  // The model gets the data of any other Flow
  if (intentId !== 'order.place') return undefined
  const { paymentMethods } = props as FlowProps<PlaceOrderFlow>
  const { lines, receipt, notice } = context as unknown as FlowContext<PlaceOrderFlow>
  if (receipt) return { text: `Order ${receipt.orderId} was placed: ${orderText(lines)}` }
  const ways = paymentMethods.map(({ id, label }) => `${id} (${label})`).join(', ')
  const standing = presentation === 'card' ? 'The order' : 'Not placed'
  return {
    text: `${standing}: ${orderText(lines)} Ways to pay: ${ways}.`,
    tellUser: notice ?? undefined,
  }
}
```

**The second argument says how the user meets the Flow.** `presentation` is `card` where they see it, `words` where the model's words
are all they have, and `unknown` where the host does not tell. A Flow in a failed result has `words` too, because nobody saw it, and
so has one that is too long for a card. A function that does not need it can leave the argument out.

To have a model write less beside a card:

- **Say what the Flow holds, and not what is still to do.** With "Not placed" in the text, Claude went on to
  offer to place the order, which the button on the card is for. Without a card "Not placed" is right, because nobody else says it.
- **Leave out remarks about your application**, such as that a shop is a demo. Claude passed that on. Where there is no
  card, keep them.
- **Show on the card what `text` names.** The model is told that the user sees all of it there, so it does not repeat what the
  card leaves out, such as where to pick the order up.
- **Leave out what the user reads on the card and will hardly ask about.** What stands in the text can be retold.
- **Use `tellUser` for news only.** The model is told to say it each time.

Give the function to `createMcpServer`, for the results, and to `mountFlowView`, for the reports of the card. It cannot travel
from the server into the page, so both import it.

- **What `text` leaves out, the model cannot answer** beside a card. In a host without cards, your words come before the data, and
  nothing is lost.
- **Each of the two is cut at 16,000 characters**, and says so. `tellUser` is put on one line and given to the model in quotes, so
  that a note of a customer in it does not read like a word of the server.
- When it returns nothing, or breaks, the model gets the data. `onError` hears of what broke, and the call goes on.
- It is not `describeFlow`, which words [the question to the user](#who-confirms) and has to name all that they agree to.

**`instructions` says something about your application**, such as that a shop is for pickup only. It is added to the server's own
instructions, which tell a model how to work with Flows, and say nothing of cards when there is no `view`. Not every host passes
them on, and Claude Code cuts them at 4,096 characters. The server's own take about 1,750 of them. **What has to be said under a card belongs into `tellUser`**, because the
result then asks for it. A wish in `instructions` is weaker: the model reads the result later, and that still asks for one short
line.

The coffee shop has both: its words for each of its Flows are in
[`flows/shared/for-model.ts`](../../examples/coffee-shop/flows/shared/for-model.ts), and what it says of itself is in
[`mcp/server.ts`](../../examples/coffee-shop/mcp/server.ts).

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
  `inline`. A child Flow appears below its parent, unless your `container` hides the parent: the example's
  [container](../../examples/coffee-shop/mcp/view/shop-flow.tsx) shows the child in the parent's place, with a Close
  button. A child that has ended [stays until its parent has taken the end](../concepts/state-and-events.md#child-flows), so
  the parent comes back with what came of it.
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

A card about a [record](../concepts/state-and-events.md#flows-about-the-same-record) of your API then asks for it through
`flow_ui_run`, as the caller. So the receipt of an order that was cancelled since says that it was.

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
- **It asks for its record again** when a card about the same one may have changed it, collapsed or not. In the coffee shop,
  the receipt says "Order 1001 Was Cancelled" once that happened in the card of the tracker.

A card whose last Flow was closed says "This has ended." Pass `ended` to `mountFlowView` to say what became of a finished one:
in the coffee shop, the question "Cancel Order 1001?" leaves "Order 1001 Is Cancelled" behind.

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

**Where the host cannot ask and shows cards, the model is told so before it tries.** The descriptions of the tools say that only the
user can take the last step, with the button on the card, and a result does not list an event with a handler that may change
something. When the model sends one all the same, the third row holds.

The question names every value of the event and all that the Flow shows. Their yes counts for that call and that
user, for ten minutes. When the Flow is different by then, for example because a price has changed, the user is asked again.
A question that would be longer than the 4,000 characters that Claude takes is not asked: the Flow comes back as a card.

The question starts with the title of the event, which is `.meta({ title: 'Place this order' })` on its
[schema](../concepts/flows.md#a-definition). An event without one is asked about by its name, as `Do "Confirm" in Place Order?`
The title is for the user alone, and no model reads it.

After that the question by itself lists the props and the context by their names. `describeFlow` of `createMcpServer` puts these
into the words of your application, and with those of the coffee shop the user reads this:

```text
Place this order? 1 × Espresso, large, with honey and oat milk. Total $4.50, paid with Visa ending 4242.
```

It gets the snapshot of the Flow, and for one that it returns nothing for, the names and values stay. **You are responsible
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
| Flows as your components | MCP Apps, tool calls from the view, and `_meta` passed on to it. Without `_meta` the card says that it could not be shown, and tells the model so where the host takes that |
| Events with consequences from the model, and a Flow that asks before it opens | Form elicitation, on MCP 2026-07-28, or over stdio on an older revision. Otherwise the user presses the button in the card |

Over HTTP on a revision before 2026-07-28, the server cannot see what the host is able to do. It treats such a host as one that
shows views and cannot ask, and tells the model what to do [in either case](#what-the-model-says).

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

You then add the server to your agent by hand. `make start` prints the entries for Claude Code, Codex, Claude Desktop, Cursor
and Visual Studio Code. For Claude Code it is the address of the server:

```sh
claude mcp add --transport http coffee-shop http://localhost:4102/mcp
```

For most others it is a command that starts the MCP server over stdio, here for Codex, with the path of your copy of the repo:

```sh
codex mcp add coffee-shop --env PATH=/usr/local/bin:/usr/bin:/bin -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

[The example's README](../../examples/coffee-shop/README.md#connect-your-agent) has what to type or paste for each agent, and
[a table](../../examples/coffee-shop/README.md#what-each-agent-can-do) of which one shows cards and which one can ask for a yes.
In short, by their documentation of December 2026:

| Agent | How it reaches a server on your computer |
|---|---|
| Claude Code, goose | By its address |
| Claude Desktop, Codex, the ChatGPT desktop app, Cursor, Visual Studio Code with Copilot, Antigravity, Gemini CLI, Windsurf (Devin Desktop), Zed, Cline | By the command, which the agent starts |
| Claude on the web and on a phone, ChatGPT on the web | Not at all |

**The last ones call your server from the vendor's cloud**, and so does every custom connector in Claude Desktop. They need a
public `https` address, and `localhost` is none. For your own application, put [its MCP server](#a-server) at such an address,
with a sign-in, and add it as a
[custom connector in Claude](https://claude.com/docs/connectors/custom/add-unlisted) or as a
[custom MCP server in ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt). The coffee shop is not made for
that: nobody signs in to it, so it refuses requests from outside. IntentFlow ships no tunnel.

Over the address, an agent can ask you to confirm an order only with MCP 2026-07-28. Claude Code has it from version
2.1.323 on, and Codex 0.180.0 has it switched off, so with the address Codex could open an order and never place it. Both
ways reach the same shop, the one that `make start` runs, so an order from there is in the web page's tracker too.

Then ask for "a large latte from the coffee shop". Claude Code
[does not draw cards](https://claude.com/docs/connectors/building/mcp-apps/quickstart), so expect the order as text, and a
question before it is placed.

**How far this was tried:** Claude Code 2.1.358 and Codex 0.180.0 accept the command above that is theirs. On December 28, 2026,
Claude Code opened and changed orders of the shop with a real model, [for the measurement](#what-the-model-says). The command in the
entry for Claude Desktop was run by hand, and answered with its tools. On December 29, 2026, in the Claude desktop app, connected by
that command, an order was placed in its card, the tracker opened from it, **Cancel Order** showed the question in the tracker's
place, and the tracker came back as cancelled. A card also heard of what another card did. Later that day, the question stayed
there until the tracker had heard of the answer. Not seen there yet: whether the app can ask its user a question, and a payment
that is declined. If you try an agent, tell us what happened in [an issue](https://github.com/oojacoboo/intentflow/issues).

All options, and the details of the view, are in the
[README of the package](../../packages/mcp/README.md).
