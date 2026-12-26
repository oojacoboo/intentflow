# Deployment

An IntentFlow server is one function: `(request: Request) => Promise<Response>`. Give it to whatever serves
your application. This is `agent.ts`, which the samples below import:

<!-- sample file registry.ts
import { createCoffeeShopFlows } from 'repo/examples/coffee-shop/server/registry.ts'
export const registry = createCoffeeShopFlows().registry
-->

<!-- sample file sessions.ts
export declare const sessions: { find(token: string): Promise<{ userId: string } | undefined> }
-->

```ts [agent.ts]
import { FlowError } from '@intentflow/core'
import { createAgentHandler, createFlowServer } from '@intentflow/server'
import { registry } from './registry.ts'
import { sessions } from './sessions.ts'

export const flows = createFlowServer({
  registry,
  onError: (error, info) => console.error(info, error),
})

export const agent = createAgentHandler(flows, {
  async resolveSession(request) {
    const token = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
    if (!token) return {}
    const session = await sessions.find(token)
    if (!session) throw new FlowError('AUTH_REQUIRED', 'Please sign in again.')
    return { userId: session.userId }
  },
})
```

## Serving It

On Node, with [Hono](https://hono.dev):

```ts
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { agent } from './agent.ts'

const app = new Hono()
app.post('/agent', bodyLimit({ maxSize: 1024 * 1024 }), (context) => agent(context.req.raw))

serve({ fetch: app.fetch, port: 4101 })
```

In a Next.js route handler, `app/agent/route.ts`:

```ts
import { agent } from './agent.ts'

export const POST = agent
```

On Bun, Deno and Cloudflare Workers:

```ts
import { agent } from './agent.ts'

export default { fetch: agent }
```

`@intentflow/server` uses nothing from Node, so all of these should load it. Only Node has been run, which is what the
example's server uses.

Whatever you use has to:

- **Stream the response.** Each request is answered with server-sent events, and the first snapshot goes out
  before the handler has finished. The headers ask nginx and caches not to hold events back. Turn off response
  buffering in other proxies yourself.
- **Allow for silence.** After 15 seconds without an event the server sends a comment to keep the connection
  open (`keepAliveMs`). A proxy with a shorter timeout needs a shorter interval, and `Infinity` sends none.
- **Limit the size of the body.** The handler has read it before it could object. One megabyte is plenty.
- **Let handlers finish.** When the user leaves, the server still finishes the handler that has started, and saves
  the result. A platform that stops your code as soon as the connection closes breaks that. Before a deploy
  stops a process, wait up to `handlerTimeoutMs`.
- **Allow for long answers**, if you have an [agent](agents.md). One may take up to 5 minutes (`agentTimeoutMs`), and
  serverless platforms and proxies often end a request sooner. Set `agentTimeoutMs` below their limit, so that the user
  gets a sentence and not a broken connection.

Every action of the user is a request of its own, and nothing stays open between them. So there are no sticky
connections to plan for.

## The Store

A Flow instance has to live somewhere between two requests. `createMemoryStore()` is the default: it keeps
instances in the process, and forgets them when the process stops. That is enough for a demo, a test, or one
process whose users can start over.

For anything else, implement `InstanceStore` on the database you have. It has five methods:

| Method | Must do |
|---|---|
| `get(instanceId)` | Return the record, or `undefined`. It may be expired; the server checks |
| `create(record)` | Save a new record |
| `update(record, expectedRevision)` | Save **only if** the stored revision is still `expectedRevision`, in one atomic step. Return whether it did |
| `listByThread(threadId)` | Return every record of the thread |
| `delete(instanceId)` | Remove it |

`update` is the one that matters. If it reads the revision first and writes afterwards, two requests can both
win, and one change is lost. In SQL it is one statement with the revision in its `WHERE`, as in
this `sqlite-store.ts`:

```ts [sqlite-store.ts]
import { DatabaseSync } from 'node:sqlite'
import type { InstanceRecord, InstanceStore } from '@intentflow/server'

export function createSqliteStore(path: string): InstanceStore & { deleteExpired: () => void } {
  const database = new DatabaseSync(path)
  database.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS flow_instance (
      instance_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      record TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS flow_instance_thread ON flow_instance (thread_id);
  `)
  const read = (row: Record<string, unknown>) => JSON.parse(String(row['record'])) as InstanceRecord

  return {
    async get(instanceId) {
      const row = database
        .prepare('SELECT record FROM flow_instance WHERE instance_id = ?')
        .get(instanceId)
      return row && read(row)
    },
    async create(record) {
      const { instanceId, threadId, revision, expiresAt } = record
      database
        .prepare('INSERT INTO flow_instance VALUES (?, ?, ?, ?, ?)')
        .run(instanceId, threadId, revision, expiresAt, JSON.stringify(record))
    },
    async update(record, expectedRevision) {
      const { instanceId, revision, expiresAt } = record
      const { changes } = database
        .prepare(
          `UPDATE flow_instance SET revision = ?, expires_at = ?, record = ?
           WHERE instance_id = ? AND revision = ?`,
        )
        .run(revision, expiresAt, JSON.stringify(record), instanceId, expectedRevision)
      return Number(changes) === 1
    },
    async listByThread(threadId) {
      return database
        .prepare('SELECT record FROM flow_instance WHERE thread_id = ?')
        .all(threadId)
        .map(read)
    },
    async delete(instanceId) {
      database.prepare('DELETE FROM flow_instance WHERE instance_id = ?').run(instanceId)
    },
    /** For a job that runs now and then */
    deleteExpired() {
      database
        .prepare('DELETE FROM flow_instance WHERE expires_at < ?')
        .run(new Date().toISOString())
    },
  }
}
```

Pass it as `createFlowServer({ registry, store: createSqliteStore('flows.db') })`.

The same design works on PostgreSQL or MySQL, where several machines can share the table: one `UPDATE` with the
revision in its `WHERE`, and the number of changed rows as the answer. The code above needs changes for them.
`PRAGMA` is SQLite's own, and each driver has its own calls and placeholders (`$1` for PostgreSQL's `pg`). MySQL
needs a `VARCHAR` with a length for `instance_id` and `thread_id`, because it cannot index a whole `TEXT`; a
larger type than `TEXT` for `record`, which ends at 64 KB; and a plain `CREATE INDEX` that runs once, because it
has no `IF NOT EXISTS` there. The project has no ready-made adapter for any database, and only the SQLite one on
this page was run.

- A record is plain JSON and holds the props, the machine's context and the `userId`. Treat it as you treat that
  data elsewhere.
- `processedEvents` in the record is how the server knows a repeated event, and whose change made a revision. Keep the
  record whole: a store that saves only some of its fields breaks both.
- An instance expires 30 minutes after its last change (`instanceTtlMs`). The server refuses an expired one, and
  the store has to delete it.

## Several Processes

IntentFlow has been tested in one process, where tests run two Flow servers that share a store. It has not been
run with several processes. The design for them is this:

- **Any process can take any request**, as long as they share a store.
- **Two changes at the same moment**: `update` lets one win. The other is applied to the new state when the
  machine still takes it there, and fails with `STATE_CONFLICT` or `INVALID_TRANSITION` otherwise.
- **The same event twice**: the instance remembers the last 50 `eventId`s, and the event is saved before its
  handler runs. So the handler starts in one process only, provided that `update` is atomic.
- **A payment twice**: that protects the start of the handler, not the call inside it. A provider can take the
  payment and its answer get lost. Pass the `idempotencyKey` on, and a second attempt with it does not charge
  again. It is made from the instance, the event and its `eventId`. A new click has a new key.
- **A process that stops in the middle of a handler** leaves the Flow in its waiting state, such as
  `cancelling`, until it expires or the user closes it. No other process takes the handler over, not even when
  the event is sent again. For work that matters, let that state
  accept an event whose handler looks up how the work ended, as `REFRESH` does in the example's `order.track`.
- **A reload during a payment**: `sync` waits for handlers of its own process only. If another one is at work, the
  user sees the waiting state until the client asks again.

[Building Flows](building-flows.md#2-the-server-part) shows the key in a handler.

## Sessions

`resolveSession` turns a request into `{ userId?, roles?, scopes?, features? }`. It runs for every request, so a
user who signs out loses access with the next click.

- Return `{}` for a visitor who is not signed in. Flows with `permissions: { auth: 'authenticated' }` are not offered to
  them.
- Throw a `FlowError('AUTH_REQUIRED', ...)` to answer 401 before anything runs.
- Never read the user from the body of the request. The client writes that.

An instance belongs to the `userId` that opened it. For an anonymous visitor the thread id is the only
protection, so it must be long and random. The client makes such an id itself; if you make your own, use
`crypto.randomUUID()`.

## An Agent in Production

An [agent](agents.md) calls a model several times for one message, on your account. These are the settings that matter.

### Keys

- The key of the provider belongs in the environment of the server, from your platform's secret store. No browser needs
  it, and IntentFlow never sends it to one.
- Use a key of its own for each environment, so that one can be replaced without the others.
- A product needs an API key. Anthropic does not permit an application to route its users' requests through a Claude
  subscription; [its terms](https://code.claude.com/docs/en/legal-and-compliance) say what a subscription is for. The
  example's Claude Code option is for one developer on one computer.

### Cost

Each step of an agent sends the instructions, the tools, the conversation and all results so far again. So a message with
five steps costs more than five single calls would. IntentFlow counts no tokens and keeps no budget for you. What limits
a message:

| Setting | Limits | Default |
|---|---|---|
| `maxSteps` of `aiSdkAgent` | Model calls for one message | 8 |
| `settings.maxOutputTokens` | What the model may write in one call | The most the model can, with `@ai-sdk/anthropic` |
| `settings.maxRetries` | Repeats of a call that failed | 2 |
| `maximumToolCalls` of `createFlowServer` | Tool calls for one message, yours and those for the Flows together | 50 |
| `maxHistory` of `aiSdkAgent` | Earlier messages in each call | 20, with up to 4000 characters of each and 40,000 of all together |
| `maximumPromptLength` of `createFlowServer` | Characters of one message | 4000 |
| `agentTimeoutMs` of `createFlowServer` | Time for one message | 5 minutes |
| `includeFlowData: false` | Leaves out what the Flows show | Included |

`agent-flows.ts` sets some of them:

```ts [agent-flows.ts]
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { registry } from './registry.ts'

