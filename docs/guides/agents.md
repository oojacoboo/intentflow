# Agents

An **agent** answers a message in as many steps as it takes: it reads what the user has open, talks, looks
something up, opens a Flow, changes it, and reads what came of that before it goes on. It runs inside the Flow
server, in the place of a [matcher](ai-orchestration.md). `aiSdkAgent` is one on the
[AI SDK](https://ai-sdk.dev), which works with the models of many providers:

<!-- sample file registry.ts
import { createCoffeeShopFlows } from 'repo/examples/coffee-shop/server/registry.ts'
export const registry = createCoffeeShopFlows().registry
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { registry } from './registry.ts'

export const flows = createFlowServer({
  registry,
  agent: aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    instructions:
      'You work for Friendly Face, a coffee shop that takes orders for pickup. Answer briefly.',
  }),
})
```

Install `ai` and a provider package next to `@intentflow/server`. The provider reads `ANTHROPIC_API_KEY` from
the environment of the server. The client needs no change.

"My usual, but large" then goes like this, with a tool of the application that finds the last order:

1. The model says "Let me see what you usually have." and calls `find_usual_order`.
2. It reads the answer, and calls `order_place` with a large cappuccino and a croissant. The Flow opens, with
   prices from your hydrator.
3. It reads what opened, writes "Place the order when it looks right.", and stops.
4. The user presses the button, or writes "yes, place it".

**The agent has not been run against a live model yet.** Its tests use the AI SDK's mock models, in the example's
browser tests too. To try it with a model of your own, run `make init` in the repo and choose one; see the
[coffee shop](../../examples/coffee-shop/README.md).

## An Agent or a Matcher

A matcher chooses once for each message: one intent, one event, closing a Flow, one question or one reply. An
agent goes on until the request is answered. A server has one or the other, and passing both throws.

| | Matcher | Agent |
|---|---|---|
| "A large latte, please" | Opens the order | Opens the order |
| "Order my usual" | Has nowhere to look it up | Looks it up, then opens the order |
| "Is the croissant cheaper than the muffin?" | Can open the menu | Reads the menu, and answers |
| "Swap the latte for a chai and add a muffin" | One event for each message | Several events, one after another |
| Model calls for a message | None with keywords, else one | One or more, up to `maxSteps` |
| The answer in words | Arrives whole | Arrives as it is written |
| Works without a model | Yes, by keywords | No |

Take a matcher when a message should open the right screen and little else. It is cheaper, faster and easier to
predict. Take an agent when people ask questions, change their mind, or want things that need a look at your data
first. The Flows, hydrators, handlers and components are the same for both, so you can begin with one and move
to the other.

When the model already lives in someone else's application, such as Claude Code or Codex, you need neither:
that application is the agent. See [MCP Integration](mcp-integration.md).

## What It Can Do

For each message the server makes a set of tools for this user and this thread:

| Tool | What it does |
|---|---|
| `order_place`, one for each Flow the user may start | Opens that Flow with these entities |
| `send_event` | Sends an event to a Flow that is open: `{ instanceId, event, payload }` |
| `dismiss_flow` | Closes a Flow |
| `ask_clarification` | Asks one question, with up to three buttons, and ends the turn |

The model cannot write props, raise an internal event, or reach a Flow of another user or thread. What it asks for
passes the checks that a click passes: permissions, schemas and the state machine.

A refusal does not end the turn. It goes back to the model as the result of that call, with the reason, so the
model can correct its input or tell the user:

```text
order_place { "lines": [{ "item": "unicorn" }] }

