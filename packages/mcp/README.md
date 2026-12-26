# @intentflow/mcp

Serves the Flows of an [IntentFlow](https://github.com/oojacoboo/intentflow) application as
[MCP](https://modelcontextprotocol.io) tools: each intent, such as `order.place`, gets a tool that opens its
Flow. In a host with [MCP Apps](https://github.com/modelcontextprotocol/ext-apps), the user sees and uses the
same components as in your own application. In any other host, the model gets each Flow as text.

It was tested with the official MCP SDK as the client, and in a small host page of our own in the
engines of Chrome, Firefox and Safari. It has
not been tried in Claude, ChatGPT or any other product.

- `@intentflow/mcp` makes the MCP server from the Flow server of `@intentflow/server`. It uses
  nothing from Node.
- `@intentflow/mcp/view` renders the Flows inside the host. You bundle it with your components into
  one HTML file.

## Installing

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, these will do:

For the server, and for `@modelcontextprotocol/node` only when you serve it over HTTP on Node:

```
npm install @intentflow/mcp @intentflow/core @intentflow/server @modelcontextprotocol/server xstate zod
npm install @modelcontextprotocol/node
```

For the view, which a server that is text only can do without:

```
npm install @intentflow/react react react-dom
npm install --save-dev vite @vitejs/plugin-react vite-plugin-singlefile
```

## A complete server

The Flows, as on the web:

<!-- sample file flows.ts -->

```ts
import { defineFlow } from '@intentflow/core'
import {
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/server'
import { setup } from 'xstate'
import * as z from 'zod'

// Stands in for your own database
const tables = { book: async (_booking: { guests: number; key: string }) => {} }

export const bookingFlow = defineFlow({
  intentId: 'table.book',
  meta: { title: 'Book a Table', description: 'Book a table at the coffee shop for tonight' },
  entities: z.object({ guests: z.int().min(1).max(8) }),
  schema: z.object({ guests: z.int(), table: z.string() }),
  events: { CONFIRM: null },
  machine: setup({ types: {} as { events: { type: 'CONFIRM' } } }).createMachine({
    initial: 'review',
    states: { review: { on: { CONFIRM: 'booked' } }, booked: { type: 'final' } },
  }),
})

export const flows = createFlowServer({
  registry: createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: bookingFlow,
        intent: defineIntent({ flow: bookingFlow, examples: ['Book a table for four'] }),
        hydrator: defineHydrator({
          flow: bookingFlow,
          hydrate: ({ entities: { guests } }) => ({ guests, table: 'By the window' }),
        }),
        handlers: defineEventHandlers({
          flow: bookingFlow,
          handlers: {
            CONFIRM: ({ props, idempotencyKey }) =>
              tables.book({ guests: props.guests, key: idempotencyKey }),
          },
        }),
      },
    ],
  }),
})
```

The MCP server. `createMcpServer` returns a factory, and the SDK calls it for each connection or
request:

<!-- sample file mcp.ts -->

```ts
import { readFile } from 'node:fs/promises'
import { createMcpServer, type McpServerOptions } from '@intentflow/mcp'
import { flows } from './flows.ts'

const html = await readFile(new URL('./dist/view/index.html', import.meta.url), 'utf8')

export const createMcp = (resolveSession: McpServerOptions['resolveSession']) =>
  createMcpServer({
    flows,
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession,
    view: { html },
    // At least 32 random bytes. Leave it out while one process and the memory store will do
    secret: process.env.MCP_SECRET,
  })
```

Over stdio, for a host that starts your server as a program:

```ts
import { userInfo } from 'node:os'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createMcp } from './mcp.ts'

// Whoever started the process is the user. Write nothing to stdout, it carries the protocol
serveStdio(createMcp(() => ({ userId: userInfo().username })))
```

Over HTTP, for everybody else:

```ts
import { createServer } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import {
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server'
import { createMcp } from './mcp.ts'

const mcp = createMcpHandler(
  createMcp(({ authInfo }) => {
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
      return { token, clientId: 'demo', scopes: [], expiresAt, extra: { userId: 'ada' } }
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

`mcp.fetch` takes a `Request` and returns a `Response`, so on Bun, Deno, Hono or an edge worker you
need neither `node:http` nor `toNodeHandler`. Authentication belongs in front of the handler: when
`resolveSession` throws, the whole request fails. For a server on localhost without authentication,
check `Host` and `Origin` with `localhostHostValidation()` and `localhostOriginValidation()` of
`@modelcontextprotocol/node`, or any website the user visits can call it.

## The view

`view/main.tsx`:

<!-- sample file view/main.tsx -->

```tsx
import { mountFlowView } from '@intentflow/mcp/view'
import {
  createClientRegistry,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
} from '@intentflow/react'
import type { bookingFlow } from '../flows.ts'

function Booking() {
  const { guests, table } = useFlowProps<typeof bookingFlow>()
  const { matches, pending } = useFlowState<typeof bookingFlow>()
  const dispatch = useFlowDispatch<typeof bookingFlow>()
  const error = useFlowError()
  if (matches('booked')) return <p>Your table is booked. See you tonight.</p>
  return (
    <>
      <h2>Table for {guests}</h2>
      <p>{table}</p>
      {error && <p role="alert">{error.message}</p>}
      <button disabled={pending} onClick={() => void dispatch('CONFIRM')}>
        Book Table
      </button>
    </>
  )
}

mountFlowView({ registry: createClientRegistry({ 'table.book': Booking }) })
```

`view/index.html`:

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

`view/vite.config.ts` puts scripts and styles inside the page, because a host loads one file and
blocks the rest:

```ts
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), viteSingleFile()],
  build: { outDir: '../dist/view', emptyOutDir: true },
})
```

Run `vite build --config view/vite.config.ts` before you start the server. With `view: { html }`, the
server registers the page as a `ui://` resource and links it to the tool of every Flow. The address
contains a hash of the page, because hosts cache it.

