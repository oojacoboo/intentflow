# AI Orchestration

A **matcher** decides what a message asks for: usually an intent. It gets the text and the Flows the user may
open. It can name the intent of one of them, choose an event for an open Flow, close the active one, ask a
question, or answer in words. The Flow server checks its choice before anything happens. A model can pick a
screen and pass on what the user said. It cannot write a screen, fill in its data, or do something the user
could not do by clicking.

A matcher makes one choice for each message. For a model that talks, looks things up and takes several steps, see
[Agents](agents.md), which take the place of the matcher.

Start with a model for the hard messages and keywords for the easy ones:

<!-- sample file registry.ts
import { createCoffeeShopFlows } from 'repo/examples/coffee-shop/server/registry.ts'
export const registry = createCoffeeShopFlows().registry
-->

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { createFlowServer, hybridMatcher, keywordMatcher } from '@intentflow/server'
import { llmMatcher } from '@intentflow/server/ai-sdk'
import { registry } from './registry.ts'

export const flows = createFlowServer({
  registry,
  matcher: hybridMatcher({
    // Answers what it is sure about, at no cost
    fast: keywordMatcher(),
    slow: llmMatcher({
      model: anthropic('claude-haiku-5-5'),
      instructions:
        'You work for Friendly Face, a coffee shop that takes orders for pickup. Answer briefly.',
    }),
  }),
})
```

The provider reads `ANTHROPIC_API_KEY` from the environment of the server. Without a `matcher`, the Flow
server uses `keywordMatcher()`, which needs no key and no network.

**None of this has been run against a live model yet.** `llmMatcher` was tested with the AI SDK's mock models
and stubbed provider responses. The example app matches by keywords, and with a model it runs an agent and no
matcher, so it does not show `llmMatcher` at work.

## From a Prompt to a Flow

"Two small cappuccinos, please" goes through these steps:

1. **Offer.** The server lists the Flows this user may open: permissions are checked, and a Flow with
   `contextRequires` is listed only while the Flow it needs is open.
2. **Match.** The matcher answers with the intent `order.place`, a confidence, and the entities
   `{ lines: [{ item: 'cappuccino', size: 'small', quantity: 2 }] }`.
3. **Decide.** The server compares the confidence with its limits, below.
4. **Check.** The entities are parsed with the Flow's own schema. When one is missing or wrong, the user is
   asked for it.
5. **Hydrate.** The hydrator turns entities into props: prices, payment methods, what this customer may
   see. No model takes part in this.
6. **Open.** The machine starts, and the client gets the first snapshot.

What a matcher reads about a Flow comes from its definition and its intent:

<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

```ts
import { defineIntent } from '@intentflow/server'
import { placeOrderFlow } from './definition.ts'

export const placeOrderIntent = defineIntent({
  flow: placeOrderFlow,
  examples: ['Order a large latte', 'I would like two cappuccinos', 'Can I get a croissant?'],
  keywords: ['order', 'buy', 'latte', 'cappuccino', 'croissant'],
  disambiguateFrom: ['menu.browse', 'order.track'],
  capabilities: ['Takes several items', 'Charges a saved payment method'],
  limitations: ['Pickup only, no delivery'],
})
```

Write the examples the way your users speak. The keyword matcher scores them, the embedding matcher
compares with them, and a model reads them in the description of the tool, with the capabilities and
limitations. Describe entities as well (`z.string().describe('Order number')`): the description
is what a model reads, and what the user is asked for when the value is missing.

When a model wants to open a Flow that can change something as soon as it opens, the user is asked first, in a sentence
with every value: `Refund, with order number "A1"`. It names an entity by its `title`, else by the start of its description
up to the first punctuation mark, else by its key in words. Give a `title` when the description does not begin with a
short name: `z.array(line).meta({ title: 'Items', description: 'Every item that was asked for' })`.
When the shapes of a union name the same field differently, it gets its key too, so choose keys that are true of each.

## Which Matcher

| Matcher | Decides by | Costs | Good for |
|---|---|---|---|
| `keywordMatcher()` | Keywords, and the words of the examples | Nothing | Demos, tests, few Flows with clear names |
| `embeddingMatcher({ embed })` | How close the message is to an example | One embedding call for most messages | Many ways to say the same thing |
| `hybridMatcher({ fast, slow })` | `fast` when it is sure, `slow` otherwise | What `slow` costs, less often | Most applications |
| `llmMatcher({ model })` | A language model, in one call | One model call for each message | Vague requests, and entities in free text |

The first three come from `@intentflow/server`, the last from `@intentflow/server/ai-sdk`, which needs the
[AI SDK](https://ai-sdk.dev) (`ai`) and a provider package.

### Keywords

The keyword matcher also reads entities: the values of an enum, numbers, flags, and lists such as "a large
latte and two croissants". It understands "yes", "make it large" and "never mind" about an open Flow, and
treats "don't confirm" and "what happens if I confirm?" as questions, not as orders.

A number alone goes to the open Flow: "two of them" sets a quantity there, and opens nothing. It cannot count up, so
"one more" needs the name of the item.

It knows English only. A string that is neither an enum nor lists `examples` in its schema stays empty,
because nothing tells where a name or an address starts and ends: "track order 1001" opens the tracker without
the number. A model reads those.

An example also counts for the same sentence with other values: with "I would like two cappuccinos" in the
list, "I would like three croissants" is as good as an example.

To hear what the matcher could not read, declare an optional string with the `x-unread` keyword:

```ts
import * as z from 'zod'

