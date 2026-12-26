# Registry

The **registry** is the list of intents your application answers, each with its Flow. What isn't in it can't be
opened, whatever a user writes or a model answers.

There is one on the server, with everything about each Flow, and a small one on the client, which only knows
the components.

## On the Server

This is the registry of the [coffee shop example](../../examples/coffee-shop/README.md):

<!-- sample file flows/menu/browse/server.ts
export { browseMenu } from 'repo/examples/coffee-shop/flows/menu/browse/server.ts'
-->

<!-- sample file flows/order/place/server.ts
export { placeOrder } from 'repo/examples/coffee-shop/flows/order/place/server.ts'
-->

<!-- sample file flows/order/track/server.ts
export { trackOrder } from 'repo/examples/coffee-shop/flows/order/track/server.ts'
-->

<!-- sample file flows/order/cancel/server.ts
export { cancelOrder } from 'repo/examples/coffee-shop/flows/order/cancel/server.ts'
-->

<!-- sample file shop/shop.ts
export { createShop } from 'repo/examples/coffee-shop/shop/shop.ts'
-->

```ts
import { createFlowServer, createRegistry } from '@intentflow/server'
import { browseMenu } from './flows/menu/browse/server.ts'
import { cancelOrder } from './flows/order/cancel/server.ts'
import { placeOrder } from './flows/order/place/server.ts'
import { trackOrder } from './flows/order/track/server.ts'
import { createShop } from './shop/shop.ts'

const shop = createShop()

export const registry = createRegistry({
  name: 'coffee-shop',
  version: '1.0.0',
  flows: [browseMenu, placeOrder(shop), trackOrder(shop), cancelOrder(shop)],
})

export const flows = createFlowServer({ registry })
```

Each entry is a `FlowRegistration`:

