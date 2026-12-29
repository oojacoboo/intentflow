---
description: What the API behind an IntentFlow application has to check. A Flow runs on the user's device, so prices, permissions and payments are up to your API.
---

# Your API

A Flow lives in the client: in a page, in an app, or in the card inside a chat. It calls your API like any other part of
your application, to read what it shows and to do what the user confirms. **Whether something is allowed, and what it
costs, is the API's answer.**

A Flow is not a security boundary. Someone can change their copy of the page and put a Flow into any state they like. They
then see a receipt for an order that does not exist, on their own screen. What leaves the page is a request with their own
sign-in, and they could send the same one with `curl`. So an API that does not protect itself is not protected by
IntentFlow, and one that does needs nothing new for it.

Most of this page is true for any API that a browser calls. The points about keys and wording are what a Flow adds. The
examples are from the API of the [coffee shop](../../examples/coffee-shop/README.md), in `server/api.ts` and
`shop/shop.ts`.

## Six Points

### 1. Check Every Request as if No Flow Existed

Who asks, may they do this, does this record belong to them, is it still possible? The coffee shop looks for an order only
among those of the customer who asks. Someone else's order number gets the same answer as one that does not exist.

Do not count on anything that a Flow checks. Its state machine, its guards, its schemas and its `permissions` make the
screen right for an honest user. A dishonest one skips them.

### 2. Decide Prices, Totals, Names and Stock Yourself

Never take them from the request. An order for the coffee shop names the item, the size, the quantity and the extras, and
the shop looks up the price.

When the user agreed to an amount, take the amount as well, and refuse when it is no longer right. The page sends the
`total` that was on the button. If the menu has changed since, the shop refuses with the new prices, and the Flow shows
them for the user to agree to.

### 3. Take an Idempotency Key

Take one for everything that must not happen twice. When the connection breaks, the client cannot know whether an order was
placed, so the user presses again. Each handler gets an `idempotencyKey` for this, and sends it along.

- **Give the same key the first answer again**, whether that was a yes or a refusal of your rules, such as a declined card.
  The client counts both as answers, and its next try has a new key.
- **A fault of your own is no answer**, such as a database that is down. Do not keep it, so that the same key can try again.
- **Look the key up before you check anything else.** The second try of an order that went through must not be refused
  because the last croissant is now gone.
- **Keep the keys of different users apart**, because the client makes them.
- **The same key can come with something else.** The key names the event and its try, not what was sent with it. A user
  whose first answer was lost may change something and send it again under the same key. Never carry that out as a new
  request. Give the first answer again, so that the client can show what really happened, or refuse in words that say so.

This is the whole of it, for one process. `place` checks the order and takes the payment:

<!-- sample file shop/order.ts
export * from 'repo/examples/coffee-shop/shop/order.ts'
-->

<!-- sample file shop/shop-error.ts
export * from 'repo/examples/coffee-shop/shop/shop-error.ts'
-->

<!-- sample setup
import type { OrderInput } from 'repo/examples/coffee-shop/shop/order.ts'
declare function place(customerId: string, input: OrderInput): Promise<Order>
-->

```ts
import type { Order } from './shop/order.ts'
import { ShopError } from './shop/shop-error.ts'

const answers = new Map<string, Promise<Order>>()

export async function placeOnce(customerId: string, idempotencyKey: string, input: OrderInput) {
  const key = JSON.stringify([customerId, idempotencyKey])
  const kept = answers.get(key)
  if (kept) return kept
  // Kept before it is there, so that a second request with the key waits for the first
  const answer = place(customerId, input)
  answers.set(key, answer)
  try {
    return await answer
  } catch (error) {
    if (!(error instanceof ShopError)) answers.delete(key)
    throw error
  }
}
```

In a database, keep the key in a column with a unique index, in the same transaction as the order, and hand it on to your
payment provider. How long to keep keys is up to you. A page can keep a Flow for days, and its next press then has the
key of the last one, so a week is not too long.

The coffee shop gives the first answer again. Its handler compares it with what it sent, and when the two are different, the
receipt says "Your first try had already gone through, so this is the order as it was then."

### 4. Refuse in Words That a User Can Read

Send them with a code that a handler can tell from a fault. This is what the coffee shop answers when a card is declined:

```json
{
  "code": "declined",
  "message": "Mastercard ending 0002 was declined, and nothing was charged. Choose another way to pay and try again.",
  "paymentMethodId": "mastercard-0002"
}
```

It names what was declined, because an answer to a lost first try can come back after the user has chosen another card.

A handler turns such a refusal into a state of the Flow, and lets everything else be thrown:

<!-- sample setup
import type { cancelOrderFlow as flow } from 'repo/examples/coffee-shop/flows/order/cancel/definition.ts'
import type { ShopApi } from 'repo/examples/coffee-shop/shop/client.ts'
import type { HandlerInput, HandlerResult } from '@intentflow/core/runtime'
import { ShopError } from './shop/shop-error.ts'
declare const api: ShopApi
type Input = HandlerInput<typeof flow>
type Result = HandlerResult<typeof flow>
-->

```ts
async function confirm({ props, signal }: Input): Promise<Result> {
  try {
    await api.cancelOrder(props.order.id, { signal })
  } catch (error) {
    if (!(error instanceof ShopError)) throw error
    return { event: { type: 'REFUSED', reason: error.message } }
  }
  return { event: { type: 'CANCELLED' } }
}
```

A refusal that is returned counts as an answer, and the user can go on from there. What is thrown takes the Flow back to
where it was, with the same key for the next try. So do not throw for a declined card, and do not return an event for a
server that did not answer. [State and Events](../concepts/state-and-events.md#when-something-goes-wrong) has the rest.

### 5. Send Only What This User May See

What a hydrator returns is in the user's browser, and perhaps in its storage. A model that is asked about an open Flow
reads it as well, so it is with the provider of that model, unless `includeFlowData` is `false`. Over MCP, the host gets it
in any case. If your API sends a whole customer record and the component shows the first name, the rest has left too.

The same holds for the route behind a [reader](../concepts/registry.md#the-flows), such as `GET /api/orders/1001`, which the
client asks each time an order may have changed. It is a route like any other: it looks only among the orders of the
customer who asks, and answers 404 for the rest. Have your reader turn that into `undefined`.

### 6. Take the Same Requests From Every Client

The page, the app and the MCP server send the same requests to the same routes. The rules are then written once, and it
does not matter which of them a Flow was opened in. Only the sign-in differs: a cookie, the token of an app, or a token
that your MCP server has for its caller.

And limit the rate. A model can call tools faster than a person can press buttons.

## Credentials

A hydrator and a handler use the sign-in that your page has already. A cookie of your own site goes along by itself. A token
belongs in your API client, which is made once and given to the registry, as in [the coffee
shop](../concepts/registry.md#the-flows).

**Never put credentials into props, context or entities.** Those go into the storage, to the model, and through an MCP host.

The `session` and the `permissions` of IntentFlow are no credentials either. They hide a Flow from those who cannot use it,
and protect nothing; see [Permissions](../concepts/registry.md#permissions).

## The Endpoint for a Model

If your page uses a model, you also have [an endpoint](agents.md) that passes the conversation to it. It is a part of your
API that spends your money, so it needs a sign-in, a limit for each user, and a spending limit with the provider;
[Deployment](deployment.md#the-endpoint) lists what to set. It holds no Flows and places no orders. Give it no tool of its
own that changes something: such a call would go past the screen that the user confirms.
