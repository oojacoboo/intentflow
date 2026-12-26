# @intentflow/mcp

Serves the Flows of an [IntentFlow](https://github.com/oojacoboo/intentflow) application as
[MCP](https://modelcontextprotocol.io) tools: each intent, such as `order.place`, gets a tool that opens its
Flow. In a host with [MCP Apps](https://github.com/modelcontextprotocol/ext-apps), the user sees and uses the
same components as in your own application. In any other host, the model gets each Flow as text.

It was tested with the official MCP SDK as the client, and with the bridge that hosts are built with. **It has not
been tried in Claude, ChatGPT or any other product.** Where this page says what a host does, that comes from the
specification or from the vendor's documentation.

- `@intentflow/mcp` makes the MCP server from your registry. It uses nothing from Node.
- `@intentflow/mcp/view` shows the Flows inside the host, and runs them there. You bundle it with your definitions and
  components into one HTML file.

The MCP server is one more client of your API. It keeps no Flow between two calls and needs no store: a Flow lives in the
view that shows it, and what must not be lost is in your API.

## Installing

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, these will do:

For the server, and for `@modelcontextprotocol/node` only when you serve it over HTTP on Node:

```
npm install @intentflow/mcp @intentflow/core @modelcontextprotocol/server xstate zod
npm install @modelcontextprotocol/node
```

For the view, which a server that is text only can do without:

```
npm install @intentflow/react react react-dom
npm install --save-dev vite @vitejs/plugin-react vite-plugin-singlefile
```

## A Complete Server

The definition is on its own, because the view needs it too:

<!-- sample file booking-flow.ts -->

```ts
import { defineFlow } from '@intentflow/core'
import { setup } from 'xstate'
import * as z from 'zod'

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
```

The registry has what a Flow does, by your API. A function makes it for each caller, so that the API sees who is asking:

<!-- sample file registry.ts -->

```ts
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/core/runtime'
import * as z from 'zod'
import { bookingFlow } from './booking-flow.ts'

/** The Flows, with your API as the user that the token belongs to */
export function createBookingRegistry(apiToken: string) {
  async function request(path: string, init: RequestInit = {}): Promise<unknown> {
    const headers = new Headers(init.headers)
    headers.set('authorization', `Bearer ${apiToken}`)
    const response = await fetch(`https://api.example.com${path}`, { ...init, headers })
    if (!response.ok) throw new Error(`${path} answered with ${response.status}`)
    return response.json()
  }

  return createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    flows: [
      {
        flow: bookingFlow,
        intent: defineIntent({ flow: bookingFlow, examples: ['Book a table for four'] }),
        hydrator: defineHydrator({
          flow: bookingFlow,
          async hydrate({ entities: { guests } }) {
            const free = await request(`/tables/free?guests=${guests}`)
            return { guests, table: z.object({ table: z.string() }).parse(free).table }
          },
        }),
        handlers: defineEventHandlers({
          flow: bookingFlow,
          handlers: {
            async CONFIRM({ props, idempotencyKey }) {
              await request('/bookings', {
                method: 'POST',
                // Your API answers a key that it knows with what it did the first time
                headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
                body: JSON.stringify(props),
              })
            },
          },
        }),
      },
    ],
  })
}
```

The MCP server. `createMcpServer` returns a factory, and the SDK calls it for each connection or
request:

<!-- sample file mcp.ts -->

```ts
import { readFile } from 'node:fs/promises'
import { createMcpServer, type McpServerOptions } from '@intentflow/mcp'

const html = await readFile(new URL('./dist/view/index.html', import.meta.url), 'utf8')

export const createMcp = (options: Pick<McpServerOptions, 'registry' | 'resolveSession'>) =>
  createMcpServer({
    ...options,
    name: 'coffee-shop',
    version: '1.0.0',
    view: { html },
    // At least 32 random bytes. Leave it out while one process will do
    secret: process.env.MCP_SECRET,
  })
```

Over stdio, for a host that starts your server as a program:

```ts
import { userInfo } from 'node:os'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createMcp } from './mcp.ts'
import { createBookingRegistry } from './registry.ts'

// Whoever started the process is the user. Write nothing to stdout, it carries the protocol
serveStdio(
  createMcp({
    registry: createBookingRegistry(process.env.API_TOKEN ?? ''),
    resolveSession: () => ({ userId: userInfo().username }),
  }),
)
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
import * as z from 'zod'
import { createMcp } from './mcp.ts'
import { createBookingRegistry } from './registry.ts'

const userSchema = z.object({ userId: z.string(), apiToken: z.string() })

