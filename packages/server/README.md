# @intentflow/server

The one endpoint a page needs for a model. It holds no Flows.

The client of [IntentFlow](https://github.com/oojacoboo/intentflow) holds the Flows and runs them, in the page or
the app, and your own API does the work behind them. A model needs a key, which a page cannot keep. So the page asks
this endpoint over [AG-UI](https://docs.ag-ui.com), and the endpoint asks the model. An application without a model
does not need this package.

It uses nothing from Node, so it is meant for any runtime that has `Request` and `Response`: Node, Bun, Deno and
edge workers. It has been run in Node only.

| Entry | What it has |
|---|---|
| `@intentflow/server` | `createAgentHandler`, `agentInstructions` and the types of a `ModelAgent` |
| `@intentflow/server/ai-sdk` | `aiSdkAgent`, `llmMatcher` and `aiSdkEmbed`, on the [AI SDK](https://ai-sdk.dev). Needs `ai` |

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/server @intentflow/core ai xstate zod
```

## A Complete Endpoint

```ts
import { FlowError } from '@intentflow/core'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool, type LanguageModel } from 'ai'
import * as z from 'zod'

/** Stands in for your own sign-in and help pages */
export interface Shop {
  findUser: (cookie: string | null) => Promise<{ id: string } | undefined>
  searchHelpPages: (query: string) => Promise<{ title: string; text: string }[]>
}

/** `(request: Request) => Promise<Response>`, for any runtime or framework with fetch-style handlers */
export function createEndpoint(model: LanguageModel, shop: Shop) {
  return createAgentHandler(
    aiSdkAgent({
      model,
      instructions: 'You work for a coffee shop that is open from 7 to 18.',
      tools: {
        search_help: tool({
          description: 'Search the help pages about opening hours, allergens and refunds',
          inputSchema: z.object({ query: z.string() }),
          execute: async ({ query }) => shop.searchHelpPages(query),
        }),
      },
    }),
    {
      // Each request costs you money, so find out who asks
      resolveSession: async (request) => {
        const user = await shop.findUser(request.headers.get('cookie'))
        if (!user) throw new FlowError('AUTH_REQUIRED', 'Please sign in.')
        return { userId: user.id }
      },
    },
  )
}
```

Give it a model of the AI SDK, such as `anthropic('claude-opus-5-6')` from `@ai-sdk/anthropic`. Serve what it returns
with what your runtime has: `export default { fetch: endpoint }` on Bun, Deno and Cloudflare Workers, `export const
POST = endpoint` in a Next.js route, `app.post('/agent', (c) => endpoint(c.req.raw))` in Hono.

In the page, `agUiAgent({ url: '/agent' })` from `@intentflow/react` asks it. The tests use the mock models of the
AI SDK. It has not been run against a provider yet.

## What Happens to a Message

One request goes on until the model calls a tool of the page, or nothing more:

1. The page sends the conversation, the tools of its Flows, and the Flows as they are.
2. The model answers. What it writes is streamed. When it calls a tool of the endpoint's own, that runs here, and the
   model goes on.
3. When it calls a tool of the page, such as `order_place`, the run ends. The page checks the call, carries it out on
   its own Flows and sends the next request, with the call and its result.
4. An answer without a call is complete.

The endpoint keeps nothing between two requests, so any process can answer the second one.

What the page sends is not trusted. A message with the role `system` or `developer` is refused, so nobody adds
instructions of their own. The endpoint gives the model no power over your data either: the tools of the page end in
your API, which decides what this user may do.

## Options of `createAgentHandler`

| Option               | Meaning                                                                           |
| -------------------- | --------------------------------------------------------------------------------- |
| `resolveSession`     | Who is asking. Throw a `FlowError('AUTH_REQUIRED', ...)` to answer 401. Without it, everyone who finds the endpoint can use your model |
| `cors`               | `{ origin, headers, credentials }`. Off by default                                |
| `maximumInputLength` | How many characters a request may have. 1,000,000 by default. A longer one gets 413 |
| `agentTimeoutMs`     | How long one request may take. 5 minutes by default, `Infinity` for no limit      |
| `keepAliveMs`        | Silence after which a comment keeps the connection open. 15 seconds by default, `Infinity` for none |
| `onError`            | Receives what breaks a request or a run. `console.error` by default               |

The body must be `application/json`. A bad request gets a 4xx status and a JSON error before any stream starts. When
an agent throws, the user reads the message of a `FlowError`, or a general one instead of any other error.

## The Agent on the AI SDK

| Option         | Meaning                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------- |
| `model`        | Any AI SDK language model that can call tools                                            |
| `instructions` | About your application, added to the agent's own instructions                            |
| `tools`        | Your own AI SDK tools, or [a function](#tools-that-know-who-is-asking) that makes them for one request. Each needs an `execute` function |
| `toolNames`    | The names of all tools the function can return. Needed with a function only              |
| `maxSteps`     | How many model calls one request may take, where it uses your own tools. 8 by default    |
| `maxHistory`   | How many earlier messages the model sees. 20 by default, and see [their length](#how-much-of-the-conversation-a-model-reads) |
| `settings`     | AI SDK call settings, such as `{ maxOutputTokens: 2000, timeout: 60_000 }`               |

No sampling or reasoning setting is sent unless you set it, because some current models refuse them.

**What is on the user's screen goes to the model's provider**, with the Flows. `includeFlowData: false` of
`createFlowClient` leaves out the props, the context and the output. What your own tools return goes to the model in
any case, and to the user's browser as well.

Your own tools run without asking anyone, so give an agent tools that read, and make a Flow of what changes something.
A tool of your own must not have the name of one that the page sends, or the message fails and `onError` gets the
reason.

### Tools That Know Who Is Asking

An AI SDK tool gets the input the model wrote, and nothing about the user. Give `tools` a function when a tool
answers for one user, such as with their earlier orders. It is called for each request with the `session` from
`resolveSession`:

<!-- sample setup
import type { LanguageModel } from 'ai'
declare const model: LanguageModel
declare function findOrders(userId: string | undefined): Promise<{ id: string; drink: string }[]>
-->

```ts
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool } from 'ai'
import * as z from 'zod'

export const agent = aiSdkAgent({
  model,
  toolNames: ['find_orders'],
  tools: ({ session }) => ({
    find_orders: tool({
      description: 'Find the earlier orders of the user',
      inputSchema: z.object({}),
      execute: () => findOrders(session.userId),
    }),
  }),
})
```

**Never take a user id from the input of a tool.** The model writes it, and text in a message or a Flow can make
it write another one.

### How Much of the Conversation a Model Reads

The page sends the earlier messages, and a model costs money for each character. So `llmMatcher` and `aiSdkAgent`
read at most 4000 characters of each earlier message and 40,000 of all of them together, the latest first, besides
the number in `maxHistory`. A message that is cut says so to the model. An agent of your own gets all that the page
sent, up to `maximumInputLength`, so cut it there.

### The Reasoning of a Model

Some providers want a model's own reasoning back together with the result of its tool. The endpoint may not keep it,
so the page gets it with the call, as a value that it does not read, and brings it back with the result. The user can
read it in the page's requests. When it comes back, it is used only if it passes the AI SDK's schema and is about the
same calls, and holds text, reasoning, calls and results only. Otherwise the model gets the text, the calls and the
results without it. It is not signed: a user who changes it changes what their own model reads, and nothing on your
server.

## An Agent of Your Own

`createAgentHandler` takes any object with a `run` function, so another SDK can take the place of the AI SDK. It
answers one step. This is a whole one, around a function that calls your model once:

```ts
import type { FlowDescription } from '@intentflow/core/runtime'
import { agentInstructions, type ModelAgent, type ModelStep } from '@intentflow/server'

/** What one call of your model answers, in the shape of your SDK */
interface Answer {
  text: string
  calls: { name: string; input: unknown }[]
  /** What your provider wants back with the results of the calls */
  reasoning?: string
}

type CallModel = (request: {
  instructions: string
  messages: ModelStep['messages']
  flows: readonly FlowDescription[]
  tools: ModelStep['tools']
  signal: AbortSignal
}) => Promise<Answer>

export function ownAgent(callModel: CallModel): ModelAgent {
  return {
    async run({ messages, flows, tools, signal, write, call, keep }) {
      const answer = await callModel({
        instructions: `${agentInstructions}\n\nYou work for a coffee shop.`,
        messages,
        flows,
        tools,
        signal,
      })
      write(answer.text)
      // The run ends with these. Their results come with the next request, in `messages`
      for (const { name, input } of answer.calls) call(name, input)
      // Comes back as `kept` of the message with the calls
      keep({ reasoning: answer.reasoning })
    },
  }
}
```

A tool of the endpoint's own goes through `runTool(name, input, work)`, which shows the page the call and its result.
`session` says who asks. `kept` comes from the client and may have been changed, so check it before you use it.

## A Matcher on a Model

A matcher makes one choice for each message: an intent, or something to do in the open Flow. An agent answers the
message: it can talk, take several steps, and use tools of your own. Use a matcher when each message asks for one
thing. It takes one call of a model or none, and the answer is easy to predict. A client has one or the other.

`llmMatcher` asks a language model, so it runs behind a route of yours. Its input and its answer are plain JSON,
except for the `signal` and the `refusalOf` of an open Flow:

```ts
import type { IntentMatcher, MatchInput, MatchResult } from '@intentflow/core/runtime'
import { llmMatcher } from '@intentflow/server/ai-sdk'
import type { LanguageModel } from 'ai'

/** On your server, behind your own sign-in */
export function createMatchRoute(model: LanguageModel) {
  const matcher = llmMatcher({ model, instructions: 'You work for a coffee shop.' })
  return async (request: Request): Promise<Response> => {
    const input = (await request.json()) as MatchInput
    return Response.json(await matcher.match({ ...input, signal: request.signal }))
  }
}

/** In the page, for the `matcher` option of `createFlowClient` */
export const remoteMatcher: IntentMatcher = {
  async match({ signal, ...input }) {
    const response = await fetch('/api/match', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    })
    if (!response.ok) throw new Error(`The matcher answered with ${response.status}`)
    return (await response.json()) as MatchResult
  },
}
```

Limit the size of the body and who may ask in the route, as `createAgentHandler` does for you.
`hybridMatcher({ fast: keywordMatcher(), slow: remoteMatcher })` from `@intentflow/core/runtime` asks the route only
about what the keywords do not settle. `claude-haiku-5-5` is the cheaper and faster choice for a matcher alone.

By default the model also reads the props and context of the open Flow, up to 4000 characters, so that "use my Visa"
leads to the id of that payment. **This sends what is on the user's screen to the model's provider.** Where that is
not allowed, set `includeActiveFlowData: false`.

- Several Flows in one answer become a question about which one the user means. An event together with anything else
  is not sent; the user is asked what to do first.
- Closing the open Flow together with anything unclear is not done either. The Flow stays open and the user is asked.
- A model that fails, an answer that was cut off, or one whose calls are all unusable rejects, and the client asks the
  user to try again.

| Option                  | Meaning                                                                          |
| ----------------------- | -------------------------------------------------------------------------------- |
| `model`                 | Any AI SDK language model                                                        |
| `instructions`          | About your application, added to the matcher's own instructions                  |
| `includeActiveFlowData` | Whether the model sees the props and context of the open Flow. `true` by default |
| `maxHistory`            | How many earlier messages the model sees. 20 by default                          |
| `settings`              | AI SDK call settings, such as `{ reasoning: 'low', maxRetries: 1 }`              |

`aiSdkEmbed(model)` is an `embed` function for `embeddingMatcher`. It needs a key as well, so put it behind a route in
the same way. Anthropic has no embedding model, so it takes another provider, such as
`openai.embeddingModel('text-embedding-3-small')` from `@ai-sdk/openai`.