export const entities = z.object({
  lines: z.array(z.object({ item: z.enum(['latte', 'croissant']), quantity: z.int().optional() })),
  leftOut: z
    .string()
    .meta({ 'x-unread': true })
    .optional()
    .describe('What was asked for and is not on the menu'),
})
```

"A latte and a frappe" then arrives with `leftOut: 'frappe'`, and the order can say so.

### Embeddings

`embed` turns texts into vectors, with any service you like. `aiSdkEmbed` makes one from an AI SDK
embedding model. Anthropic has no embedding model, so this takes another provider:

```ts
import { openai } from '@ai-sdk/openai'
import { embeddingMatcher } from '@intentflow/server'
import { aiSdkEmbed } from '@intentflow/server/ai-sdk'

export const matcher = embeddingMatcher({
  embed: aiSdkEmbed(openai.embeddingModel('text-embedding-3-small')),
  threshold: 0.5,
})
```

An intent is as close as its closest example. `threshold` is the similarity that counts as a confidence of 0.5;
models differ in how alike they rate unrelated texts, so tune it with your own prompts. The vectors of the
examples are kept in memory. Entities are still read the way the keyword matcher reads them.

### Hybrid

| `fast` answers with | Then |
|---|---|
| A confidence of `accept` (0.9) or more, clearly ahead of the next | That is the answer |
| `verify` (0.7) or more, but not that sure | `slow` chooses among its three best |
| Less, nothing, or a question | `slow` gets the whole message and every Flow |

An event or a dismissal from `fast` stands from `accept` on; otherwise `slow` decides.

### A Language Model

Each message is one `generateText` call. The model is offered these tools, and a call of one is its answer:

| Tool | What it stands for |
|---|---|
| `order_place`, one for each Flow | Open that Flow with these entities |
| `event_CONFIRM`, one for each event the open Flow accepts now | Send that event |
| `dismiss_flow`, when the open Flow can be closed | Close it, and perhaps open another |
| `ask_clarification` | Ask the user one question, with up to three choices |

Tool names use underscores, because several providers refuse the dots of an `intentId`. When the model calls
no tool, its text is the reply. When it calls two Flows, the user is asked which one. When it calls an event
together with anything else, nothing is sent and the user is asked what to do first, since an event can be
a payment.

| Option | Meaning |
|---|---|
| `model` | Any AI SDK language model |
| `instructions` | About your application, added to the matcher's own instructions |
| `includeActiveFlowData` | Whether the model sees the props and context of the open Flow. `true` by default |
| `maxHistory` | How many earlier messages the model sees. 20 by default, with up to 4000 characters of each and 40,000 of all together |
| `settings` | AI SDK call settings, such as `{ reasoning: 'low', maxRetries: 1 }` |

**Which model.** Choosing one of a few tools is a small task, so `claude-haiku-5-5` is the place to start: it
is the faster and cheaper one. Use `claude-opus-5-6` where quality matters more than the wait: many Flows
that resemble each other, or entities buried in long messages. IntentFlow names no default. A model given as
a string, such as `'anthropic/claude-haiku-5-5'`, goes through Vercel AI Gateway unless you set another
default provider in the AI SDK.

## What Is Sent to the Model's Provider

With `llmMatcher`, each message sends:

- the message, and up to `maxHistory` earlier ones, long ones shortened;
- your `instructions`;
- the name, description and entities of every Flow the user may open;
- the title and state of the open Flow, and the events it accepts;
- **the props and context of the open Flow**, as JSON of up to 4000 characters.

The last one is what makes "use my Visa" work: the model finds the id of that card in the props. It is also
what is on your user's screen. Where that must not leave your server, turn it off:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { llmMatcher } from '@intentflow/server/ai-sdk'

export const matcher = llmMatcher({
  model: anthropic('claude-haiku-5-5'),
  includeActiveFlowData: false,
})
```

The model can still send `CONFIRM` then, but it cannot know which id "my Visa" stands for. `aiSdkEmbed` sends the message and the
examples, never props or context. The keyword matcher sends nothing.