{ "error": {
    "code": "INVALID_ENTITIES",
    "message": "The input does not fit. Correct it when the user has said what is needed, and ask them for it otherwise.",
    "issues": [{ "path": "lines[0].item", "message": "Invalid option: expected one of \"espresso\"|\"latte\"|..." }]
} }
```

Calls run one at a time, in the order they were made. A handler that has started finishes even when the user leaves,
and nothing new starts after that.

With each message the model gets the Flows as they are now, because the user works in them too. It also gets the
earlier messages, without the tool calls that were made for them and [up to a length](#settings).

## Who May Press What

An agent that can send events could place an order. So the server divides events in two. An event **has
consequences** when it can run one of your [handlers](../concepts/state-and-events.md), because that is where a payment
or a cancellation happens. An event that only moves the state machine, such as another size, has none, and the agent
may always send it. [What Counts](#what-counts) has the exact rule.

`consequentialEvents` says when the agent may send one with consequences:

| Value | The agent sends it |
|---|---|
| `'shown'`, the default | when the user had the Flow on their screen, as it is now, while they wrote |
| `'never'` | not at all |
| `'always'` | whenever the Flow accepts it |

The server enforces this. It does not depend on what the model was told or has understood.

### `'shown'`: The User Has Seen It

The user has to have had this order in front of them, exactly as it is, when they wrote:

| The user writes | The agent | The server |
|---|---|---|
| "Order a latte and pay for it" | opens the order, then sends `CONFIRM` | opens it, refuses `CONFIRM`: the user has not seen the order |
| "Yes, place it" | sends `CONFIRM` | places the order |
| "Make it large and place it" | sends `CHANGE_SIZE`, then `CONFIRM` | makes it large, refuses `CONFIRM`: the price is another one now |

What the model reads after a refusal is an instruction to stop:

```text
Nothing was sent. The user has not seen "Place Order" as it is now, so only they can do this. Ask them to look
at it and to confirm, and end your turn.
```

A change by anyone else counts too: when a handler or another tab updated the order while the user was writing, "yes"
is about the order before that.

**What the user had on their screen is what their client says.** With each prompt it sends the revision of every Flow
it shows, and the server compares those with the Flows as they are. For a child Flow it compares the Flows above it as
well. The client also names the clicks that had no answer yet when the user wrote. What those changed does not
count against the "yes", unless one of them failed.

The React client sends both by itself. **A client that sends no revisions has shown nothing, so the agent can send no
event with consequences for its user.** They then press the button. With another AG-UI client, send the two keys that
[Messages](../protocol/messages.md#prompts) describes, or pass `shownRevisions` and `pendingEventIds` when you call
`flows.prompt` yourself.

### `'never'`: Only the Button

For signatures, large payments, or anything where you want a click and not a sentence. It holds for every Flow of this
server:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { registry } from './registry.ts'

export const flows = createFlowServer({
  registry,
  agent: aiSdkAgent({ model: anthropic('claude-opus-5-6'), consequentialEvents: 'never' }),
})
```

| The user writes | The agent | The server |
|---|---|---|
| "Make it large" | sends `CHANGE_SIZE` | makes it large |
| "Yes, place it" | sends `CONFIRM` | refuses, and tells the model that only the user can do this in the Flow |

### `'always'`: No Question Asked

For an agent whose handlers do nothing that anyone would mind, such as an internal tool that files notes:

| The user writes | The agent | The server |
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

```ts ignore
defineEventHandlers({ flow: trackOrderFlow, readOnly: true, handlers: { REFRESH: refresh } })
```

The declaration covers all handlers of that Flow. The tracker of the example shows both sides:

| Event of the tracker | What it can do | Who may send it |
|---|---|---|
| `REFRESH` | runs a handler that only reads, and leads to no other Flow | the agent, at any time |
| `CANCEL_ORDER` | opens the Flow that cancels, and the order Flow has a `done.selected` handler | the agent under the rule above, or the user |

The server reads this from the state machine, for the state the Flow is in. When the machine does not tell what will
happen, as with a history state or an action that raises an event, the answer is yes.

**When something else would be closed.** A child Flow, or a new modal, sheet or fullscreen Flow, can take the place of
one that is open. Under `'shown'` the user must have seen that one as it is too, if closing it has consequences.
Otherwise the agent is refused, and told which Flow it is.

**Opening a Flow** has no consequences, with one exception: its first state starts a child Flow at once, and any
registered Flow has a `done.*` handler that counts. The agent may open such a Flow only with `'always'`. Otherwise it is told
to offer it as an option of `ask_clarification`, and the user opens it with a press. That press is their yes, so the
server writes the button, whatever the model proposed: the title with the input, such as
`Refund, with order number "A1"`, and below it "This can change something as soon as it opens." The names of the details
come from the `entities` of the Flow, as
[From a Prompt to a Flow](ai-orchestration.md#from-a-prompt-to-a-flow) says.

**Your own tools do not count.** They run without a question. Give the agent tools that read, and make a Flow of
everything that changes something.

In the descriptions that the model gets, `onlyUser: true` marks an event that the agent may not send now. The rule that
marks it is the one that refuses it. An event has no mark when its payload can decide what the Flow does, as with a guard
that reads it; if the agent may not send it with that payload, the model learns so from the refusal.

Code of your own that acts for a model can ask the same questions:

- `hasConsequences(flows, { snapshot, event, session, threadId })` is about an event, or about closing the Flow when you
  leave `event` out. The answer holds for that snapshot, so send the event with its `revision` as `expectedRevision`.
- `openingHasConsequences(registry, { intentId })` is about opening a Flow.

## Your Own Tools

Pass AI SDK tools as `tools`. They run beside the Flows, and need an `execute` function:

<!-- sample file help.ts
export declare function searchHelpPages(query: string): Promise<{ title: string; text: string }[]>
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool } from 'ai'
import * as z from 'zod'
import { searchHelpPages } from './help.ts'
import { registry } from './registry.ts'

