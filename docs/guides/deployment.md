# Deployment

An application with IntentFlow is your page, your API and, when a model answers, one endpoint. Nothing of IntentFlow is
stored on a server: the open Flows are in the page, and what must last is in your API's database. So there are no sessions
to share, nothing to clean up, and no process that a user has to come back to.

| Part | What it is | Needed |
|---|---|---|
| The page | Static files, with the Flows in them | Always |
| Your API | What you have, with the checks of [Your API](your-api.md) | Always |
| [The endpoint](#the-endpoint) | One route that asks a model | When a model answers on your page |
| [The MCP server](#the-mcp-server) | One more client of your API | When people use the Flows in Claude, ChatGPT or another host |

What the vendor in front of a host or a phone asks for is in [Where Your Flows Can Run](../targets/README.md), with a
page for each target.

## The Page

Build it as you build any page, and serve the files from anywhere. A few things to know:

- **What is in the bundle can be read by anyone**: definitions, example requests, hydrators, handlers, and the texts and
  prices in them. No secret belongs there.
- **An open tab runs the version it loaded.** After a deploy, old pages still send their requests in the old form for a
  while, and an app on a phone for much longer. Change your API so that it takes both, as for any client.
- **With a `storage`, Flows outlast a deploy.** One whose state no longer exists is left out, and `onError` hears of it.
  The props are not checked again, so give the Flow another `version` when you change their shape: those that were kept
  with another one are left out too. There are no migrations.
- **Each client reports its own faults.** `onError` of `createFlowClient` gets what broke, with its cause. Send it to your
  error tracking, because no server sees it. A refusal, such as an event that is not possible now, does not go there. A
  component that failed goes to `onCaughtError` of React's `createRoot`.

The runtime costs size. A page with a Flow, a component, `FlowHost` and `agUiAgent` comes to about 200 kB with gzip,
React, XState, Zod and the AG-UI client included.

## Your API

[Your API](your-api.md) has the six points. Two of them are easy to forget before going live: keep idempotency keys in the
database and not in the memory of a process, and limit the rate for each user.

## The Endpoint

`createAgentHandler` returns one function: `(request: Request) => Promise<Response>`. Give it to whatever serves
your application. This is `endpoint.ts`, which the samples below import:

<!-- sample file sessions.ts
export declare const sessions: { find(token: string): Promise<{ userId: string } | undefined> }
-->

<!-- sample file limits.ts
export declare const limits: { take(userId: string): Promise<boolean> }
-->

```ts [endpoint.ts]
import { anthropic } from '@ai-sdk/anthropic'
import { FlowError } from '@intentflow/core'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { limits } from './limits.ts'
import { sessions } from './sessions.ts'

export const endpoint = createAgentHandler(
  aiSdkAgent({
    model: anthropic('claude-sonnet-5-6'),
    instructions: 'You work for a coffee shop that takes orders for pickup. Answer briefly.',
    maxSteps: 4,
    maxHistory: 10,
    settings: { maxOutputTokens: 2000, maxRetries: 1 },
  }),
  {
    maximumInputLength: 200_000,
    agentTimeoutMs: 60_000,
    async resolveSession(request) {
      const token = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
      const session = token === undefined ? undefined : await sessions.find(token)
      if (!session) throw new FlowError('AUTH_REQUIRED', 'Please sign in to ask.')
      if (!(await limits.take(session.userId))) {
        throw new FlowError('RATE_LIMITED', 'That was a lot at once. Please wait a minute.')
      }
      return session
    },
  },
)
```

### Serving It

On Node, with [Hono](https://hono.dev):

```ts
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { endpoint } from './endpoint.ts'

const app = new Hono()
app.post('/agent', (context) => endpoint(context.req.raw))

serve({ fetch: app.fetch, port: 4101 })
```

In a Next.js route handler, `app/agent/route.ts`:

```ts
import { endpoint } from './endpoint.ts'

export const POST = endpoint
```

On Bun, Deno and Cloudflare Workers:

```ts
import { endpoint } from './endpoint.ts'

export default { fetch: endpoint }
```

`@intentflow/server` uses nothing from Node, so it is meant for any runtime that has `Request` and `Response`. The
example's server runs on Node.

Whatever you use has to:

- **Stream the response.** The answer is server-sent events, and the text of a model arrives a few words at a time. The
  headers ask nginx and caches not to hold events back. Turn off response buffering in other proxies yourself.
- **Allow for silence.** After 15 seconds without an event the endpoint sends a comment to keep the connection
  open (`keepAliveMs`). A proxy with a shorter timeout needs a shorter interval, and `Infinity` sends none.
- **Allow for long answers.** One request may take up to 5 minutes (`agentTimeoutMs`), and serverless platforms and
  proxies often end a request sooner. Set `agentTimeoutMs` below their limit, so that the user gets a sentence and not a
  broken connection.

One message takes a new request each time the model has called a tool of the page. Any process can answer each of them, so
there are no sticky connections to plan for, and a restart loses at most the answers that are being written.

### Who May Ask

**Each request costs you money**, and without `resolveSession` everyone who finds the endpoint can use your model.

- Throw a `FlowError('AUTH_REQUIRED', ...)` to answer 401 before anything runs. The page shows the message.
- Count the requests of each user there, as above, and answer `RATE_LIMITED`. IntentFlow counts nothing for you. The limits
  of `createFlowClient`, such as `maximumToolCalls`, are in the page, so they do not hold someone who calls the endpoint
  without it.
- Never read the user from the body of the request. The client writes that.
- **Set a spend limit at the provider**, as the one that holds when all else fails. At Anthropic a workspace can have one,
  set in the [Console](https://platform.claude.com/docs/en/manage-claude/workspaces#setting-workspace-limits).

The endpoint takes only `application/json`, which a form on another site cannot send, and refuses a message that claims to
come from the system or the developer.

### The Key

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
| `maxSteps` of `agUiAgent`, in the page | Requests for one message | 8 |
| `maxSteps` of `aiSdkAgent` | Model calls for one request, where the model uses your own tools | 8 |
| `settings.maxOutputTokens` | What the model may write in one call | The most the model can, with `@ai-sdk/anthropic` |
| `settings.maxRetries` | Repeats of a call that failed | 2 |
| `maxHistory` of `aiSdkAgent` | Earlier messages in each call | 20, with up to 4000 characters of each and 40,000 of all together |
| `maximumInputLength` of `createAgentHandler` | Characters of one request | 1,000,000 |
| `maximumPromptLength` of `createFlowClient`, in the page | Characters of one message | 4000 |
| `includeFlowData: false` of `createFlowClient`, in the page | Leaves out what the Flows show | Included |

Prices for a million tokens in December 2026, for prompts under 100,000 tokens: `claude-opus-5-6` $4 in and $20 out,
`claude-sonnet-5-6` $2 and $10, `claude-haiku-5-5` $0.10 and $0.50
([Anthropic](https://platform.claude.com/docs/en/about-claude/models/overview)); `gpt-6.2-sol` $2 and $10
([OpenAI](https://developers.openai.com/api/docs/models)). Check them there before you count on them.

### What Goes to the Provider

- What the user writes, and what their Flows show, unless you set `includeFlowData: false` in the client. Also
  everything your own tools return. [Agents](agents.md#what-is-sent-to-the-models-provider) has the list. Your privacy
  notice has to cover it.
- How long the provider keeps it depends on the provider, the model and your contract. Claude Opus 5.6, for example,
  needs an account with [30 days of data
  retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements),
  with exceptions that this page names, and refuses requests otherwise.

### What the Model May Do

Give it no tool of your own that changes something. Leave `consequentialEvents` at `'shown'`, or set `'never'` where only a
click should count. `'always'` lets a model place an order that nobody has looked at. [Agents](agents.md#who-may-press-what)
has the details.

### Another Origin

Serve the endpoint from the same origin as the page if you can. Then there is nothing to set up. Otherwise name
the origins that may call it:

```ts
import { createAgentHandler, type ModelAgent } from '@intentflow/server'

export const createEndpoint = (agent: ModelAgent) =>
  createAgentHandler(agent, {
    cors: {
      origin: ['https://shop.example.com'],
      // Request headers beside content-type
      headers: ['authorization'],
      // For cookies; needs named origins
      credentials: true,
    },
  })
```

CORS is off by default. Route `OPTIONS` to the endpoint as well, because it answers the browser's preflight request.

## The MCP Server

It is a client of your API that runs on your side, and it keeps no Flow between two calls. Over HTTP it needs:

- **A sign-in with OAuth**, in front of the handler, and a token of your API for the user who asks. Never pass on the token
  that the host sent.
- **A `secret`**, when several processes serve the same users, or when cards should still work after a restart. It signs what
  a card brings back. Without one, each process makes up its own.
- **The view**, one HTML file with your definitions and components.

[MCP Integration](mcp-integration.md) has all of it, and what each host allows.

## Before You Go Live

- Send requests to your API without the page, as `curl` can: another customer's order, a wrong total, the same key twice.
- Send `onError` of the client and of the endpoint to your error tracking.
- With a model, go through [Who May Ask](#who-may-ask), [Cost](#cost) and [What Goes to the
  Provider](#what-goes-to-the-provider).
- [Clear the client](../concepts/state-and-events.md#starting-over) when somebody signs out. Its `storage` holds what their
  Flows showed.

## How the Website Is Deployed

<https://intentflow.ing> has the home page and these pages, as static files on GitHub Pages. The coffee shop is not on
it: that needs its API, and runs on your own computer with `make start`. `make build-site` builds the website, and
[the README of the site](../../site/README.md#deploying) has the workflow, the DNS records and the settings.