Props can hold text that other people wrote, and the earlier messages come from the client. The model is
told that data on the screen is not an instruction, but do not rely on that. What limits the damage is that
every choice of the model passes the same checks as a click: permissions, ownership, schemas and the state
machine. A model can still send an event that the user did not mean. `llmMatcher` does not ask before it
does, so put a confirming state in front of anything that cannot be undone. An agent is [held
back](agents.md#who-may-press-what) there by the server.

## Confidence and Ambiguity

A confidence is a number from 0 to 1 that says how sure this matcher is. Two matchers' numbers cannot be
compared.

| What came back | What the user gets |
|---|---|
| The best is below `minimumConfidence` (0.5) | "I am not sure what you mean. I can help with: Menu, Place Order, ..." |
| Several are within `ambiguityMargin` (0.1) of the best | "Which of these do you mean?" with up to three choices |
| One is clearly the best | That Flow |
| An entity is missing or does not fit | A question for the first such field, with its choices when it is an enum |
| A Flow that was not offered to this user | What the user can do instead; the mistake goes to `onError` |
| The matcher failed | "Sorry, I could not work out what you mean just now. Please try again." and `onError` |

Set both limits in `createFlowServer({ minimumConfidence, ambiguityMargin })`. A prompt longer than
`maximumPromptLength` (4000 characters) is refused before the matcher sees it.

If two Flows are often confused, better `examples` help more than other limits.

## Clarification

A question to the user is a message with choices. A choice either opens a Flow (`intentId` and `entities`) or
stands for a sentence (`text`), so the client needs no model to act on it:

```tsx
import { useIntentFlow } from '@intentflow/react'

export function Clarification() {
  const { clarification, invoke, prompt } = useIntentFlow()
  return clarification?.options?.map(({ label, intentId, entities, text }) => (
    <button
      key={label}
      onClick={() => void (intentId ? invoke(intentId, entities) : prompt(text ?? label))}
    >
      {label}
    </button>
  ))
}
```

The question itself is `clarification.message`. The user can also just answer in words, which is a new prompt.
The server keeps no open question: a model sees the earlier messages, and the keyword matcher starts afresh.

A hydrator can lead on as well. `throw new HydrationError('That order is ready.', { suggest: 'order.track' })`
tells the user why the Flow could not open, and offers the other one.

## While a Flow Is Open

The matcher gets the Flow the user is most likely talking about as `activeFlow`: the last one that changed,
or the overlay on top. So the user can act by text, and the event takes the same way as a click:

| The user says | What happens |
|---|---|
| "make it large" | `CHANGE_SIZE` with `{ size: 'large' }` |
| "confirm" | `CONFIRM`, if the Flow accepts it now |
| "never mind" | A Flow with an event such as `BACK_TO_MENU` goes back. Any other is closed, if it can be |
| "close the menu" | The Flow is closed, if it can be |
| "never mind, show me the menu" | It is closed, and the menu opens |

An event from a matcher is checked like one from a client: only declared client events, only when the machine
takes them, only for this user. A matcher cannot raise an internal event.

A model takes a moment to answer, and the Flow can change meanwhile. An event that
[has consequences](agents.md#what-counts), or a dismissal, is then refused with `STATE_CONFLICT`. The user gets the Flow as
it is now, and can say it again. That covers the time the matcher takes and no more: a typed "confirm" acts on the Flow as it is when
the message arrives, whatever was on the screen. An [agent](agents.md#who-may-press-what) is held to what the user saw.

Inline Flows stay open beside each other. The others are in `otherFlows`, and the keyword and embedding matchers
can act on one of those: "confirm" still reaches the order after its tracker opened, and a bare "yes" does
not. `llmMatcher` acts on `activeFlow` only.

Every action is a run of its own. In the first version of the spec, a click was sent into the run that had
opened the Flow. AG-UI has no channel from the client into a run, so a click is a short request
with its own answer, and no connection stays open while the user thinks.

## Writing a Matcher

A matcher is an object with one method. This one, `command-matcher.ts`, takes `/track 1001` literally, and
leaves everything else to another matcher:

```ts [command-matcher.ts]
import type { IntentMatcher } from '@intentflow/server'

export function commandMatcher(otherwise: IntentMatcher): IntentMatcher {
  return {
    async match(input) {
      const [, command, orderId] = /^\/(\w+)(?:\s+(\S+))?$/.exec(input.text) ?? []
      const isOffered = input.tools.some(({ intentId }) => intentId === 'order.track')
      if (command !== 'track' || !isOffered) return otherwise.match(input)
      const entities = orderId === undefined ? {} : { orderId }
      return {
        type: 'candidates',
        candidates: [{ intentId: 'order.track', confidence: 1, entities }],
      }
    },
  }
}
```

It may return:

| Result | Meaning |
|---|---|
| `{ type: 'candidates', candidates }` | Intents with a confidence and entities each |
| `{ type: 'event', event, instanceId?, confidence? }` | An event for `activeFlow`, or for the one of `otherFlows` that `instanceId` names |
| `{ type: 'dismiss', then?, confidence? }` | Close `activeFlow`, and open another when `then` names one |
| `{ type: 'clarify', clarify }` | Ask the user |
| `{ type: 'reply', text }` | Answer in words |

- Choose only from `input.tools`. They are already filtered for this user.
- Give an `event` or `dismiss` a `confidence` when you are not sure. Below the minimum nothing happens.
- `input.messages` comes from the client and has no limit in number or length. Cut it before you pay a model to read it.
- Pass `input.signal` to anything that takes long. It fires when the user has gone.
- Throw when you cannot answer. The user is asked to try again, and `onError` gets the error.

[Testing](testing.md#which-flow-a-sentence-opens) shows how to test a matcher through the Flow server, with
and without a mock model. When the model lives in someone else's application, you need no matcher at all: see
[MCP Integration](mcp-integration.md).