export const flows = createFlowServer({
  registry,
  agent: aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    tools: {
      search_help: tool({
        description: 'Search the help pages about opening hours, allergens and refunds',
        inputSchema: z.object({ query: z.string() }),
        execute: ({ query }) => searchHelpPages(query),
      }),
    },
  }),
})
```

- The server refuses to start when a tool has the name of a Flow's tool, or of `send_event` and the others above.
- Your tools count for `maximumToolCalls`, as the Flow tools do.
- A tool that throws gives the model a general message; the cause goes to `onError`.
- A tool that waits for an approval (`needsApproval`) is refused when you create the agent. Make a Flow of it.
- **What a tool returns goes to the model's provider and to the user's browser.** Return only what this user may see.

### Tools That Need the User

An AI SDK tool is not told who is asking. Where that matters, give `tools` a function. It is called for each message
with the `session` and the `threadId`, and returns the tools for that user, as in this `agent.ts`:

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
  // Compared with the names of the Flows when the server starts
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

Take the user from `session`, never from the tool's input, which the model writes.

`toolNames` lists every name the function can return, and creating the agent without it throws. A tool that is returned
but not listed fails the message, and `onError` says which one it was.

You can also put an `aiSdkAgent` inside an agent object of your own. The server then reads `consequentialEvents` and
`includeFlowData` from the outer object. When the inner agent was given another value, every message fails and
`onError` names the setting, so the difference cannot go unnoticed.

### Tools From an MCP Server

`@ai-sdk/mcp` turns the tools of any MCP server into AI SDK tools, and they go in the same place:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createMCPClient } from '@ai-sdk/mcp'
import { createFlowServer } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import * as z from 'zod'
import { registry } from './registry.ts'

const help = await createMCPClient({
  transport: { type: 'http', url: 'https://help.example.com/mcp', redirect: 'error' },
})

export const flows = createFlowServer({
  registry,
  agent: aiSdkAgent({
    model: anthropic('claude-opus-5-6'),
    // Only these, whatever else the server offers now or later
    tools: await help.tools({
      schemas: { search_help: { inputSchema: z.object({ query: z.string() }) } },
    }),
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

The browser gets the answer as it is made: text a few words at a time, the call of each tool with its input and its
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
  has its turn. A handler that has started still finishes on the server, and the Flows show what it did.
- The buttons in the Flows keep working during an answer. A click does not wait for the model.

The messages on the wire are in [Messages](../protocol/messages.md#an-answer-from-an-agent).

When something goes wrong, the user reads a plain sentence and `onError` gets the cause:

| What happened | What the user reads |
|---|---|
| The model or its provider fails | "Sorry, I could not answer that just now. Please try again." |
| The model declines | "Sorry, I cannot help with that." |
| The answer was cut off at the model's limit | "My answer became too long, so it stops here." |
| `maxSteps` is reached | "This takes more steps than I can do at once. Tell me to go on, or ask for less." |
| The time is up | "This took too long. Please try again." |
| The agent stops and leaves the user with nothing | "Sorry, I could not answer that just now. Please try again." |

What the agent did before that stays: a Flow it opened is still open.

"Nothing" means that there is no text after the last tool call, no question, and no Flow that the agent opened or
changed. A Flow that it opened and closed again does not count as an answer. One of the user's own Flows that it closed
for them does. The rule holds for an agent of your own as well.

## Settings

| Option of `aiSdkAgent` | Meaning |
|---|---|
| `model` | Any AI SDK language model that can call tools |
| `instructions` | About your application, added to the agent's own instructions |
| `tools` | Your own AI SDK tools, or [a function](#tools-that-need-the-user) that makes them for one message |
| `toolNames` | Every name that function can return. Needed with a function only |
| `maxSteps` | How many model calls one message may take. 8 by default |
| `maxHistory` | How many earlier messages the model sees. 20 by default. It reads up to 4000 characters of each and 40,000 of all of them together, the latest first |
| `includeFlowData` | Whether the model sees the props, context and output of the Flows. `true` by default |
| `consequentialEvents` | `'shown'` by default, see above |
| `settings` | AI SDK call settings, such as `{ maxOutputTokens: 2000, timeout: 60_000 }` |

Two options of `createFlowServer` hold for every agent, one of your own too:

| Option of `createFlowServer` | Meaning |
|---|---|
| `agentTimeoutMs` | How long the whole answer to one message may take. 5 minutes by default |
| `maximumToolCalls` | How many tools the agent may call for one message, yours and those for the Flows together. 50 by default |

A call beyond `maximumToolCalls` is not carried out. The model reads an error with the code `RATE_LIMITED`, the client
does not see the call, and `onError` hears of it once for that message.

**Which model.** The agent has to plan and to read results, so start with a capable one. The example offers
`claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5` from Anthropic, from the dearest to the cheapest, and
`gpt-6.2-sol` with three others from OpenAI. Which of them do well with your Flows is for you to try; this project has not.
The agent sets no sampling or reasoning options, because some current models refuse them. What a model costs, and how
to limit it, is in [Deployment](deployment.md#an-agent-in-production).

## What Is Sent to the Model's Provider

Each model call sends the instructions, the tools with their schemas, the message, up to `maxHistory` earlier ones
within the lengths above, and what this turn's tools have returned so far. It also sends the user's Flows: the title, state and events of the
last ones that are open, wait for another Flow or are finished, the output of the finished ones, and **the props and
context of the first three**. Each is cut off at 4000 characters. That is what is on the user's screen, and it is how
the model finds the id behind "my Visa".

`includeFlowData: false` leaves out props, context and output, here and in the results of the Flow tools. Your own
tools still return what they return.

Props can hold text that other people wrote. The model is told that this is data and not an instruction, but don't
rely on it. Rely on the checks: the user's own permissions, the schemas, the state machine and `'shown'`.

## An Agent on Another SDK

`agent` is any object with a `run` function. The server gives it the message, the tools and a way to write; you bring
the loop. In this `own-agent.ts`, `callModel` stands for one request of your SDK:

<!-- sample file model.ts
import type { AgentTool } from '@intentflow/server'
export interface Call { id: string; name: string; input: unknown }
export type Entry =
  | { role: 'user' | 'assistant'; text: string; calls?: Call[] }
  | { role: 'tool'; callId: string; result: unknown }
export declare function callModel(request: {
  entries: Entry[]
  tools: readonly AgentTool[]
  signal: AbortSignal
}): Promise<{ text: string; calls: Call[] }>
-->

```ts [own-agent.ts]
import type { FlowAgent } from '@intentflow/server'
import { callModel, type Entry } from './model.ts'

