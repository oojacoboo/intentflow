# Intents

An **intent** is what someone asks for: one thing your application can do for them. It has a name, such as
`order.place`, and you describe how people ask for it with example requests and keywords. Each intent has one
[Flow](flows.md), the screen that answers it.

A message expresses an intent in the person's own words: "Two lattes, please" and "Can I get a croissant?" both ask for
`order.place`. A **matcher** finds which intent a message asks for, and the page opens that intent's Flow.

This is `order.place` in the [coffee shop example](../../examples/coffee-shop/README.md), somewhat shortened:

<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

```ts
import { defineIntent } from '@intentflow/core/runtime'
import { placeOrderFlow } from './definition.ts'

const intent = defineIntent({
  flow: placeOrderFlow,
  examples: ['Order a large latte', 'I would like two cappuccinos', 'Can I get a croissant?'],
  keywords: ['order', 'buy', 'to go', 'latte', 'cappuccino', 'croissant'],
  disambiguateFrom: ['menu.browse', 'order.track'],
  capabilities: ['Takes several items', 'Charges a saved payment method'],
  limitations: ['Pickup only, no delivery', 'At most 10 of one item'],
})
```

| Option | What it is |
| --- | --- |
| `examples` | What a user might say. At least one is required |
| `keywords` | Words and phrases that point at this intent |
| `disambiguateFrom` | Other intents that a model could mix it up with |
| `capabilities` | What the Flow can do, for the model to read |
| `limitations` | What it cannot do, for the model to read |
| `contextRequires` | `{ activeFlow: 'order.place' }` offers the Flow for a message only while that other one is active |
| `minimumConfidence` | How sure a matcher or a model has to be to open the Flow, or to send it an event, from 0 to 1. Replaces the client's |
| `whenUnmatched` | What happens when part of a request has no place in the input: `'ask'` or `'proceed'`. The client's by default |

The keyword matcher uses the examples and the keywords, the embedding matcher the examples, and a model reads
everything but the keywords. An intent holds no schema: what can be read from a message is the Flow's own
`entities`, so that a click, a model and an MCP host all supply the same input.

## The Name of an Intent

The name is the `intentId` in the definition of the Flow, such as `order.place`, `order.track` or `menu.browse`: a
domain, a dot, and an action. It is lower case, with underscores inside a part (`account.update_payment`), and
may have more than two parts.

A model and an MCP host know the Flow as a tool with an underscore for each dot: `order_place`. Many model
APIs don't allow a dot in the name of a tool. The registry refuses two Flows whose names would become the same
tool, and names longer than 64 characters.

## From a Message to a Flow

"Order a large latte" goes through these steps, all of them in the client, which is a page here:

1. **Offer.** It lists the Flows that this user may open. A Flow they have no permission for is not
   offered to the matcher at all.
2. **Match.** The matcher answers with candidates, each with a confidence and entities:

   ```json
   {
     "intentId": "order.place",
     "confidence": 0.993,
     "entities": { "lines": [{ "size": "large", "item": "latte" }] }
   }
   ```

3. **Check.** The client doesn't take the matcher's word for it. The Flow must be registered and allowed, and
   the entities must fit the schema.
4. **Judge.** It asks how well the request fits. When the user wants something that the Flow has no place for,
   or the matcher is not sure enough that they want this Flow, they are asked and nothing opens.