export const flows = createFlowServer({
  registry,
  maximumPromptLength: 1000,
  agentTimeoutMs: 60_000,
  agent: aiSdkAgent({
    model: anthropic('claude-sonnet-5-6'),
    maxSteps: 5,
    maxHistory: 10,
    settings: { maxOutputTokens: 2000, maxRetries: 1 },
  }),
})
```

The earlier messages come from the client, so an agent or a matcher of your own has to cut them itself: it gets all that the
client sent, at any length.

Nothing here limits how many messages a user sends. Put a limit for each user in front of the endpoint, and take fewer
messages from visitors who are not signed in. Set a spend limit at the provider as well, as the one that holds when all
else fails; at Anthropic a workspace can have one,
set in the [Console](https://platform.claude.com/docs/en/manage-claude/workspaces#setting-workspace-limits).

Prices for a million tokens in December 2026, for prompts under 100,000 tokens: `claude-opus-5-6` $4 in and $20 out,
`claude-sonnet-5-6` $2 and $10, `claude-haiku-5-5` $0.10 and $0.50
([Anthropic](https://platform.claude.com/docs/en/about-claude/models/overview)); `gpt-6.2-sol` $2 and $10
([OpenAI](https://developers.openai.com/api/docs/models)). Check them there before you count on them.

### What Leaves Your Server

- **To the provider:** what the user writes, and what their Flows show, unless you set `includeFlowData: false`. Also
  everything your own tools return. [Agents](agents.md#what-is-sent-to-the-models-provider) has the list. Your privacy
  notice has to cover it.
- **How long the provider keeps it** depends on the provider, the model and your contract. Claude Opus 5.6, for example,
  needs an account with [30 days of data
  retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements),
  with exceptions that this page names, and refuses requests otherwise.
- **To the browser:** the input and the result of every tool call, your own tools included.

### What It May Do

Leave `consequentialEvents` at `'shown'`, or set `'never'` where only a click should count. `'always'` lets a model place
an order that nobody has looked at. The rule covers Flows and not your own tools, so give those no way to change
anything.

With `'shown'`, the client has to say what the user was looking at. `@intentflow/react` does. For users of another client
that does not, the agent sends no event with consequences; [Agents](agents.md#shown-the-user-has-seen-it) has the details.

## Other Origins

Serve the agent from the same origin as the application if you can. Then there is nothing to set up. Otherwise name
the origins that may call it:

```ts
import { createAgentHandler } from '@intentflow/server'
import { flows } from './agent.ts'

