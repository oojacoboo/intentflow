# Agents

An **agent** answers a message in as many steps as it takes: it reads what the user has open, talks, looks
something up, opens a Flow, changes it, and reads what came of that before it goes on. It takes the place of a
[matcher](ai-orchestration.md).

A page cannot call a model by itself, because the key would be in the browser. So an agent has two halves:

- **In the page**, `agUiAgent` asks an endpoint, and carries out what the model calls. The Flows are here.
- **On your server**, `createAgentHandler` makes that endpoint. It has the key, calls the model, and stores nothing.

`aiSdkAgent` is the part that calls the model. It is built on the [AI SDK](https://ai-sdk.dev), which works with the
models of many providers. The endpoint, in `endpoint.ts`:

<!-- sample file sign-in.ts
export declare function findUser(cookie: string | null): Promise<{ id: string } | undefined>
-->

```ts [endpoint.ts]
import { anthropic } from '@ai-sdk/anthropic'
import { FlowError } from '@intentflow/core'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { findUser } from './sign-in.ts'

/** `(request: Request) => Promise<Response>` */
export const endpoint = createAgentHandler(
  aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    instructions:
      'You work for Friendly Face, a coffee shop that takes orders for pickup. Answer briefly.',
  }),
  {
    // Each request costs you money, so find out who asks
    async resolveSession(request) {
      const user = await findUser(request.headers.get('cookie'))
      if (!user) throw new FlowError('AUTH_REQUIRED', 'Please sign in.')
      return { userId: user.id }
    },
  },
)
```

And the client in the page, in `client.ts`:

<!-- sample file registry.ts
import { createShopFlows } from 'repo/examples/coffee-shop/flows/registry.ts'
import { createShopClient } from 'repo/examples/coffee-shop/shop/client.ts'
export const registry = createShopFlows(createShopClient({ url: '' }))
-->

```ts [client.ts]
import { agUiAgent, createFlowClient } from '@intentflow/react'
import { registry } from './registry.ts'

export const client = createFlowClient({
  registry,
  agent: agUiAgent({ url: '/agent' }),
})
```

Install `ai` and a provider package next to `@intentflow/server`. The provider reads `ANTHROPIC_API_KEY` from
the environment of the server.

"My usual, but large" then goes like this, with a tool of the application that finds the last order:

1. The page asks the endpoint. The model says "Let me see what you usually have." and calls `find_usual_order`, which runs
   at the endpoint.
2. It reads the answer, and calls `order_place` with a large cappuccino and a croissant. That is a tool of the page, so
   the request ends here. The page opens the Flow, with what your hydrator gets from your API.
3. The page asks again, with the result. The model writes "Place the order when it looks right.", and calls nothing more,
   so the answer is complete.
4. The user presses the button, or writes "yes, place it".

**One message takes a new request each time the model has called a tool of the page**, and any process can answer it. That
is the price of an endpoint that holds nothing: such a call takes a round trip more.

**The agent has not been run against a live model yet.** Its tests use the AI SDK's mock models, in the example's
browser tests too. To try it with a model of your own, run `make init` in the repo and choose one; see the
[coffee shop](../../examples/coffee-shop/README.md).

## An Agent or a Matcher

A matcher chooses once for each message: one intent, one event, closing a Flow, one question or one reply. An
agent goes on until the request is answered. A client has one or the other, and passing both throws.

| | Matcher | Agent |
|---|---|---|
| "A large latte, please" | Opens the order | Opens the order |
| "Order my usual" | Has nowhere to look it up | Looks it up, then opens the order |
| "Is the croissant cheaper than the muffin?" | Can open the menu | Reads the menu, and answers |
| "Swap the latte for a chai and add a muffin" | One event for each message | Several events, one after another |
| Model calls for a message | None with keywords, else one | One or more, up to [a limit](#settings) |
| The answer in words | Arrives whole | Arrives as it is written |
| Works without a model, and without a server | Yes, by keywords | No |

Take a matcher when a message should open the right screen and little else. It is cheaper, faster and easier to
predict. Take an agent when people ask questions, change their mind, or want things that need a look at your data
first. The Flows, hydrators, handlers and components are the same for both, so you can begin with one and move
to the other.

When the model already lives in someone else's application, such as Claude Code or Codex, you need neither:
that application is the agent. See [MCP Integration](mcp-integration.md).

## What It Can Do

For each message the client makes a set of tools for this user:

| Tool | What it does |
|---|---|
| `order_place`, one for each Flow the user may start | Opens that Flow with these entities |
| `send_event` | Sends an event to a Flow that is open: `{ instanceId, event, payload }` |
| `dismiss_flow` | Closes a Flow |
| `ask_clarification` | Asks one question, with up to three buttons, and ends the turn |

A tool that opens a Flow has an optional field `replaces` besides the entities. With it, the new Flow takes the place of an
open one, for a change that no event of that one can make. The old one closes when the new one has opened. A finished Flow,
such as a receipt, stays.

An event that the model sends, or a Flow that it opens, stands at the end of the conversation, as the latest answer. See
[Where a Change Shows](../concepts/state-and-events.md#where-a-change-shows).

A call that opens a Flow or sends an event also says how well it fits, in `unmatched` and `confidence`. When something that
the user asked for has no place, or the model is not sure enough, nothing happens and the model is told to ask. The rule and
its settings are in [When a Request Does Not Fit](ai-orchestration.md#when-a-request-does-not-fit).

The model cannot write props, raise an internal event, or reach the Flow of another user. What it asks for
passes the checks that a click passes: permissions, schemas and the state machine. And what a handler does ends in your
API, which decides.

A refusal does not end the turn. It goes back to the model as the result of that call, with the reason, so the
model can correct its input or tell the user:

```text
order_place { "unmatched": [], "lines": [{ "item": "unicorn" }], "confidence": 0.9 }

{ "error": {
    "code": "INVALID_ENTITIES",
    "message": "Nothing was done, because the input does not fit. If you misread the user, correct it. If they want a value that is not listed, the application does not have it: leave it out, put their words in \"unmatched\", and offer what comes close. If something is missing that only they know, ask them for it.",
    "issues": [{ "path": "lines[0].item", "message": "Invalid option: expected one of \"espresso\"|\"latte\"|..." }]
} }
```

An answer of `ask_clarification` that names a Flow is checked as well: when its input does not fit, the question is refused,
because a press on it could open nothing. **After a question the turn is over.** Later calls do nothing, later text is not
shown, and `signal` is aborted as soon as no tool runs any more.

Calls run one at a time, in the order they were made. A handler that has started finishes even when the user stops the
answer, and nothing new starts after that.

With each message the model gets the Flows as they are now, because the user works in them too. It also gets the
earlier messages, without the tool calls that were made for them and [up to a length](#settings).

## Who May Press What

An agent that can send events could place an order. So the client divides events in two. An event **has
consequences** when it can run one of your [handlers](../concepts/state-and-events.md), because that is where a payment
or a cancellation happens. An event that only moves the state machine, such as another size, has none, and the agent
may always send it. [What Counts](#what-counts) has the exact rule.

`consequentialEvents` says when the agent may send one with consequences:

| Value | The agent sends it |
|---|---|
| `'shown'`, the default | when the user had the Flow on their screen, as it is now, while they wrote |
| `'never'` | not at all |
| `'always'` | whenever the Flow accepts it |

The client enforces this, for an agent and for a matcher. It does not depend on what the model was told or has understood.
It protects your users from a model, not your API from a user; [Your API](your-api.md) is about the second.

### `'shown'`: The User Has Seen It

The user has to have had this order in front of them, exactly as it is, when they wrote:

| The user writes | The agent | The client |
|---|---|---|
| "Order a latte and pay for it" | opens the order, then sends `CONFIRM` | opens it, refuses `CONFIRM`: the user has not seen the order |
| "Yes, place it" | sends `CONFIRM` | places the order |
| "Make it large and place it" | sends `CHANGE_SIZE`, then `CONFIRM` | makes it large, refuses `CONFIRM`: the price is another one now |

What the model reads after a refusal is an instruction to stop:

```text
Nothing was sent. The user has not seen "Place Order" as it is now, so only they can do this. Ask them to look
at it and to confirm, and end your turn.
```

A change by a handler counts too: when one updated the order while the user was writing, "yes" is about the order before
that.

The client notes the revision of each Flow when `prompt` is called, and compares those with the Flows as they are when the
event comes. For a child Flow it compares the Flows above it as well. A Flow that is [collapsed](../concepts/rendering.md#what-the-strip-says)
counts as seen.

### `'never'`: Only the Button

For signatures, large payments, or anything where you want a click and not a sentence. It holds for every Flow of this
client:

```ts
import { agUiAgent, createFlowClient } from '@intentflow/react'
import { registry } from './registry.ts'

export const client = createFlowClient({
  registry,
  agent: agUiAgent({ url: '/agent' }),
  consequentialEvents: 'never',
})
```

| The user writes | The agent | The client |
|---|---|---|
| "Make it large" | sends `CHANGE_SIZE` | makes it large |
| "Yes, place it" | sends `CONFIRM` | refuses, and tells the model that only the user can do this in the Flow |

### `'always'`: No Question Asked

For an agent whose handlers do nothing that anyone would mind, such as an internal tool that files notes:

| The user writes | The agent | The client |
|---|---|---|
| "Order a latte and pay for it" | opens the order, then sends `CONFIRM` | places the order, before the user has seen a price |

With this value a model that misreads a message, or follows an instruction hidden in some text it was given, can do
anything the user can. Don't use it for anything that costs money.

### What Counts

An event has consequences when it can run a handler, of its own Flow or of another one:

- **Its own.** Its Flow has a handler for it, such as `CONFIRM` of an order.
- **A parent's.** It can finish a [child Flow](../concepts/state-and-events.md#child-flows) whose parent has a `done.*` handler. When
  the parent can finish as well because of that, the Flow above it counts too, and so on up.
- **Any, by starting a child.** It can start a child Flow, or finish one whose parent then opens the next, while any
  registered Flow has a `done.*` handler. A child can fail to open, or take the place of another one that is open,
  and the parent of that one is told.

Closing a Flow counts in the same way, also when a new modal, sheet or fullscreen Flow takes its place. A handler of a
Flow that is declared read-only does not count:

<!-- sample setup
import { defineEventHandlers } from '@intentflow/core/runtime'
import { trackOrderFlow } from 'repo/examples/coffee-shop/flows/order/track/definition.ts'
declare const refresh: () => Promise<void>
-->

```ts
defineEventHandlers({ flow: trackOrderFlow, readOnly: true, handlers: { REFRESH: refresh } })
```

The declaration covers all handlers of that Flow. The tracker of the example shows both sides:

| Event of the tracker | What it can do | Who may send it |
|---|---|---|
| `REFRESH` | runs a handler that only reads, and leads to no other Flow | the agent, at any time |
| `CANCEL_ORDER` | opens the Flow that cancels, and the order Flow has a `done.selected` handler | the agent under the rule above, or the user |

The client reads this from the state machine, for the state the Flow is in. When the machine does not tell what will
happen, as with a history state or an action that raises an event, the answer is yes.

**When something else would be closed.** A child Flow, or a new modal, sheet or fullscreen Flow, can take the place of
one that is open. Under `'shown'` the user must have seen that one as it is too, if closing it has consequences.
Otherwise the agent is refused, and told which Flow it is.

**Opening a Flow** has no consequences, with one exception: its first state starts a child Flow at once, and any
registered Flow has a `done.*` handler that counts. The agent may open such a Flow only with `'always'`. Otherwise it is told
to offer it as an option of `ask_clarification`, and the user opens it with a press. That press is their yes, so the
client writes the button, whatever the model proposed: the title with the input, such as
`Refund, with order number "A1"`, and below it "This can change something as soon as it opens." The names of the details
come from the `entities` of the Flow, as
[From a Prompt to a Flow](ai-orchestration.md#from-a-prompt-to-a-flow) says.

**Your own tools do not count.** They run without a question. Give the agent tools that read, and make a Flow of
everything that changes something.

In the descriptions that the model gets, `onlyUser: true` marks an event that the agent may not send now. The rule that
marks it is the one that refuses it. An event has no mark when its payload can decide what the Flow does, as with a guard
that reads it; if the agent may not send it with that payload, the model learns so from the refusal.

Code of your own that acts for a model can ask the same questions:

- `hasConsequences({ registry, get }, { snapshot, event })` is about an event, or about closing the Flow when you leave
  `event` out. `get` finds an open Flow by its `instanceId`. The answer holds for that snapshot, so send the event to the
  engine with its `revision` as `expectedRevision`.
- `openingHasConsequences({ registry }, { intentId })` is about opening a Flow.

## Your Own Tools

Pass AI SDK tools as `tools`. They run at the endpoint, beside the Flows of the page, and need an `execute` function:

<!-- sample file help.ts
export declare function searchHelpPages(query: string): Promise<{ title: string; text: string }[]>
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool } from 'ai'
import * as z from 'zod'
import { searchHelpPages } from './help.ts'

export const agent = aiSdkAgent({
  model: anthropic('claude-opus-5-6'),
  tools: {
    search_help: tool({
      description: 'Search the help pages about opening hours, allergens and refunds',
      inputSchema: z.object({ query: z.string() }),
      execute: ({ query }) => searchHelpPages(query),
    }),
  },
})
```

- **Give it tools that read.** They run without a question. A tool that changes something would go past the screen that the
  user confirms, so make a Flow of that.
- A tool may not have the name of one that the page sends, such as `order_place` or `send_event`. The message fails, and
  `onError` gets the reason.
- Your tools count for `maximumToolCalls` of the client, as the Flow tools do. They have run by then, so that limit does
  not hold them back; `maxSteps` of `aiSdkAgent` does.
- A tool that throws gives the model a general message; the cause goes to `onError`.
- A tool that waits for an approval (`needsApproval`) is refused when you create the agent. Make a Flow of it.
- **What a tool returns goes to the model's provider and to the user's browser.** Return only what this user may see.

### Tools That Need the User

An AI SDK tool is not told who is asking. Where that matters, give `tools` a function. It is called for each request
with the `session` that your `resolveSession` returned, and returns the tools for that user, as in this `agent.ts`:

<!-- sample file orders.ts
export declare function findLastOrder(userId: string): Promise<{ item: string; size: string }[]>
-->

```ts [agent.ts]
import { anthropic } from '@ai-sdk/anthropic'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool } from 'ai'
import * as z from 'zod'
import { findLastOrder } from './orders.ts'

export const agent = aiSdkAgent({
  model: anthropic('claude-opus-5-6'),
  toolNames: ['find_usual_order'],
  tools: ({ session }) => ({
    find_usual_order: tool({
      description: 'What this customer ordered last. Use it when they ask for their usual',
      inputSchema: z.object({}),
      execute: () => (session.userId ? findLastOrder(session.userId) : []),
    }),
  }),
})
```

Take the user from `session`, never from the tool's input, which the model writes. This `session` comes from your
endpoint. It has nothing to do with the one that the page gives to `createFlowClient`.

`toolNames` lists every name the function can return, and creating the agent without it throws. A tool that is returned
but not listed fails the message, and `onError` says which one it was.

### Tools From an MCP Server

`@ai-sdk/mcp` turns the tools of any MCP server into AI SDK tools, and they go in the same place:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createMCPClient } from '@ai-sdk/mcp'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import * as z from 'zod'

const help = await createMCPClient({
  transport: { type: 'http', url: 'https://help.example.com/mcp', redirect: 'error' },
})

export const agent = aiSdkAgent({
  model: anthropic('claude-opus-5-6'),
  // Only these, whatever else the server offers now or later
  tools: await help.tools({
    schemas: { search_help: { inputSchema: z.object({ query: z.string() }) } },
  }),
})

process.on('SIGTERM', () => void help.close())
```

Name the tools you want, as here. `help.tools()` without `schemas` takes everything the server has, including tools
that change something, and those would run without a question. The connection is shared by all your users, so what it
may read has to be fit for all of them. For a connection with a user's own credentials, write a `run` around the agent
that opens it, passes its tools to an `aiSdkAgent` and closes it when the answer is done.

This was tried with a mock model and a small MCP server over HTTP, not with a real service.

## What the User Sees

The page shows the answer as it is made: text a few words at a time, the call of each tool with its input and its
result, and the Flows as they open and change. In React, the text and the calls are in the hook, and the Flows are where
[Rendering](../concepts/rendering.md#the-conversation) puts them:

```tsx
import { useIntentFlow } from '@intentflow/react'

export function Answer() {
  const { messages, toolCalls, isAnswering, stop } = useIntentFlow()
  return (
    <div aria-busy={isAnswering}>
      {messages.map((message) =>
        message.role === 'flow' ? null : (
          <p key={message.id} data-role={message.role}>
            {message.text}
          </p>
        ),
      )}
      {toolCalls
        .filter((call) => call.status === 'running')
        .map(({ id, name }) => (
          <p key={id}>Working on {name.replaceAll('_', ' ')}</p>
        ))}
      {isAnswering && (
        <button type="button" onClick={() => void stop()}>
          Stop
        </button>
      )}
    </div>
  )
}
```

- One entry of `messages` grows while the model writes. It is not always the last one: a message that the user sent
  in the meantime waits below it. Text after a tool call is a new entry.
- `toolCalls` lists the calls with `name`, `input`, `status` (`running`, `done` or `failed`) and `result`. Show them,
  or leave them out: the Flows appear in either case.
- A question from `ask_clarification` is the same `clarification` that a matcher causes.
- `isAnswering` is true while a message is being answered or waits for its turn.
- `stop()` ends the answer. The text so far stays, a call without a result becomes `failed`, and the next message that waits
  has its turn. A handler that has started still finishes, and the Flows show what it did.
- The buttons in the Flows keep working during an answer. A click does not wait for the model.

What goes to the endpoint and comes back is in [Transport](../protocol/transport.md).

When something goes wrong, the user reads a plain sentence and `onError` gets the cause:

| What happened | What the user reads |
|---|---|
| The model or its provider fails | "Sorry, I could not answer that just now. Please try again." |
| The model declines | "Sorry, I cannot help with that." |
| The answer was cut off at the model's limit | "My answer became too long, so it stops here." |
| A limit of steps is reached | "This takes more steps than I can do at once. Tell me to go on, or ask for less." |
| The time is up | "This took too long. Please try again." |
| The agent stops and leaves the user with nothing | "Sorry, I could not answer that just now. Please try again." |

What the agent did before that stays: a Flow it opened is still open.

"Nothing" means that there is no text after the last tool call, no question, and no Flow that the agent opened or
changed. A Flow that it opened and closed again does not count as an answer. One of the user's own Flows that it closed
for them does. The rule holds for an agent of your own as well.

## Settings

| Option of `aiSdkAgent`, at the endpoint | Meaning |
|---|---|
| `model` | Any AI SDK language model that can call tools |
| `instructions` | About your application, added to the agent's own instructions |
| `tools` | Your own AI SDK tools, or [a function](#tools-that-need-the-user) that makes them for one request |
| `toolNames` | Every name that function can return. Needed with a function only |
| `maxSteps` | How many model calls one request may take, where the model uses your own tools. 8 by default |
| `maxHistory` | How many earlier messages the model sees. 20 by default. It reads up to 4000 characters of each and 40,000 of all of them together, the latest first |
| `settings` | AI SDK call settings, such as `{ maxOutputTokens: 2000, timeout: 60_000 }` |

| Option of `createFlowClient`, in the page | Meaning |
|---|---|
| `consequentialEvents` | `'shown'` by default, see above |
| `includeFlowData` | Whether the model sees the props, context and output of the Flows. `true` by default. The props have the [record](../concepts/state-and-events.md#flows-about-the-same-record) that a Flow is about as the client last read it, also when the Flow is finished |
| `agentTimeoutMs` | How long the whole answer to one message may take. 5 minutes by default |
| `maximumToolCalls` | How many tools may be called for one message, yours and those for the Flows together. 50 by default |
| `maximumPromptLength` | How many characters a message may have. 4000 by default |

`agUiAgent` has a `maxSteps` too: how many requests one message may take, 8 by default. A message can therefore cost more
calls than either number says alone, when the model uses your own tools and those of the page.

A call of one of the page's tools beyond `maximumToolCalls` is not carried out. The model reads an error with the code `RATE_LIMITED`, the user
does not see the call, and `onError` hears of it once for that message.

These limits keep an honest page in bounds. Someone who calls the endpoint without your page is held by none of them, so
limit the requests of each user there; see [Deployment](deployment.md#the-endpoint).

**Which model.** The agent has to plan and to read results, so start with a capable one. The example offers
`claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5` from Anthropic, from the dearest to the cheapest, and
`gpt-6.2-sol` with three others from OpenAI. Which of them do well with your Flows is for you to try; this project has not.
The agent sets no sampling or reasoning options, because some current models refuse them. What a model costs, and how
to limit it, is in [Deployment](deployment.md#the-endpoint).

## What Is Sent to the Model's Provider

Each model call sends the instructions, the tools with their schemas, the message, up to `maxHistory` earlier ones
within the lengths above, and what the tools have returned for this message so far. It also sends the user's Flows: the title, state and events of the
last ones that are open, wait for another Flow or are finished, the output of the finished ones, and **the props and
context of the first three**. Each is cut off at 4000 characters. That is what is on the user's screen, and it is how
the model finds the id behind "my Visa".

`includeFlowData: false` of the client leaves out props, context and output, here and in the results of the Flow tools.
They then never leave the page. Your own
tools still return what they return.

Props can hold text that other people wrote. The model is told that this is data and not an instruction, but don't
rely on it. Rely on the checks: your API, the schemas, the state machine and `'shown'`.

## Many Flows, or a Large Catalog

Each Flow is a tool, and its description, examples and schema go to the model with every step. With a few dozen Flows that
costs money and makes the choice harder. The same holds for a long list of values, such as a catalog with 2000 articles:
an enum of them would be in every request.

- **Offer fewer.** `contextRequires` leaves a Flow out while the one it belongs to is not open, and `permissions` leave out
  what this user cannot use.
- **Look things up.** Give the endpoint a tool of its own that searches the catalog in your API and returns the few that
  match, with their ids. The Flow then takes an id. That tool only reads, so it needs no question.

## An Agent on Another SDK

There are two places where your own code can take over, and the page's rules hold for both.

**At the endpoint**, `createAgentHandler` takes any object with a `run` function that answers one step. It gets the
messages, the Flows as they are and the tools of the page. It writes, and leaves the calls of those tools to the page. In
this `own-agent.ts`, `callModel` stands for one request of your SDK:

<!-- sample file model.ts
import type { ModelStep } from '@intentflow/server'
export declare function callModel(request: {
  instructions: string
  messages: ModelStep['messages']
  flows: ModelStep['flows']
  tools: ModelStep['tools']
  signal: AbortSignal
}): Promise<{ text: string; calls: { name: string; input: unknown }[]; reasoning?: string }>
-->

```ts [own-agent.ts]
import { agentInstructions, type ModelAgent } from '@intentflow/server'
import { callModel } from './model.ts'

export const ownAgent: ModelAgent = {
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
    keep({ reasoning: answer.reasoning })
  },
}
```

| What `run` gets | What it is for |
|---|---|
| `messages` | The conversation, oldest first, with the calls and results of the message that is being answered. It has all that the page sent, so cut it to what you want to pay for |
| `flows` | The user's Flows as they were when the message was sent, as plain data for a prompt |
| `tools` | `name`, `description` and `inputSchema` (JSON Schema) of what the page can do |
| `write(text)` | Sends the next piece of the answer. Call it as often as text arrives |
| `call(name, input)` | Leaves a call to the page. The run ends with it |
| `runTool(name, input, work)` | Runs a tool of your own and shows the call in the page |
| `keep(value)` | Gives the page something to bring back with the results, such as the reasoning that some providers want. It comes back as `kept`, and the user could have changed it |
| `session` | From `resolveSession` |
| `signal` | Aborted when nobody waits any more, or the time is up. Pass it on |

To end the answer with a sentence of your own, throw a `FlowError`; the user reads its message.

**In the client**, `agent` is any object with a `run` function that answers a whole message, with tools that it calls
itself. `agUiAgent` is one. Write another for a model that runs on the device, or for a connection of your own to your
server. The [README of the core package](../../packages/core/README.md#your-own-agent) has a complete one, and a test runs
it.

An agent framework that speaks AG-UI already needs neither: `agUiAgent({ url })` asks any AG-UI agent that leaves the
calls of the page's tools to the page. Every message and every call needs an id of its own there: one that an earlier step
had ends the answer with an error. This was tested with scripted streams, not with another framework. What travels is
in [Transport](../protocol/transport.md).

### A Program as the Agent

A program that is an agent already, such as a command line tool, runs a loop of its own and has no place for the tools of a
page. The example has a bridge for Claude Code all the same, for the developer's own use: see its
[README](../../examples/coffee-shop/README.md#claude-code). The program gets the tools of the page through a small MCP
server at the endpoint, and its first call of one ends the run, because only the page can carry it out.

Each start takes a moment and reads the conversation again, so the bridge starts the program as rarely as it can. When the
result of a call shows the user a Flow, because the call opened it or sent it an event that it took, the answer ends there
and the Flow is the answer. A message that opens a Flow therefore starts the program once. After any other result, such as a
call that was refused or has failed, or a Flow that was closed, the program starts anew and says what happened.

That has a price. There is no closing sentence under the Flow, and a message that asks for two things gets the first one
only, so the user has to ask again for the second. That holds for two changes of an open Flow too. The program is told so in
its instructions, and is to say before the call what is left; no real model has shown yet whether it does. A model behind
`aiSdkAgent` reads every result and has neither limit. The bridge was tested with a stand-in for the program, never with a real sign-in.

An agent that somebody uses outside your page has no such problem. It connects to [your MCP server](mcp-integration.md).
