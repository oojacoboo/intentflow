# AI Orchestration

A **matcher** decides what a message asks for: usually an intent. It gets the text and the Flows the user may
open. It can name the intent of one of them, choose an event for an open Flow, close the active one, ask a
question, or answer in words. The client checks its choice before anything happens. A model can pick a
screen and pass on what the user said. It cannot write a screen, fill in its data, or do something the user
could not do by clicking.

A matcher makes one choice for each message. For a model that talks, looks things up and takes several steps, see
[Agents](agents.md), which take the place of the matcher.

Keywords need no model, so they work in the page without any server:

<!-- sample file registry.ts
import { createShopFlows } from 'repo/examples/coffee-shop/flows/registry.ts'
import { createShopClient } from 'repo/examples/coffee-shop/shop/client.ts'
export const registry = createShopFlows(createShopClient({ url: '' }))
-->

```ts
import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'
import { registry } from './registry.ts'

export const client = createFlowClient({ registry, matcher: keywordMatcher() })
```

A model comes in for the hard messages, [behind a route of yours](#a-model-behind-a-route).

**No model has been run live yet.** `llmMatcher` was tested with the AI SDK's mock models
and prepared provider responses. The example app matches by keywords, and with a model it runs an agent and no
matcher, so it does not show `llmMatcher` at work.

## From a Prompt to a Flow

"Two small cappuccinos, please" goes through these steps:

1. **Offer.** The client lists the Flows this user may open: permissions are checked, and a Flow with
   `contextRequires` is listed only while the Flow it needs is open.
2. **Match.** The matcher answers with the intent `order.place`, a confidence, and the entities
   `{ lines: [{ item: 'cappuccino', size: 'small', quantity: 2 }] }`.
3. **Decide.** The client compares the confidence with its limits, below.
4. **Check.** The entities are parsed with the Flow's own schema. When one is missing or wrong, the user is
   asked for it. When the user wants something that no entity holds, [they are asked too](#when-a-request-does-not-fit).
5. **Hydrate.** The hydrator turns entities into props, with what your API has for this customer. No model takes part in
   this.
6. **Open.** The machine starts, and the page renders the Flow.

What a matcher reads about a Flow comes from its definition and its intent:

<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

```ts
import { defineIntent } from '@intentflow/core/runtime'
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

The first three come from `@intentflow/core/runtime`, the last from `@intentflow/server/ai-sdk`, which needs the
[AI SDK](https://ai-sdk.dev) (`ai`) and a provider package. There is no default: a client without a matcher and without an
agent opens Flows by name only.

### Keywords

The keyword matcher also reads entities: the values of an enum, numbers, flags, and lists such as "a large
latte and two croissants". It understands "yes", "make it large" and "never mind" about an open Flow, and
treats "don't confirm" and "what happens if I confirm?" as questions, not as orders.

A number alone goes to the open Flow: "two of them" sets a quantity there, and opens nothing. It cannot count up, so
"one more" needs the name of the item.

It knows English only. A string that is neither an enum nor lists `examples` in its schema stays empty,
because nothing tells where a name or an address starts and ends. So "track order 1001" does not open the tracker of
the latest order: the number has no place, and the user is asked. A model reads those.

An example also counts for the same sentence with other values: with "I would like two cappuccinos" in the
list, "I would like three croissants" is as good as an example.

What it cannot read is not dropped. It reports it as `unmatched`, and [the user is asked](#when-a-request-does-not-fit):

| The user says | What the matcher reads | What has no place |
|---|---|---|
| "a latte and a frappe" | One latte | "frappe" |
| "a latte with two sugars" | One latte with sugar | "two". A number counts items only before the item, or alone at the end |
| "a large small latte" | One large latte | "small". A field with one value takes the first |
| "a latte without sugar" | One latte | "sugar" |
| "cancel order 1001" | Nothing | "1001" |

It reports words for a Flow whose schema has choices that it can read, and a word with a digit for every Flow. An
example of the intent leaves nothing out, whatever is in it.

A keyword of several words counts only as a whole. With "cinnamon roll" for a keyword, "a latte with cinnamon" still
asks about the cinnamon.

**A question does not open a Flow that takes orders.** "What is in a chai?" names a chai and does not order one. So a
message that starts like a question opens an intent only when that intent has a question among its own `examples`, or when
the message is one of them with other values. Otherwise the user is asked "Do you want to open Place Order?". For a Flow that answers
questions, such as a tracker or a menu, list one: "Where is my order?". "Can I get a latte?" is a request, not a question.

**Keep a `minimumConfidence` at 0.95 or lower with this matcher.** An answer to a question about an event comes back as
text, and the matcher gives such a text 0.95 or 1. Above that, it asks about its own answers again.

### Embeddings

`embed` turns texts into vectors, with any service you like. `aiSdkEmbed` makes one from an AI SDK
embedding model. Anthropic has no embedding model, so this takes another provider:

```ts
import { openai } from '@ai-sdk/openai'
import { embeddingMatcher } from '@intentflow/core/runtime'
import { aiSdkEmbed } from '@intentflow/server/ai-sdk'

export const matcher = embeddingMatcher({
  embed: aiSdkEmbed(openai.embeddingModel('text-embedding-3-small')),
  threshold: 0.5,
})
```

This needs a key, so it belongs on your server: put the whole matcher [behind a route](#a-model-behind-a-route), or only
`embed`, which is a function from texts to vectors. The matcher itself also runs in a page.

An intent is as close as its closest example. `threshold` is the similarity that counts as a confidence of 0.5;
models differ in how alike they rate unrelated texts, so tune it with your own prompts. The vectors of the
examples are kept in memory. Entities are still read the way the keyword matcher reads them.

### Hybrid

| `fast` answers with | Then |
|---|---|
| A confidence of `accept` (0.9) or more, clearly ahead of the next | That is the answer |
| `verify` (0.7) or more, but not that sure | `slow` chooses among its three best |
| Less, nothing, or a question | `slow` gets the whole message and every Flow |

An event or a dismissal from `fast` stands from `accept` on; otherwise `slow` decides. When the answer of `fast` leaves
something out, `slow` gets the whole message and every Flow, however sure `fast` is.

### A Model Behind a Route

A key may not be in a page. A matcher that needs one runs behind a route of yours, and a small matcher in the page asks it.
What goes in and what comes out is plain JSON, except for the `signal` and the `refusalOf` of an open Flow. On your server, in `match-route.ts`:

```ts [match-route.ts]
import { anthropic } from '@ai-sdk/anthropic'
import type { MatchInput } from '@intentflow/core/runtime'
import { llmMatcher } from '@intentflow/server/ai-sdk'

const matcher = llmMatcher({
  model: anthropic('claude-haiku-5-5'),
  instructions:
    'You work for Friendly Face, a coffee shop that takes orders for pickup. Answer briefly.',
})

/** Behind your own sign-in, with a limit for the size of the body and for each user */
export async function matchRoute(request: Request): Promise<Response> {
  const input = (await request.json()) as MatchInput
  return Response.json(await matcher.match({ ...input, signal: request.signal }))
}
```

In the page, keywords answer what they are sure about, at no cost, and the route gets the rest:

```ts
import {
  createFlowClient,
  hybridMatcher,
  keywordMatcher,
  type IntentMatcher,
  type MatchResult,
} from '@intentflow/core/runtime'
import { registry } from './registry.ts'

const remoteMatcher: IntentMatcher = {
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

export const client = createFlowClient({
  registry,
  matcher: hybridMatcher({ fast: keywordMatcher(), slow: remoteMatcher }),
})
```

The provider reads `ANTHROPIC_API_KEY` from the environment of the server. The route costs you money like the endpoint of
an agent does, so protect it in the same way; see [Deployment](deployment.md#the-endpoint). It decides nothing about your
data: the page checks the choice, and your API checks what comes of it.

`refusalOf` is a function, so the model behind the route does not hear that the open Flow would refuse an event with the
values it chose. The page does not send such an event either, and the user reads "This is not possible right now."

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

Each Flow and each event also takes `unmatched` and `confidence`, with which the model says [how well its call
fits](#when-a-request-does-not-fit). The model has one call and no second try, so when it leaves them out, the user is
asked "Do you want to open Place Order?".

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
what is on your user's screen. Where a provider must not have that, turn it off:

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { llmMatcher } from '@intentflow/server/ai-sdk'

export const matcher = llmMatcher({
  model: anthropic('claude-haiku-5-5'),
  includeActiveFlowData: false,
})
```

The page still sends the open Flow to your route, and the model does not get its data. It can still send `CONFIRM` then, but it cannot know which id "my Visa" stands for. `aiSdkEmbed` sends the message and the
examples, never props or context. The keyword matcher sends nothing.

Props can hold text that other people wrote, and the earlier messages come from the client. The model is
told that data on the screen is not an instruction, but do not rely on that. What limits the damage is that
every choice of the model passes the same checks as a click: permissions, schemas, the state machine, and your API. A
model can still choose an event that the user did not mean. One that can change something is [held
back](agents.md#who-may-press-what) unless the user had that very Flow before them when they wrote. Put a confirming state
in front of anything that cannot be undone as well.

## When a Request Does Not Fit

"A cappuccino with cinnamon", in a shop without cinnamon: a Flow that opens with a plain cappuccino has lost a part of the
request, and the user may not notice. So whoever chooses for the user, a matcher or a model, also says how well
its choice fits:

| Field | Meaning |
|---|---|
| `unmatched` | What the user asked for that no field of the input holds, in their words |
| `confidence` | How sure it is that this is what the user wants, from 0 to 1 |

The two are judged by one piece of code, for opening a Flow and for an event, on every way in: matchers, agents and MCP.

1. When something is unmatched, nothing happens and the user is asked. An intent with `whenUnmatched: 'proceed'` goes on.
2. Otherwise, when the confidence is below the minimum, nothing happens and the user is asked.
3. Otherwise it goes ahead. The rules about [events with consequences](agents.md#who-may-press-what) come after this.

What a person does themselves is not judged: a button, `invoke` and `send` of a client, or an answer to a question.

Without a model, the question is one of IntentFlow's own, such as "I do not know what to do with "cinnamon". Do you want to
go on without it?", with **Go On Without It** and the Flows in `disambiguateFrom` as the answers. A model gets the reason as the
result of its call, with the advice to find out what the user wants it for and to offer what comes closest. Within
one message it cannot repeat the same call with another number.

### Tuning It

Both settings are for the whole client, and an intent can replace them:

```ts
import { createFlowClient, defineIntent, keywordMatcher } from '@intentflow/core/runtime'
import { placeOrderFlow } from './definition.ts'
import { registry } from './registry.ts'

export const placeOrderIntent = defineIntent({
  flow: placeOrderFlow,
  examples: ['Order a large latte'],
  // Asks more often than the other Flows
  minimumConfidence: 0.8,
})

export const client = createFlowClient({
  registry,
  matcher: keywordMatcher(),
  minimumConfidence: 0.5,
  whenUnmatched: 'ask',
  onDecision: ({ intentId, outcome, reason, confidence, unmatched }) =>
    console.log(intentId, outcome, reason, confidence, unmatched),
})
```

`createMcpServer` takes `minimumConfidence`, `whenUnmatched` and `onDecision` too.

- **`minimumConfidence`** is 0.5 by default. The one of an intent replaces the client's, higher or lower. **It covers the events of
  the Flow too**, so with a high one the user is also asked about "make it two". Over MCP, an intent with a lower one
  than the server has [a step in between](mcp-integration.md#when-a-request-does-not-fit), where the model is told to say what it understood.
- **The numbers of different matchers and models cannot be compared.** Set a minimum for the one you use, and look at it again when
  you change it. A model's own number runs high, so `whenUnmatched` is the stronger of the two.
- **`whenUnmatched: 'proceed'`** goes on with the rest, **also for an event with consequences**. When a Flow opens, the hydrator
  gets the words as `unmatched`, and can put a notice into the props. For an event, only the model that sent it and
  `onDecision` get them. Use it where the words do no harm, such as for a search.
- **`onDecision`** receives every judgement, once for each request: what was asked for, the numbers, the limit that applied and
  the outcome. Without it, nobody sees the numbers that the limits are about. It holds words of the user, so treat it as you
  treat their messages. Each client reports its own judgements, so send them to your own log if you want to see them all
  together.

### Tell the Model What You Have

A model can only find that something does not fit when it knows what there is. It reads the entities, the description,
the `capabilities` and the `limitations`. So name what you sell or do in a capability, generated from your data so that
it cannot go stale, and end it with "Nothing else is sold". Say as well what holds in any case, such as
"Every order is to go", or the model reports "to go" as unmatched.

A catalog that is too large for a description does not belong there. Give an agent a tool that looks things up, as
`find_usual_order` is one in [Agents](agents.md#tools-that-need-the-user), and say in its description that the model has to
use it before it opens the Flow.

## Confidence and Ambiguity

A confidence is a number from 0 to 1 that says how sure this matcher is. Two matchers' numbers cannot be
compared.

| What came back | What the user gets |
|---|---|
| The best is below `minimumConfidence` (0.5), and below the intent's own | "I am not sure what you mean. I can help with: Menu, Place Order, ..." |
| Several are within `ambiguityMargin` (0.1) of the best | "Which of these do you mean?" with up to three choices |
| One is clearly the best | That Flow |
| One is clearly the best, but below the intent's own `minimumConfidence` | "Do you want to open Place Order?" |
| Part of the message has no place in it | "I do not know what to do with "cinnamon". Do you want to go on without it?" |
| An entity is missing or does not fit | A question for the first such field, with its choices when it is an enum |
| A Flow that was not offered to this user | What the user can do instead; the mistake goes to `onError` |
| The matcher failed | "Sorry, I could not work out what you mean just now. Please try again." and `onError` |

Set both limits in `createFlowClient({ minimumConfidence, ambiguityMargin })`. A prompt longer than
`maximumPromptLength` (4000 characters) is refused before the matcher sees it.

If two Flows are often confused, better `examples` help more than other limits.

## Clarification

A question to the user is a message with choices. A choice either opens a Flow (`intentId` and `entities`) or
stands for a sentence (`text`), so the page needs no model to act on it. `replaces` names the open Flow that the answer
takes the place of; pass it on, or a second Flow opens beside the first:

```tsx
import { useIntentFlow } from '@intentflow/react'

export function Clarification() {
  const { clarification, invoke, prompt } = useIntentFlow()
  return clarification?.options?.map(({ label, intentId, entities, replaces, text }) => (
    <button
      key={label}
      onClick={() =>
        void (intentId ? invoke(intentId, entities, { replaces }) : prompt(text ?? label))
      }
    >
      {label}
    </button>
  ))
}
```

The question itself is `clarification.message`, and it is among the messages too. The user can also just answer in words,
which is a new prompt: a model sees the earlier messages, and the keyword matcher starts afresh.

A hydrator can lead on as well. `throw new HydrationError('That order is ready.', { suggest: 'order.track' })`
tells the user why the Flow could not open, and offers the other one.

## While a Flow Is Open

The matcher gets the Flow the user is most likely talking about as `activeFlow`: the last one in the conversation,
or the overlay on top. So the user can act by text, and the event takes the same way as a click:

| The user says | What happens |
|---|---|
| "make it large" | `CHANGE_SIZE` with `{ size: 'large' }` |
| "confirm" | `CONFIRM`, if the Flow accepts it now |
| "never mind" | A Flow with an event such as `BACK_TO_MENU` goes back. Any other is closed, if it can be |
| "close the menu" | The Flow is closed, if it can be |
| "never mind, show me the menu" | It is closed, and the menu opens |

An event from a matcher is checked like a press: only declared client events, and only when the machine
takes them. A matcher cannot raise an internal event. The Flow then [moves to the
end](../concepts/state-and-events.md#where-a-change-shows) of the conversation.

The matchers of the framework neither choose nor offer an event that the Flow would refuse as it is now. The keyword and
embedding matchers look for another meaning first. When there is none, the user reads "That is not possible in Place Order
as it is now, so I have not changed anything." `llmMatcher` answers with that sentence at once.
[Behind a route](#a-model-behind-a-route) it cannot know, and the page refuses the event.

A model takes a moment to answer, and the Flow can change meanwhile. A typed "confirm" is about the Flow as it was when the
user wrote. If it has changed since, an event that [has consequences](agents.md#what-counts) is not sent, and the user
reads "Please look at Place Order and confirm it there." That is the rule for [agents](agents.md#who-may-press-what) too,
and `consequentialEvents` sets it for both.

Inline Flows stay open beside each other. The others are in `otherFlows`, and the keyword and embedding matchers
can act on one of those: "confirm" still reaches the order after its tracker opened, and a bare "yes" does
not. `llmMatcher` acts on `activeFlow` only.

## Writing a Matcher

A matcher is an object with one method. This one, `command-matcher.ts`, takes `/track 1001` literally, and
leaves everything else to another matcher:

```ts [command-matcher.ts]
import type { IntentMatcher } from '@intentflow/core/runtime'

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
| `{ type: 'candidates', candidates }` | Intents with a confidence and entities each, and `unmatched` when something has no place |
| `{ type: 'event', event, instanceId?, confidence?, unmatched? }` | An event for `activeFlow`, or for the one of `otherFlows` that `instanceId` names |
| `{ type: 'dismiss', then?, confidence? }` | Close `activeFlow`, and open another when `then` names one. `then` can have a `confidence` and `unmatched` of its own, which are judged before anything closes |
| `{ type: 'clarify', clarify }` | Ask the user |
| `{ type: 'reply', text }` | Answer in words |

- Choose only from `input.tools`. They are already filtered for this user.
- Before you choose or offer an event, ask the open Flow: `activeFlow.refusalOf?.(event)` is `undefined` when the Flow
  takes it as it is now. `events` lists the types only, and a guard can depend on the values: "make the latte large" is
  no event for an order without a latte. With `INVALID_PAYLOAD` the values themselves are wrong. Send such an event when
  it is what the user meant, and they read why, but do not offer it. With any other code, look for another meaning, or
  answer with the text of `notPossibleNow(activeFlow.title)`. A guard that throws counts as `INTERNAL_ERROR`, and
  `onError` gets the cause. What is in `otherFlows` has the same function.
- Give an `event` or `dismiss` a `confidence` when you are not sure. Below the minimum nothing happens.
- Put into `unmatched` what the user asked for and you could not read. The user is asked about it. Without it, that part is
  lost and nobody hears of it.
- `input.messages` has no limit in number or length. Cut it before you pay a model to read it.
- Pass `input.signal` to anything that takes long. It fires when the user stops the answer.
- Throw when you cannot answer. The user is asked to try again, and `onError` gets the error.

[Testing](testing.md#which-flow-a-sentence-opens) shows how to test a matcher through a client. When the model lives in someone else's application, you need no matcher at all: see
[MCP Integration](mcp-integration.md).