export const handler = createAgentHandler(flows, {
  cors: {
    origin: ['https://shop.example.com'],
    // Request headers beside content-type
    headers: ['authorization'],
    // For cookies; needs named origins
    credentials: true,
  },
})
```

CORS is off by default. Route `OPTIONS` to the handler as well, because it answers the browser's preflight
request. It takes only `application/json`, which a form on another site cannot send.

## Before You Go Live

- Leave `debug` off. It sends causes and details to the client.
- Send `onError` to your error tracking. A refusal, such as a wrong payload, does not go there; a fault of
  your code does. In the browser, `onCaughtError` of React's `createRoot` hears of a Flow's component that failed.
- Keep model keys on the server. The browser never needs one.
- With a model, go through [Cost](#cost) and [What Leaves Your Server](#what-leaves-your-server).
- Put a rate limit in front of the endpoint. IntentFlow has the error code `RATE_LIMITED` for your own use and
  limits only the length of a prompt and the tool calls of one message by itself.
- After a deploy that changed a machine, instances whose state no longer exists are hidden from the user and
  reported to `onError`. There are no migrations for them. Keep the old states for as long as instances live, or
  accept that open Flows are lost.

## How the Website Is Deployed

<https://intentflow.ing> will have the home page and these pages, as static files on GitHub Pages. The coffee shop is not on
it: that needs a server, and runs on your own computer with `make start`. `make build-site` builds the website, and
[the README of the site](../../site/README.md#deploying) has the workflow, the DNS records and the settings.