const mcp = createMcpHandler(
  createMcp({
    registry: ({ authInfo }) => createBookingRegistry(userSchema.parse(authInfo?.extra).apiToken),
    resolveSession: ({ authInfo }) => ({ userId: userSchema.parse(authInfo?.extra).userId }),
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

`mcp.fetch` takes a `Request` and returns a `Response`, so on Bun, Deno, Hono or an edge worker you
need neither `node:http` nor `toNodeHandler`. Authentication belongs in front of the handler: when
`resolveSession` or the function for the registry throws, the whole request fails. For a server on localhost without
authentication, check `Host` and `Origin` with `localhostHostValidation()` and `localhostOriginValidation()` of
`@modelcontextprotocol/node`, or any website the user visits can call it.

The factory returns the `McpServer` of the SDK, so you can add tools, resources and prompts of your own to it. A tool that
reads something, such as the user's usual order, helps the model to fill in the input of a Flow.

## The View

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
import { bookingFlow } from '../booking-flow.ts'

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

mountFlowView({
  flows: [bookingFlow],
  registry: createClientRegistry({ 'table.book': Booking }),
})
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
server registers the page as a `ui://` resource and links it to the tools. The address contains a hash of the page,
because hosts cache it.

- Import definitions and components only. Hydrators, event handlers and credentials stay in the MCP server.
- If your components load images, list the origins:
  `view: { html, csp: { resourceDomains: ['https://images.example.com'] } }`. `permissions`, `domain`
  and `prefersBorder` go to the host the same way.
- A host forbids `eval`. Zod tries it once and works without it, but a browser can report the attempt as an
  error. To avoid that, call `z.config({ jitless: true })` in a module that `view/main.tsx` imports first.
- The page takes over the host's theme (`data-theme` and `color-scheme` on `<html>`), its CSS
  variables such as `--color-text-primary`, its fonts and its size limits.
- The page is as high as its content. Don't give `mountFlowView` a `container` that opens modals or
  sheets: they have no room there. Every Flow in a view has `displayMode: 'inline'`, children and follow-ups included. A
  `container` is where a theme provider goes.
- `useRenderContext().platform` is `mcp`, for a component that wants to look different here.
- Keep the props small. Claude replaces a tool result of more than about 150,000 characters with a file,
  and then the view does not open. `onError` hears of every result that is longer. Load a long list in
  parts, or show the first entries.

`mountFlowView({ flows, registry, container?, strip?, fallbacks?, element?, transport? })` returns `{ unmount }`.

### What Runs Where

The machine of a Flow runs in the view. A press that has no event handler is applied there, and nothing is sent. A press
that has one calls the tool `flow_ui_run` through the host, which runs the handler in the MCP server and returns its answer.
When that call fails, the Flow goes back to where it was and shows the error. The next press has the same idempotency
key.

- After each change the view tells the host how its Flows stand (`ui/update-model-context`), half a second after the last
  one. A host hands that to the model with the user's next message, or when the model asks. So the model can be behind.
  When it then opens the Flow again, what the user pressed last is lost.
- A host that does not take it leaves the model with what the tool result said.
- `useIntentFlow().prompt` in a component puts the text into the conversation of the host, as the user's.
- A host that drops the `_meta` of a result leaves the view without the credentials to call `flow_ui_run`. It then only shows
  the Flow: `can` is false for every event.

### When a Host Draws a Card Again

A host sends the tool result again when it draws a view again, and not what the user did since. So the view keeps its Flows:

1. In the view state of the host, where the host has one. When the host says that it is read-only, as in a shared
   conversation, the view only shows its Flow.
2. Otherwise in `localStorage`, for the last 20 cards.
3. With neither, the card is shown as it was opened, and an order that was placed has its button again. The keys start again
   too, so a press sends the key of the first time, and an API that knows its keys gives the first answer again. This is
   true for a refusal too: when a payment was declined at first and went through at the second try, the first press shows the
   declined payment again, and the second one the receipt.

This is a convenience and no promise, by us or by a host. Never rely on it for what must not be lost.

### Older Cards

A host draws one view for each tool call, and cannot be told to remove one. When the cards of one app can hear each other, in
`localStorage` and over a `BroadcastChannel`, an older card makes room by itself:

- **It closes** when a newer one takes its place, and shows "There is a newer one below." That is when the model names it in
  `replaces`, or when the newer one is of the same intent with the same `instanceKey` of its hydrator. A Flow that is
  finished does not close. One whose handler is at work shows how that ends, and closes then if it is still open.
- **It collapses** to one line when you pass a `strip`, by the `collapseOn` in the `meta` of its definition: `same-flow`
  (the default) when a newer Flow of the same intent opens, `any-flow` when any newer one does, `never` not at all.
  Without a `strip`, nothing collapses.

```tsx
import { mountFlowView, type FlowViewStripProps } from '@intentflow/mcp/view'
import { createClientRegistry } from '@intentflow/react'

function Strip({ snapshot, isCollapsed, onToggle }: FlowViewStripProps) {
  return (
    <button aria-expanded={!isCollapsed} aria-controls={snapshot.instanceId} onClick={onToggle}>
      {snapshot.title}
    </button>
  )
}

mountFlowView({ flows: [], registry: createClientRegistry({}), strip: Strip })
```

- The strip is there from the first time the Flow collapses, inside the `container`. The Flow stays mounted below it, in an
  element with its `instanceId` as the id that is `hidden` while it is collapsed.
- **No host promises that cards hear each other.** The specification asks a web host to let them, and Claude's documentation
  names this way. We tried it in neither Claude nor ChatGPT. Where it does not work, nothing closes or collapses. An older card
  then keeps its button, and a press on it is the user's own.
- ChatGPT names the conversation in `_meta["openai/session"]`, and cards of another one do not count then. Where one origin
  serves several conversations and nothing names them, a card can collapse because of another conversation. A press on its
  strip opens it. `replaces` closes nothing by mistake, because an `instanceId` is unique.

## Tools

| Tool              | Who calls it | What it does                                                         |
| ----------------- | ------------ | -------------------------------------------------------------------- |
| one for each Flow | the model    | Opens the Flow. `table.book` becomes `table_book`. See [when it asks first](#what-needs-no-confirmation) |
| `flow_send_event` | the model    | Opens a Flow and sends events in it; see [below](#events-from-the-model) |
| `flow_ui_run`     | the view     | Runs one hydrator or one event handler. Only there with a `view`; hosts hide it from the model |

A user only gets the tools of Flows they have permission for. A Flow with `contextRequires` is left
out, because an MCP host has no page context. `createMcpServer` throws a `FlowDefinitionError` when a
Flow has the tool name `flow_send_event` or `flow_ui_run`.

Every result has the snapshot of the Flow as `structuredContent`, and a text for the model: title,
state, what the user can do next, and the data: the output, the context, and then the props. In the text,
output and context have up to 8,000 characters each and the props 16,000; longer texts and lists in them
are cut short and say so. What fails is a tool error with the code and the message as `structuredContent`, so the model can
explain it or correct itself.

**The model reads all props and all machine context.** Leave out of them what it must not know.

### Changing a Flow That Is Open

A model that wants to change an open Flow calls its tool again with the whole input as it should be now, and names the
`instanceId` of the old one in `replaces`. The result is a new card, and the old one closes when the host allows it. The
MCP server holds no Flow, so it cannot check the id: a wrong one closes nothing.

### Events From the Model

Nobody but the view holds a Flow, so `flow_send_event` says all that leads to it: the tool, its whole input, and the events in
order.

```json
{
  "tool": "order_place",
  "input": { "drink": "latte" },
  "events": [{ "event": "SELECT_PAYMENT", "payload": { "id": "gift-card" } }, { "event": "CONFIRM" }],
  "replaces": "flow-1",
  "unmatched": [],
  "confidence": 1
}
```

The MCP server opens the Flow with what your API says now, applies the events, and returns it like a Flow that was opened. Only
the last event may have consequences. An event that opens another Flow is refused.

### When a Call Does Not Fit

The tools that open a Flow, and `flow_send_event`, have two more fields, both required: `unmatched`, what the user asked for that
the input does not hold, and `confidence`, from 0 to 1. When something is unmatched, or the confidence is below
the minimum, nothing happens and the model gets `NEEDS_CLARIFICATION` with the advice to ask the user. That comes before any
[confirmation](#who-confirms). The limits are `minimumConfidence` and `whenUnmatched` of `createMcpServer` and of each intent.
A call without the two fields does nothing, and says what is missing.

## Who Confirms

A model must not place an order because it misread a sentence. So an event with consequences is only
applied when the user wants it:

1. **From the view.** The result that opens a Flow carries a signed token of its caller in `_meta`, which hosts give to the view
   and not to the model. `flow_ui_run` checks it on every call. Without it, or with the one of another user, the call is
   refused, and so is every call of a host that states its capabilities without MCP Apps among them.
2. **From the model** (`flow_send_event`), an event that [has consequences](#what-needs-no-confirmation) is put to the user
   through the host (elicitation), and applied when they agree. The question names every value of the event and all that the
   Flow shows, and nothing in it is cut short. The answer counts for that call by that user, for ten minutes. When the
   Flow is different by then, for example because a price has changed, the user is asked again.

   With `describeFlow` the question says what the Flow shows in words of your own, such as "1 × Latte, large. Total $5.25,
   paid with Visa ending 4242." in place of every prop by its name. Then it is up to you that these words name everything the
   user agrees to: what you leave out, they never see. A change in what you left out asks them again all the same.
3. **In a host that cannot ask**, or when the question would be longer than the 4,000 characters that Claude takes, the Flow comes
   back as a card with everything before the last event done, and the user presses the button there. In a host that
   shows no Flows either, the call is refused with `PERMISSION_DENIED`, and the model is told to send the user to your
   application.

When the host closes the question without an answer (the elicitation action `cancel`), as a program does that has nobody to
ask, nothing happens, and the model is told that it still needs the user's yes. Only a `decline`, or an answer without the yes,
is a no.

- **Keep the time of now, and anything random, out of the props.** The Flow would be a different one each time, and the user
  would be asked without end.
- One yes has one idempotency key, however often the answer arrives.
- When a handler breaks or takes too long, nobody knows whether your API did it. The user then gets the card as it was before
  the event, with a sentence about that, and a press there has the same key. In a host that shows no Flows, the model is told not
  to send it again and to have the user look in your application. A refusal of your API, such as `RATE_LIMITED`, is passed on.
- The model may not know yet that the user has ordered in the card. When it then sends the order again, the user is asked, and a yes
  makes a second order: the two cards have two keys, so your API cannot tell.

### What Needs No Confirmation

An event from the model is applied without a question when it has no consequences: when it runs no event
handler that may change something. In one Flow, "make it large" can go through while "place the order" is
asked about. This is the rule of `hasConsequences` in `@intentflow/core/runtime`, and it says yes in doubt.

Handlers that only read do not count. Declare them where they are defined, with `readOnly: true` in
`defineEventHandlers`, or name the Flow here: `readOnlyFlows: ['order.track']`. The tools of Flows that have
only such handlers, or none, have `readOnlyHint: true`.

Opening a Flow needs no confirmation either, with one exception: a Flow whose first state starts a child Flow,
while any registered Flow has a `done.*` handler. That can run the handler before the user has done anything, so
the user is asked first, with the values the model gave: `Open Refund, with order number "A1"?` Where the host cannot
ask, or the user does not agree, nothing opens and the model gets `PERMISSION_DENIED`. The tool of such a Flow has
`readOnlyHint: false` and `destructiveHint: true`.

In a question, each value is named by the `title` of its schema, else by the start of its `description`, else by its
key.

`confirm: 'trust-host'` applies what the model sends without asking. Use it when the host itself has
the user approve each tool call. Then nobody but the host stands between a repeated call and a second order:

- A call with `replaces` that a host sends twice has one idempotency key. So the same call with the same `replaces` counts as one
  request, also when the user meant it twice.
- A call without `replaces` that a host sends twice makes two orders.

This relies on the host. One that shows `_meta` to its model and lets its model call tools with
`visibility: ['app']`, or answers elicitations by itself, takes the decision away from its user. What a caller may do at all
is for your API to decide.

## What a Host Must Support

| For                                   | The host needs                                                            |
| ------------------------------------- | ------------------------------------------------------------------------- |
| Flows as text                         | Tools                                                                     |
| Flows as components                   | MCP Apps, declared as a capability, with tool calls from the view, and `_meta` passed on to it |
| Events of the model with consequences | Form elicitation, on MCP 2026-07-28 or over a lasting connection as stdio. Otherwise the user presses the button in the card |

Over HTTP on an older revision, the server cannot see what the host can do. It takes such a host for one that shows views and
cannot ask.

## Options

| Option             |                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------- |
| `registry`         | The Flows, or a function `({ authInfo, request }) => FlowRegistry` that makes them for each caller. It runs for each HTTP request, and once for a connection over stdio |
| `name`             | Name of the MCP server. Cards of servers with one name count as one application    |
| `version`          | Version of the MCP server                                                          |
| `resolveSession`   | `({ authInfo, request }) => Session`; over stdio both are undefined                |
| `view`             | `{ html, csp?, permissions?, domain?, prefersBorder? }`. Without it, text only     |
| `confirm`          | `'user'` (default) or `'trust-host'`; anything else throws a `RangeError`          |
| `describeFlow`     | `(snapshot) => string \| undefined`: what the question before an event with consequences says about the Flow. Undefined lists its props and its context |
| `readOnlyFlows`    | intentIds of Flows whose handlers only read, besides those declared `readOnly`     |
| `secret`           | Signs the token of a view and the questions to the user; at least 32 bytes. Without one, each process makes up its own, and a card from before a restart can call nothing |
| `minimumConfidence` | From 0 to 1; default 0.5                                                          |
| `whenUnmatched`    | `'ask'` (default) or `'proceed'`                                                   |
| `onDecision`       | Hears of each judgement of a call, to tune the two limits by. It holds words of the user |
| `handlerTimeoutMs` | How long a hydrator or an event handler may take; default 60 seconds               |
| `onError`          | Gets what broke inside a tool, which the model does not see, and results that are too long for a host; default `console.error` |