5. **Hydrate and open.** Your [hydrator](flows.md#entities-are-not-props) makes the props, and the Flow
   starts.

The user is asked a question when nobody can be sure:

| What the matcher found | What happens |
| --- | --- |
| Nothing with a confidence of `minimumConfidence` (0.5) | The user reads what they can ask for |
| Two intents within `ambiguityMargin` (0.1) of each other | "Which of these do you mean?", with up to three options |
| The intent, but not an entity its Flow requires | A question for that entity, with a button for each value of an enum, five at most |
| The intent, and something the Flow has no place for | A question whether to go on without it |
| The intent, but below its own `minimumConfidence` | "Do you want to open Place Order?" |

Both numbers are options of `createFlowClient`, and an intent can have its own `minimumConfidence`; see
[Tuning the Limits](#tuning-the-limits). A question is a *clarification*, which the page shows with its options; see
[`clarification`](rendering.md#the-conversation).

The keyword matcher opens an intent for a question, such as "Do you have oat milk?", only when the intent has a question
among its `examples`. Give it one if a question should open the Flow.

## Messages About an Open Flow

With a Flow open, most messages are about it. "Make it two", "make it large" and "confirm" are not requests
for a new Flow. So the matcher also gets the active Flow: its title, its state, its props and context, and the
events it accepts now. It can answer with one of those events, or with closing the Flow.

Such an event goes through the same checks as a click. That includes "confirm": someone who writes it places
the order, as if they had pressed the button, when the Flow is still as it was when they wrote. Only events that the
current state accepts are on offer, and the
keyword matcher doesn't act on a message that says *not* to do something. It asks:

```text
User:    don't confirm
Answer:  I have not changed anything in Place Order.
         Do you want to do this now?   [Confirm]
```

With several answers it asks "Which of these do you want?". An answer is only something that the Flow takes as it is
now, guards included. "Make the latte large" in an order without a latte offers to add a large latte, and never to
change one. "Remove the latte" offers nothing there, because all that is left would add one. The user reads:

```text
That is not possible in Place Order as it is now, so I have not changed anything.
```

The same limits hold for an event as for opening the Flow: "add a mocha and a frappe" adds nothing when there is no
frappe, and asks.

Words that change an open Flow also move it to the end of the conversation, where the user reads. See [Where a Change
Shows](state-and-events.md#where-a-change-shows).

If a slip would be expensive, put a state between the request and the action, as `order.cancel` does with
`confirming`.

## Entities

The `entities` schema says what can be read from a message, and its descriptions tell a model how:

```ts
import * as z from 'zod'

const entities = z.object({
  orderId: z.string().optional().describe('Order number; the latest order without one'),
})
```

- **Make optional what a user may leave out**, and decide in the hydrator what that means. A required entity
  that is missing leads to a question.
- **Prefer an enum to a free string** where you know the values. The keyword matcher can read enum values,
  numbers and booleans, and lists of objects with a required enum. It leaves other strings out unless the
  schema lists `examples`. A model can fill in all of them.
- **Give what people say a place**, even when your Flow does not need it. The keyword matcher asks about "Track order
  1001" unless the entities have a place for the number that it can read, such as a number field: the user said something
  that would be dropped.
- **Take names, not data.** The schema above has no price and no total. If a model could supply one, someone
  would talk it into a lower one.

## Tuning the Limits

Two settings say when a request made of words goes ahead without a question. Both are options of `createFlowClient`, and an
intent can have its own:

- **`minimumConfidence`** is how sure the matcher or the model has to be. It counts for opening the Flow and for each
  event that words send to it.
- **`whenUnmatched`** is about what the user asked for and no field holds. `'ask'`, which you get without it, does nothing
  and asks. `'proceed'` goes on with the rest. The hydrator then gets the words in `unmatched`, so that the Flow can say
  what is missing.

`whenUnmatched` is the stronger of the two, because a model's number runs high. A model that has just filled in four
fields says 0.9, also when it dropped the oat milk. **`'proceed'` counts for events as well, with consequences or without.**
For an event, only the model that sent it and `onDecision` get the words, and your handler does not.

`onDecision` tells you about each judgement, so you can see what a limit would do before you set it:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/core/runtime'
declare const registry: FlowRegistry
declare function log(entry: object): void
-->

```ts
import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'

const client = createFlowClient({
  registry,
  matcher: keywordMatcher(),
  onDecision({ intentId, event, outcome, reason, confidence, unmatched }) {
    log({ intentId, event, outcome, reason, confidence, unmatched })
  },
})
```

- `text`, which the sample leaves out, is what the user wrote, and `unmatched` holds words of theirs too. Treat them as
  you treat messages.
- **The numbers of different matchers and models can't be compared**: 0.8 from keywords and 0.8 from embeddings mean
  different things. If you change the matcher or the model, look at the limits again.
- Stay at 0.95 or below with the keyword matcher. An answer that it offered itself comes back with 0.95, so with a higher
  minimum it asks about its own answers again.
- What a person does with a press has no confidence, and is never asked about.

## Choosing a Matcher

A client gets either a `matcher` or an `agent`. There is no default, and one without both can open Flows by name only.

| Matcher | Needs | Good for |
| --- | --- | --- |
| `keywordMatcher()` | nothing | Tests, demos, a few Flows with clear words. It runs in the page |
| `embeddingMatcher({ embed })` | an embedding model | Free wording, cheaply. Entities are still read by the same rules as with keywords |
| `llmMatcher({ model })` | a language model | Free wording, follow-up questions, values that need understanding |
| `hybridMatcher({ fast, slow })` | whatever the two need | Asks `slow` only when `fast` is not sure |

`llmMatcher` and an embedding model need a key, and a key may not be in a page. So there they work behind a route of
yours, and the page asks that route. [AI Orchestration](../guides/ai-orchestration.md#a-model-behind-a-route) has the
route and the matcher that asks it:

<!-- sample file remote-matcher.ts
import type { IntentMatcher } from '@intentflow/core/runtime'
export declare const remoteMatcher: IntentMatcher
-->

```ts
import { hybridMatcher, keywordMatcher } from '@intentflow/core/runtime'
import { remoteMatcher } from './remote-matcher.ts'

const matcher = hybridMatcher({ fast: keywordMatcher(), slow: remoteMatcher })
```

`hybridMatcher` takes the fast answer from a confidence of 0.9 (`accept`). Between 0.7 (`verify`) and that,
the slow matcher only chooses among the fast one's best three. Below, it starts afresh.

`llmMatcher` and `embeddingMatcher` have been tested with mocked models and prepared provider responses, not
with a live model. [AI Orchestration](../guides/ai-orchestration.md) covers them in detail.

A matcher makes one choice for each message. When people ask questions, or for things that take several steps, use an
[agent](../guides/agents.md) in its place. It is offered the same Flows, and reads the same intents.

## A Matcher of Your Own

A matcher is an object with one method. This one sends an order number straight to its order, and leaves
everything else to another matcher:

```ts
import { keywordMatcher, type IntentMatcher } from '@intentflow/core/runtime'

export function orderNumberMatcher(next: IntentMatcher = keywordMatcher()): IntentMatcher {
  return {
    async match(input) {
      const orderId = /^#?(\d{4,})$/.exec(input.text.trim())?.[1]
      if (orderId === undefined) return next.match(input)
      return {
        type: 'candidates',
        candidates: [{ intentId: 'order.track', confidence: 1, entities: { orderId } }],
      }
    },
  }
}
```

It can answer with `candidates`, an `event` for the open Flow, a `dismiss`, a question (`clarify`) or a text
(`reply`). Its input is the `text`, the earlier `messages`, the `tools` that are on offer, the `activeFlow`,
other open Flows and a `signal`. An open Flow has its `events`, and `refusalOf(event)`, which says whether the Flow
would refuse one with these values. See [Writing a Matcher](../guides/ai-orchestration.md#writing-a-matcher).

## Opening a Flow Without a Message

A button, a link or a follow-up knows which intent it stands for. It calls `invoke('order.track', { orderId })` on
the client, and no matcher or agent takes part. Permissions, entities and hydration are the same. `contextRequires` is
not checked there, because it is about what a message can mean; use `permissions` to keep someone out.
