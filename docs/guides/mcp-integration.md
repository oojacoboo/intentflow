# MCP Integration

`@intentflow/mcp` serves the Flows you already have to an [MCP](https://modelcontextprotocol.io) host.
Each Flow becomes a tool. A host with
[MCP Apps](https://github.com/modelcontextprotocol/ext-apps) shows your own component in the conversation, and
any other host gets the Flow as text. The registry, the hydrators and the handlers stay as they are.

There is no matcher and no [agent](agents.md) here: the host's own model picks the tools, and it is the host that pays for
it. The same Flow server can serve your website and an MCP host at once.

**No real host has run this yet.** The server was tested with the official MCP SDK as the client, over HTTP
and stdio, and the view in the engines of Chrome, Firefox and Safari, inside a small host page built on the official
`AppBridge`. It has not been tried in Claude, ChatGPT or any other product.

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

`createMcpServer` takes the Flow server you already have. It returns a factory, which the MCP SDK calls for
each connection or request. Save this as `mcp/server.ts`, and put the module that makes your own Flow server in the place of
`server/registry.ts`, which is the example's. The page that it reads is made under [The View](#the-view), and the server
does not start before that is built:

<!-- sample file server/registry.ts
export { createCoffeeShopFlows } from 'repo/examples/coffee-shop/server/registry.ts'
-->

```ts [mcp/server.ts]
import { readFile } from 'node:fs/promises'
import { createMcpServer, type McpServerOptions } from '@intentflow/mcp'
import { createCoffeeShopFlows } from '../server/registry.ts'

const html = await readFile(new URL('../dist/view/index.html', import.meta.url), 'utf8')

export const createCoffeeShopMcp = (resolveSession: McpServerOptions['resolveSession']) =>
  createMcpServer({
    flows: createCoffeeShopFlows(),
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession,
    // Leave it out for a server that is text only
    view: { html },
    // At least 32 random bytes; see Threads and Ownership
    secret: process.env.MCP_SECRET,
  })
```

Over **stdio**, for a host that starts your server as a program, `mcp/stdio.ts`:

```ts [mcp/stdio.ts]
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createCoffeeShopMcp } from './server.ts'

// Whoever started the process is the user. `alex` is a customer of the example; find your own user here, for
// example by the name of the account on this computer. Write nothing to stdout, it carries the protocol
serveStdio(createCoffeeShopMcp(() => ({ userId: 'alex' })))
```

Over **HTTP**, for everybody else. Authentication goes in front of the handler, and `resolveSession` reads what
it found. This is `mcp/http.ts`:

```ts [mcp/http.ts]
import { createServer } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import {
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server'
import { createCoffeeShopMcp } from './server.ts'

const mcp = createMcpHandler(
  createCoffeeShopMcp(({ authInfo }) => {
    const userId = authInfo?.extra?.userId
    return typeof userId === 'string' ? { userId } : {}
  }),
)

const authenticate = requireBearerAuth({
  verifier: {
    async verifyAccessToken(token) {
      // Verify the signature, the audience and the expiry of your own tokens here
      if (token !== process.env.DEMO_TOKEN) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown token')
      }
      const expiresAt = Math.floor(Date.now() / 1000) + 3600
      return { token, clientId: 'demo', scopes: [], expiresAt, extra: { userId: 'alex' } }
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

`mcp.fetch` takes a `Request` and returns a `Response`, so other runtimes need neither `node:http` nor
`toNodeHandler`. A server on localhost without sign-in has to check the `Host` and `Origin` headers, or any
website the user visits can call it.
[The example's server](../../examples/coffee-shop/mcp/app.ts) does that.

## Tools and Results

| Tool | Who calls it | What it does |
|---|---|---|
| `order_place`, one for each Flow | The model | Opens the Flow with these entities |
| `flow_get` | The model | Reads an open Flow, and the child Flow it waits for |
| `flow_send_event` | The model | Sends an event for the user; see [Who Confirms](#who-confirms) |
| `flow_ui_event` | The view | Carries what the user clicks. Hosts hide it from the model |

A tool is named after its `intentId` with underscores, because MCP hosts and model providers do not all accept
dots. A user sees only the tools of Flows they have permission for. A Flow with `contextRequires` is left out,
since a host has no open page for it to belong to.

Every result carries the same thing twice: the [snapshot](../protocol/messages.md) as `structuredContent`, and a
text with the title, the state, what the user can do next, the output, the context and the props. In the text,
output and context are cut at 8,000 characters each and the props at 16,000, and it says so. A failure is a tool
error with the usual [error payload](../protocol/errors.md), so the model can explain it or correct itself.

**The model reads all props and all context.** On the web they are visible to the user only, unless you use
`llmMatcher` or an agent. Go through them before you serve a Flow here, and keep them small. Claude's documentation says
that it replaces a result of more than about 150,000 characters with a file, and then the view would not
open. `onError` hears of every result that is longer.

## Resources and Prompts

`createMcpServer` makes tools, and the page of the view as a resource. For others, wrap its factory and
register them on the server it makes, which is an ordinary `McpServer` of the SDK. In `mcp/with-menu.ts`:

```ts [mcp/with-menu.ts]
import type { FlowMcpServerFactory } from '@intentflow/mcp'
import { createCoffeeShopMcp } from './server.ts'

const createFlowTools = createCoffeeShopMcp(() => ({ userId: 'alex' }))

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

Pass `createServer` to `serveStdio` or `createMcpHandler` in place of the factory. A prompt is only text that the
host offers its user; the model still opens the Flow with a tool.

## The View

The view is one HTML page with your components in it. `mountFlowView` connects it to the host and renders the Flow
that the tool opened. Save this as `mcp/view/main.tsx`. Its `flows/index.ts` stands for the module that has your client
registry, made with `createClientRegistry`:

<!-- sample file flows/index.ts
import type { ClientRegistry } from '@intentflow/react'
export declare const components: ClientRegistry
-->

```tsx [mcp/view/main.tsx]
import { mountFlowView } from '@intentflow/mcp/view'
import { ThemeProvider } from '@intentflow/ui'
// The client registry of the web app: which component renders which Flow
import { components } from '../../flows/index.ts'

mountFlowView({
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

- **No overlays.** The page is as high as its content, so a modal has no room. A Flow that a tool opens is
  always `inline`. A child Flow appears below its parent; the example's
  [container](../../examples/coffee-shop/mcp/view/shop-flow.tsx) shows it in the parent's place, with a Close
  button.
- **Images and APIs** need their origins listed:
  `view: { html, csp: { resourceDomains: ['https://images.example.com'] } }`.
- **Colors and fonts** of the host arrive as CSS variables such as `--color-text-primary`, with `data-theme` on
  `<html>`. `useRenderContext().platform` is `mcp`.
- **A finished Flow stays** when its instance has expired, so the user keeps the receipt.

## Who Confirms

A model must not place an order because it misread a sentence. So the server divides events in two, by the same rule as for
[an agent of your own](agents.md#who-may-press-what). An event **has consequences** when it can run a handler that may change
something. The others only move the state machine.

| Event | In the example | From the model | From a click in the view |
|---|---|---|---|
| Without consequences | "Make it large" (`CHANGE_SIZE`), or a tracker's `REFRESH` | Applied at once | Applied |
| With consequences | "Place the order" (`CONFIRM`) | The host asks the user first | Applied |
| With consequences, in a host that cannot ask | The same | Refused with `PERMISSION_DENIED` | Applied |

1. **A click in the view is applied.** The result that opens a Flow carries a signed token for that instance in
   `_meta`, which hosts pass to the view and not to the model. The click counts for the Flow as the view shows it. When
   the model has changed the Flow since, the click is refused with `STATE_CONFLICT`, the view shows the new state, and a
   second click goes through.
2. **An event with consequences from the model is asked about first.** `flow_send_event` makes the host ask the user
   (elicitation), with every value of the event in the question: `Do "Send Money" in Transfer, with amount 50?` The
   answer counts only for that event, on the Flow as it was shown, for ten minutes. If the Flow changed in the meantime,
   the model gets `STATE_CONFLICT`.
3. **Where the host cannot ask, such an event is refused** with `PERMISSION_DENIED`, and the model is told to send the
   user to the Flow or to your application. The same happens when the question is closed without an answer (the elicitation
   action `cancel`): nobody said no, and nothing has changed. Only a `decline`, or an answer without the yes, is a no.

An event has consequences when its Flow has a handler for it, when it can end a child Flow and a parent handles that end, or
when it can start a child Flow while some registered Flow handles the end of one. The server reads this from the state
machine, for the state the Flow is in, and in doubt the user is asked.

Handlers that only read do not count. Say so where they are defined, with `defineEventHandlers({ flow, readOnly: true,
handlers })`, which an agent goes by as well, or for this server alone with `readOnlyFlows: ['order.track']`. In the
example the tracker's handlers are declared read-only. So the model may send `REFRESH` without a question, while
`CANCEL_ORDER` is asked about: it opens the Flow that cancels, and another Flow of the shop handles the end of a child.

**Opening a Flow is not asked about**, with one exception. A Flow whose first state starts a child Flow, while some
registered Flow handles the end of one, can run a handler before the user has done anything. There the host asks first, with
the values that the model gave: `Open Refund, with order number "A1"? This can change something as soon as it opens.`
Without a yes, nothing opens. The tool of such a Flow says `destructiveHint: true`. The example has none.

In both questions the names of the values come from their schema, as
[From a Prompt to a Flow](ai-orchestration.md#from-a-prompt-to-a-flow) says.

`confirm: 'trust-host'` applies whatever the model sends, and opens every Flow, without asking. Use it when the host itself
has the user approve each call.

All of this relies on the host. One that shows `_meta` to its model, or answers the question by itself, takes the
decision away from its user.

## Threads and Ownership

MCP has no conversation id. The server makes the threads itself:

- **Signed in** (`resolveSession` returns a `userId`): one thread for each user. Somebody else's Flow is
  `INSTANCE_NOT_FOUND`, the same as one that never existed. Two conversations that one user has open at the same
  time share that thread, so a modal or a sheet that opens in one closes the other's. Return a thread from
  `resolveThread` when your host can tell its conversations apart.
- **Anonymous** (`{}`): each Flow that is opened gets a thread with a random name. The model is told the name and
  passes it back as `thread`. Whoever knows it can use the Flow, so sign users in for anything that matters.

`secret` signs these names, the view tokens and the confirmations. Without one, the process makes one up, and
nothing it signed survives a restart. Set it when several processes serve the same users, or when your
[store](deployment.md#the-store) outlives the process.

### A Thread of Your Application

With `resolveThread`, a caller works in a thread that your application already has, such as the conversation that a page of
your website shows. It gets what `resolveSession` gets, the `authInfo` and the `request`:

<!-- sample setup
import type { FlowServer } from '@intentflow/server'
declare const flows: FlowServer
declare function show(output: unknown): void
-->

```ts
import { createMcpServer } from '@intentflow/mcp'

/** What each token stands for. Your application makes a token when a page wants a program to work in its conversation */
const pages = new Map<string, { userId: string; threadId: string }>()

export const createMcp = createMcpServer({
  flows,
  name: 'coffee-shop',
  version: '1.0.0',
  resolveSession: ({ authInfo }) => ({ userId: pages.get(authInfo?.token ?? '')?.userId }),
  resolveThread: ({ authInfo }) => pages.get(authInfo?.token ?? '')?.threadId,
})

/** Every change of a Flow in the thread, also one made over MCP, from the call on */
export async function follow(threadId: string, userId: string, signal: AbortSignal) {
  for await (const output of flows.watch({ threadId, session: { userId }, signal })) show(output)
}
```

- The caller reaches that thread and no other. A `thread` that the model sends is ignored, and the model is not told the
  name. View tokens and confirmations, which a client can read, hold a keyed hash in its place.
- Return `undefined`, and the caller gets a thread as described above.
- **Take the name from something you gave out**, as here, and not from a header or a query that the caller fills in.
- `flows.watch` hears only what this process does with this `FlowServer` object. It leaves out what another signed-in
  user did, and the Flows this one may not use. It gives the Flows as they change, and no texts, questions, errors or
  tool calls: those go only to the request they belong to.
- Read the watch, or abort its `signal`. When 1000 changes wait for a reader, it ends, and the next read rejects.

The example uses both for its [Claude Code bridge](../../examples/coffee-shop/README.md#claude-code).

## What a Host Must Support

| For | The host needs |
|---|---|
| Flows as text | Tools |
| Flows as your components | MCP Apps, tool calls from the view, and `_meta` passed on to it |
| Events with consequences from the model, and a Flow that asks before it opens | Form elicitation, on MCP 2026-07-28, or over stdio on an older revision |

Over HTTP on a revision before 2026-07-28, the server cannot see what the host is able to do. Events with consequences
from the model are refused there; the others go through, and the view still works if the host shows it.

After a click, the view tells the model what changed, in hosts that support it. In others the model has to call
`flow_get`, and the text of each result says so. The other way round, the view hears nothing when the model
sends an event: it asks again when the user returns to the page or acts.

## Try It With the Example

The coffee shop has an MCP server of its own, with everything on this page. `make init` asks where you want to use the
example; choose **In My Own Agent, Through MCP**:

```sh
make init    # once; `make configure` asks again
make start
```

`make start` then starts the server without the web page, and prints how to connect each agent. For Claude Code it is the
address of the server:

```sh
claude mcp add --transport http coffee-shop http://localhost:4102/mcp
```

For Codex it is a command that starts the server over stdio, here with the path of your copy of the repo:

```sh
codex mcp add coffee-shop -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

Over the address, an agent can ask you to confirm an order only with MCP 2026-07-28. Claude Code has it from version
2.1.323 on, and Codex 0.180.0 has it switched off, so with the address Codex could open an order and never place it. The
stdio command starts a shop of its own, with its own orders.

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
