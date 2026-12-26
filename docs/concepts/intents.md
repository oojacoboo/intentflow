# Intents

An **intent** is what someone asks for: one thing your application can do for them. It has a name, such as
`order.place`, and you describe how people ask for it with example requests and keywords. Each intent has one
[Flow](flows.md), the screen that answers it.

A message expresses an intent in the person's own words: "Two lattes, please" and "Can I get a croissant?" both ask for
`order.place`. A **matcher** finds which intent a message asks for, and the server opens that intent's Flow.

This is `order.place` in the [coffee shop example](../../examples/coffee-shop/README.md), somewhat shortened:

<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

```ts
import { defineIntent } from '@intentflow/server'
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

"Order a large latte" goes through these steps:

1. **Offer.** The server lists the Flows that this user may open. A Flow they have no permission for is not
   offered to the matcher at all.
2. **Match.** The matcher answers with candidates, each with a confidence and entities:

   ```json
   {
     "intentId": "order.place",
     "confidence": 0.993,
     "entities": { "lines": [{ "size": "large", "item": "latte" }] }
   }
   ```

3. **Check.** The server doesn't take the matcher's word for it. The Flow must be registered and allowed, and
   the entities must fit the schema.
4. **Hydrate and open.** Your [hydrator](flows.md#entities-are-not-props) makes the props, and the Flow
   starts.

The server asks a question instead of guessing when it can't be sure:

| What the matcher found | What the server does |
| --- | --- |
| Nothing with a confidence of `minimumConfidence` (0.5) | Says what it can help with |
| Two intents within `ambiguityMargin` (0.1) of each other | Asks "Which of these do you mean?", with up to three options |
| The intent, but not an entity its Flow requires | Asks for that entity, with a button for each value of an enum |

Both numbers are options of `createFlowServer`. A question is a *clarification*, which the client shows with
its options; see [`clarification`](rendering.md#the-conversation) in the client.

## Messages About an Open Flow

With a Flow open, most messages are about it. "Make it two", "make it large" and "confirm" are not requests
for a new Flow. So the matcher also gets the active Flow: its title, its state, its props and context, and the
events it accepts now. It can answer with one of those events, or with closing the Flow.

Such an event goes through the same checks as a click. That includes "confirm": someone who writes it places
the order, as if they had pressed the button. Only events that the current state accepts are on offer, and the
keyword matcher doesn't act on a message that says *not* to do something. It asks:

```text
User:    don't confirm
Server:  I have not changed anything in Place Order.
         Do you want to do this now?   [Confirm]
```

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
- **Take names, not data.** The schema above has no price and no total. If a model could supply one, someone
  would talk it into a lower one.

## Choosing a Matcher

| Matcher | Needs | Good for |
| --- | --- | --- |
| `keywordMatcher()` | nothing | The default. Tests, demos, a few Flows with clear words |
| `embeddingMatcher({ embed })` | an embedding model | Free wording, cheaply. Entities are still read by the same rules as with keywords |
| `llmMatcher({ model })` | a language model | Free wording, follow-up questions, values that need understanding |
| `hybridMatcher({ fast, slow })` | whatever the two need | Asks `slow` only when `fast` is not sure |

```ts
import { anthropic } from '@ai-sdk/anthropic'
import { hybridMatcher, keywordMatcher } from '@intentflow/server'
import { llmMatcher } from '@intentflow/server/ai-sdk'

const matcher = hybridMatcher({
  fast: keywordMatcher(),
  slow: llmMatcher({ model: anthropic('claude-haiku-5-5') }),
})
```

`hybridMatcher` takes the fast answer from a confidence of 0.9 (`accept`). Between 0.7 (`verify`) and that,
the slow matcher only chooses among the fast one's best three. Below, it starts afresh.

The confidences of two matchers can't be compared: 0.8 from keywords and 0.8 from embeddings mean different
things. If you change the matcher, look at the thresholds again.

`llmMatcher` and `embeddingMatcher` have been tested with mocked models and prepared provider responses, not
with a live model. [AI Orchestration](../guides/ai-orchestration.md) covers them in detail.

A matcher makes one choice for each message. When people ask questions, or for things that take several steps, use an
[agent](../guides/agents.md) in its place. It is offered the same Flows, and reads the same intents.

## A Matcher of Your Own

A matcher is an object with one method. This one sends an order number straight to its order, and leaves
everything else to another matcher:

```ts
import { keywordMatcher, type IntentMatcher } from '@intentflow/server'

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
other open Flows and a `signal`.

## Opening a Flow Without a Message

A button, a link or a follow-up knows which intent it stands for. It calls `invoke('order.track', { orderId })` on
the client, and no matcher or agent takes part. Permissions, entities and hydration are the same. `contextRequires` is
not checked there, because it is about what a message can mean; use `permissions` to keep someone out.