| Part | Made with | What it is |
| --- | --- | --- |
| `flow` | `defineFlow` | The definition, shared with the client. See [Flows](flows.md) |
| `intent` | `defineIntent` | How people ask for it. Required. See [Intents](intents.md) |
| `hydrator` | `defineHydrator` | Makes the props. Without one, the props are the entities |
| `handlers` | `defineEventHandlers` | The work behind the events. See [State and Events](state-and-events.md#handlers) |

A registry can't be changed after it is created. There are no change events, and it doesn't look for Flows in
your files: a Flow is registered when you list it. To add one, create a new registry. Both ideas were in the
original design and are among the things [left out](../reference/deferred.md).

## On the Client

The client maps each `intentId` to a component. `lazy` keeps a component out of the first download:

<!-- sample file flows/order/place/component.tsx
export function PlaceOrder() {
  return null
}
-->

<!-- sample file flows/order/track/component.tsx
export function TrackOrder() {
  return null
}
-->

```ts
import { createClientRegistry } from '@intentflow/react'
import { lazy } from 'react'
import { PlaceOrder } from './flows/order/place/component.tsx'

export const components = createClientRegistry({
  'order.place': PlaceOrder,
  'order.track': lazy(async () => {
    const { TrackOrder } = await import('./flows/order/track/component.tsx')
    return { default: TrackOrder }
  }),
})
```

A Flow that the client has no component for is shown as a notice with its title. That can happen when the
server is newer than an open tab. It also happens when a key is misspelt, so in development the console names the
intent and the ones that the client registry has.

## Permissions

A Flow says who may use it:

```ts
import type { FlowPermissions } from '@intentflow/core'

const permissions: FlowPermissions = {
  auth: 'authenticated', // the session has a userId
  roles: ['barista', 'manager'], // any one of these
  scopes: ['orders:write'], // all of these
  features: ['refunds'], // all of these
}
```

A Flow without `permissions` gets the registry's `defaultPermissions`. **Without those too, it is open to
anyone.** For an app where people sign in, set `defaultPermissions: { auth: 'authenticated' }`.

They are checked against the **session**, which your server makes from the request and never from what the
client says about itself:

<!-- sample setup
import { createRegistry } from '@intentflow/server'
import { createFlowServer } from '@intentflow/server'
const flows = createFlowServer({ registry: createRegistry({ name: 'shop', version: '1', flows: [] }) })
declare function findUser(cookie: string | null): Promise<{ id: string; roles: string[] } | null>
-->

```ts
import { createAgentHandler } from '@intentflow/server'

export const agent = createAgentHandler(flows, {
  async resolveSession(request) {
    const user = await findUser(request.headers.get('cookie'))
    return user ? { userId: user.id, roles: user.roles } : {}
  },
})
```

The server checks them when it offers Flows to a matcher or an agent, when a Flow opens, and again on every event, so a
role that was taken away takes effect at once. A Flow the user may not open is not offered for a message; when
a client asks for it by name, the answer is `AUTH_REQUIRED` or `PERMISSION_DENIED`.

Permissions answer "may this user open this kind of Flow". Whether they may see *this* order is up to your
hydrator and handlers, which get the session too.

## Asking the Registry

The same list serves a menu, a search field or a help page:

<!-- sample setup
import type { Session } from '@intentflow/core'
import type { FlowRegistry } from '@intentflow/server'
declare const registry: FlowRegistry
declare const session: Session
-->

```ts
registry.getFlow('order.place')?.meta.title // 'Place Order'
registry.getCategories() // ['menu', 'orders']
registry.getFlows({ category: 'orders', session }) // only what this user may open

for (const { flow, score } of registry.search('cancel', { session })) {
  console.log(flow.intentId, score) // order.cancel 14
}

const check = registry.checkPermissions('order.track', session)
if (!check.allowed) console.log(check.code, check.reason)
```

| Method | Gives |
| --- | --- |
| `getFlow(intentId)`, `hasFlow(intentId)` | One definition, or whether there is one |
| `getFlows({ category?, session?, activeFlow? })` | The definitions that pass the filter |
| `getRegistration(intentId)` | A Flow with its intent, hydrator and handlers, whether these only read (`isReadOnly`), and whether it can open a child (`startsChildren`) |
| `getCategories()` | The categories in use |
| `search(query, filter?)` | Definitions with a score, the best first. By words, not by meaning |
| `checkPermissions(intentId, session)` | `{ allowed: true }`, or `{ allowed: false, code, reason }` |
| `toToolDefinitions({ session?, activeFlow?, includeContextual? })` | The Flows as tools for a model. With `includeContextual`, also those that need another Flow to be open |
| `toCapabilityManifest({ session? })` | Name, version and Flows as JSON, for documentation or another system |
| `resolveToolName(name)` | The `intentId` behind a tool name |

`search` finds Flows for someone who browses a list. To act on what someone wrote, use the
[matcher](intents.md#from-a-message-to-a-flow).

## Flows as Tools

`toToolDefinitions` gives what a matcher offers to a model. For `order.track`, shortened:

```json
{
  "name": "order_track",
  "intentId": "order.track",
  "title": "Track Order",
  "description": "Track Order: Show the status of an order and when it is ready for pickup\nCan: Gives amounts in cents: 525 is $5.25\nNot to be confused with: order_place, order_cancel\nExample requests: Where is my order? | Is my order ready?",
  "inputSchema": {
    "type": "object",
    "properties": {
      "orderId": {
        "description": "Order number; the latest order without one",
        "type": "string"
      }
    }
  }
}
```

The input is the Flow's `entities`. The props are not mentioned, because no model may supply them.
`llmMatcher` and [agents](../guides/agents.md) use these definitions by themselves, and `@intentflow/mcp` offers the same Flows [to MCP
hosts](../guides/mcp-integration.md), so you only need this method for an integration of your own.

## What It Refuses

`createRegistry` throws a `FlowDefinitionError` when the Flows don't fit together, so a mistake shows when the
server starts, not when a user gets there. It refuses:

- two Flows with the same `intentId`, or with names that become the same tool
- a name that is taken: `send.event`, `dismiss.flow`, `ask.clarification`, and everything that starts with `event.` or
  `event_`
- an entry without a `flow` or an `intent`
- an intent, hydrator or handlers that belong to another Flow, or to another definition with the same `intentId`
- a Flow without a hydrator that requires a prop which is not among its entities, because it could never open
- `defaultPermissions` with a rule that does not exist, or an `auth` other than `'anonymous'` and `'authenticated'`.
  `defineFlow` refuses the same in the `permissions` of a Flow, where a misspelt rule would let anyone in
- a handler for an event that is neither a client event nor a `done.` event of a child Flow
- a handler that names another one which isn't there
- a child Flow, a follow-up, `disambiguateFrom` or `contextRequires` that names a Flow which isn't registered
- a handler such as `done.selcted`, when no Flow ends in that state or no state of the machine takes the event