- If your components load images or call an API, list the origins:
  `view: { html, csp: { resourceDomains: ['https://images.example.com'] } }`. `permissions`, `domain`
  and `prefersBorder` go to the host the same way.
- A host forbids `eval`. Zod tries it once and works without it, but a browser can report the attempt as an
  error. To avoid that, call `z.config({ jitless: true })` in a module that `view/main.tsx` imports first.
- The page takes over the host's theme (`data-theme` and `color-scheme` on `<html>`), its CSS
  variables such as `--color-text-primary`, its fonts and its size limits.
- The page is as high as its content. Don't give `mountFlowView` a `container` that opens modals or
  sheets: they have no room there. A Flow that a tool or the view opens has `displayMode: 'inline'`.
- A child Flow keeps the `displayMode` it declares, and appears below its parent without a button to
  close it. A `container` can show it in the place of its parent, with such a button;
  [`shop-flow.tsx`](https://github.com/oojacoboo/intentflow/blob/main/examples/coffee-shop/mcp/view/shop-flow.tsx)
  in the example does. A `container` is also where a theme provider goes.
- `useRenderContext().platform` is `mcp`, for a component that wants to look different here.
- A finished Flow stays on screen when its instance has expired, so the user keeps the receipt. One that
  was still open gives way to a notice that it has ended.
- Keep the props small. Claude replaces a tool result of more than about 150,000 characters with a file,
  and then the view does not open. `onError` hears of every result that is longer. Load a long list in
  parts, or show the first entries.

`mountFlowView({ registry, container?, fallbacks?, element?, transport? })` returns `{ unmount }`.

## Tools

| Tool              | Who calls it | What it does                                                         |
| ----------------- | ------------ | -------------------------------------------------------------------- |
| one for each Flow | the model    | Opens the Flow. `table.book` becomes `table_book`. See [when it asks first](#what-needs-no-confirmation) |
| `flow_get`        | the model    | Reads an open Flow, and the child Flow it waits for                  |
| `flow_send_event` | the model    | Sends an event for the user; see [who confirms](#who-confirms)       |
| `flow_ui_event`   | the view     | Carries what the user does. Only there with a `view`; hosts hide it  |

A user only gets the tools of Flows they have permission for. A Flow with `contextRequires` is left
out, because an MCP host has no page context. `createMcpServer` throws a `FlowDefinitionError` when a
Flow's tool name is one of the three fixed ones.

Every result has the snapshot of the Flow as `structuredContent`, and a text for the model: title,
state, what the user can do next, and the data: the output, the context, and then the props. In the text,
output and context have up to 8,000 characters each and the props 16,000; longer texts and lists in them
are cut short and say so. What fails is a tool error with the error payload of
the Flow protocol as `structuredContent`, so the model can explain it or correct itself.

**The model reads all props and all machine context.** Leave out of them what it must not know.

## Whose Flow it is

MCP has no conversation id, so the server makes a thread for each user:

- **Signed in** (`resolveSession` returns a `userId`): one thread for each user, named with a keyed
  hash of the `userId`. The instance of somebody else is `INSTANCE_NOT_FOUND`, the same as one that
  never existed.
- **Anonymous** (`{}`): each Flow that is opened gets a thread of its own with a random name. The
  result tells it to the model, which passes it as `thread` to `flow_get` and `flow_send_event`.
  Whoever knows the name can use the Flow, so sign users in for anything that matters.

### A thread of your application

`resolveThread` places a caller in a thread that your application has already, so that what a model does
over MCP happens in the same conversation as the page the user looks at. It gets the same `authInfo` and
`request` as `resolveSession`:

<!-- sample setup
import { createMcpServer } from '@intentflow/mcp'
import type { FlowServer } from '@intentflow/server'
declare const flows: FlowServer
-->

```ts
// What your application gave to the program that calls: a token for one tab of one user
const runs = new Map<string, { userId: string; threadId: string }>()

const createMcp = createMcpServer({
  flows,
  name: 'coffee-shop',
  version: '1.0.0',
  resolveSession: ({ authInfo }) => ({ userId: runs.get(authInfo?.token ?? '')?.userId }),
  resolveThread: ({ authInfo }) => runs.get(authInfo?.token ?? '')?.threadId,
})
```

- The caller acts in that thread and in no other. A `thread` that the model sends is ignored, and a view token
  counts only in the thread it was made for.
- The caller is not told the name of the thread. View tokens and confirmations, which a client can read, have a
  keyed hash in its place.
- Nobody else gets there through MCP, because naming the thread does not help.
- The session still comes from `resolveSession`. A Flow that a signed-in user opened needs that user's session,
  also when several users are placed in one thread. One that was opened without a user is open to all of them.
- Return undefined, and the caller gets the thread described above. An empty name, or one that starts with
  `mcp_anonymous_`, fails the call and goes to `onError`.
- **Never take the name from what the caller sends**, such as a header or a query, unless you check that it may
  have that thread.
- With the same `FlowServer` object in one process, `flows.watch({ threadId, session })` shows the application
  what was done here.

`secret` signs the names that the server makes, the view tokens and the confirmations. Without one, the
process makes one up. Set it when several processes serve the same users, or when your store outlives the
process.

## Who confirms

A model must not place an order because it misread a sentence. So an event with consequences is only
applied when the server can tell that the user wants it:

1. **From the view.** The result that opens a Flow carries a signed token for that instance in
   `_meta`, which hosts give to the view and not to the model. `flow_ui_event` checks it on every
   call. With a valid token the event is what the user clicked, and is applied. Without one it is
   refused. It counts for the Flow as the view shows it: when the model has changed the Flow since, the
   click is refused with `STATE_CONFLICT`, the view shows the new state, and a second click goes through. A host that does not declare MCP Apps gets no tokens and cannot use `flow_ui_event`, because
   it may show both to its model.
2. **From the model** (`flow_send_event`), an event that
   [has consequences](#what-needs-no-confirmation) is put to the user through the host (elicitation), and
   applied when they agree. The question names every value of the event; a long text in it
   may be cut short, and says so. An event with more values than fit in a question is refused. The answer
   only counts for that event, on the Flow as it was shown, for ten minutes. If the Flow changes before
   the event is applied, the model gets `STATE_CONFLICT`.
3. **From the model, in a host that cannot ask**, such an event is refused with `PERMISSION_DENIED`, and the
   model is told to ask the user to use the Flow, or the application itself when the host shows no Flows.
   The same happens when the host closes the question without an answer (the elicitation action `cancel`), as
   a program does that has nobody to ask. Only a `decline`, or an answer without the yes, is a no: the
   model is then told that the user did not confirm.

### What needs no confirmation

An event from the model is applied without a question when it has no consequences: when it runs no event
handler that may change something. In one Flow, "make it large" can go through while "place the order" is
asked about. An event has consequences when

- its Flow has a handler for it,
- it can end the Flow, and the Flow above that waits for it has a `done.*` handler, or can end by that itself
  while the next one above has one, and so on up, or
- it can start a child Flow, in this Flow or in the next step of one above, and any registered Flow has a
  `done.*` handler.

This is the rule of `hasConsequences` in `@intentflow/server`, and it says yes in doubt. An event that needs no
confirmation is applied to the Flow as the server just read it; if that changed in between, the model gets
`STATE_CONFLICT`.

Handlers that only read do not count. Declare them where they are defined, with `readOnly: true` in
`defineEventHandlers`, or name the Flow here: `readOnlyFlows: ['order.track']`. The tools of Flows that have
only such handlers, or none, have `readOnlyHint: true`.

Opening a Flow needs no confirmation either, with one exception: a Flow whose first state starts a child Flow,
while any registered Flow has a `done.*` handler. That can run the handler before the user has done anything, so
the user is asked first, with the values the model gave: `Open Refund, with order number "A1"?` Where the host cannot
ask, or the user does not agree, nothing opens and the model gets `PERMISSION_DENIED`. The tool of such a Flow has `readOnlyHint: false` and
`destructiveHint: true`.

In a question, each value is named by the `title` of its schema, else by the start of its `description`, else by its
key.

`confirm: 'trust-host'` applies what the model sends without asking. Use it when the host itself has
the user approve each tool call.

This relies on the host. One that shows `_meta` to its model, or lets its model call tools with
`visibility: ['app']`, or answers elicitations by itself, takes the decision away from its user.

## What a host must support

| For                                   | The host needs                                                            |
| ------------------------------------- | ------------------------------------------------------------------------- |
| Flows as text                         | Tools                                                                     |
| Flows as components                   | MCP Apps, declared as a capability, with tool calls from the view, and `_meta` passed on to it |
| Events of the model with consequences | Form elicitation, on MCP 2026-07-28 or over a lasting connection as stdio |

- Over HTTP on an older revision, the server cannot see what the host can do. Events of the model
  with consequences are refused there, and the view tokens are sent whether or not the host shows Flows.
- A host that supports `ui/update-model-context` tells the model what the user did. In others the model
  has to call `flow_get`; its instructions say so.
- The view hears nothing when the model sends an event. It asks again when the user comes back to the
  page or acts.

## Options

| Option           |                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------- |
| `flows`          | The Flow server                                                                    |
| `name`           | Name of the MCP server                                                             |
| `version`        | Version of the MCP server                                                          |
| `resolveSession` | `({ authInfo, request }) => Session`; over stdio both are undefined                |
| `resolveThread`  | `({ authInfo, request }) => string \| undefined`, also as a promise: a [thread of your application](#a-thread-of-your-application) for this caller |
| `view`           | `{ html, csp?, permissions?, domain?, prefersBorder? }`. Without it, text only     |
| `confirm`        | `'user'` (default) or `'trust-host'`; anything else throws a `RangeError`          |
| `readOnlyFlows`  | intentIds of Flows whose handlers only read, besides those declared `readOnly`     |
| `secret`         | At least 32 bytes                                                                  |
| `onError`        | Gets what broke inside a tool, which the model does not see, and results that are too long for a host; default `console.error` |