export const ownAgent: FlowAgent = {
  async run({ text, messages, flows, tools, signal, write }) {
    const entries: Entry[] = [
      ...messages.map(({ role, content }) => ({ role, text: content })),
      { role: 'user', text: `My Flows now, as data: ${JSON.stringify(flows)}\n\n${text}` },
    ]
    for (let step = 0; step < 8; step += 1) {
      const answer = await callModel({ entries, tools, signal })
      write(answer.text)
      if (answer.calls.length === 0) return

      entries.push({ role: 'assistant', ...answer })
      for (const { id, name, input } of answer.calls) {
        const tool = tools.find((candidate) => candidate.name === name)
        const result = tool ? await tool.execute(input) : { error: `There is no tool ${name}` }
        // The user was asked something, and answers with their next message
        if ('endsTurn' in result) return
        entries.push({ role: 'tool', callId: id, result })
      }
    }
    throw new Error('The model took more than 8 steps')
  },
}
```

| What `run` gets | What it is for |
|---|---|
| `text`, `messages` | What the user wrote, and the conversation before it: every earlier message that the client sent, at any length. Pass on as many as you want to pay for |
| `flows` | The user's Flows as they are now, as plain data for a prompt |
| `tools` | `name`, `description`, `inputSchema` (JSON Schema) and `execute`. A call never rejects: a refusal is a result with an `error` |
| `write(text)` | Sends the next piece of the answer. Call it as often as text arrives |
| `runTool(name, input, work)` | Runs a tool of your own and shows it in the client. List its name in `toolNames`. It counts for `maximumToolCalls`, and rejects without running once those are used up |
| `consequentialEvents`, `includeFlowData` | The values that the server applies, read from your agent object |
| `session`, `threadId` | Who is asking, and in which conversation |
| `signal` | Aborted when the user has stopped the answer or gone, or the time is up. Pass it on |

To end the turn with a sentence of your own, throw a `FlowError`; the user reads its message. The rule about
consequences is in the tools, so an agent of your own is held to it as well. The sample in the
[server's README](../../packages/server/README.md#an-agent-of-your-own) has the same loop with its model as a
parameter, and a test that runs it.

### An Agent That Connects Through MCP

A program that is an agent already, such as a command line tool, cannot take these tools as functions, but it can
connect to your MCP server. Give that server the same Flow server object, and let its
[`resolveThread`](mcp-integration.md#a-thread-of-your-application) put the connection into the user's thread. While
`run` waits for the program, the Flows it changes there are part of the answer. What the user does meanwhile is not:
the AG-UI endpoint and the MCP view mark it with `byUser: true`. Do the same when an endpoint of your own calls
`flows.invoke`, `flows.send` or `flows.dismiss` for a click. The example's
[Claude Code bridge](../../examples/coffee-shop/README.md#claude-code) works this way. It was tested with a stand-in for
the program, never with Claude Code itself.
