# Registry

The **registry** is the list of intents your application answers, each with its Flow. What isn't in it can't be
opened, whatever a user writes or a model answers.

There are two. The registry says everything about each Flow, and belongs to the client that runs the Flows: a page, an
app, or your MCP server. The component registry only says which React component draws which Flow.

## The Flows

This is the registry of the [coffee shop example](../../examples/coffee-shop/README.md), in `flows/registry.ts`:

<!-- sample file flows/menu/browse/registration.ts
export { browseMenu } from 'repo/examples/coffee-shop/flows/menu/browse/registration.ts'
-->

<!-- sample file flows/order/place/registration.ts
export { placeOrder } from 'repo/examples/coffee-shop/flows/order/place/registration.ts'
-->

<!-- sample file flows/order/track/registration.ts
export { trackOrder } from 'repo/examples/coffee-shop/flows/order/track/registration.ts'
-->

<!-- sample file flows/order/cancel/registration.ts
export { cancelOrder } from 'repo/examples/coffee-shop/flows/order/cancel/registration.ts'
-->

<!-- sample file shop/client.ts
export * from 'repo/examples/coffee-shop/shop/client.ts'
-->

```ts [flows/registry.ts]
import { createRegistry } from '@intentflow/core/runtime'
import type { ShopApi } from '../shop/client.ts'
import { browseMenu } from './menu/browse/registration.ts'
import { cancelOrder } from './order/cancel/registration.ts'
import { placeOrder } from './order/place/registration.ts'
import { trackOrder } from './order/track/registration.ts'

/** Every Flow of the shop, with its API as the user who is asking */
export const createShopFlows = (api: ShopApi) =>
  createRegistry({
    name: 'coffee-shop',
    version: '1.0.0',
    readers: { order: (id, { signal }) => api.findOrder(id, { signal }) },
    flows: [browseMenu, placeOrder(api), trackOrder(api), cancelOrder(api)],
  })
```

It takes the **API client**, so the same Flows run with another connection in each place. The page gives one that uses
the user's sign-in in the browser. The MCP server makes one for each caller. A test gives one that calls the API in the
same process:

```ts
import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'
import { createShopFlows } from './flows/registry.ts'
import { createShopClient } from './shop/client.ts'

// The address of the page itself
const api = createShopClient({ url: '' })

export const client = createFlowClient({
  registry: createShopFlows(api),
  matcher: keywordMatcher(),
})
```

`readers` says how to ask your API for a record that Flows are [about](state-and-events.md#flows-about-the-same-record), one
for each name in `about`. It answers `undefined` when there is no such record.

Each entry of `flows` is a `FlowRegistration`:

| Part | Made with | What it is |
| --- | --- | --- |
| `flow` | `defineFlow` | The definition. See [Flows](flows.md) |
| `intent` | `defineIntent` | How people ask for it. Required. See [Intents](intents.md) |
| `hydrator` | `defineHydrator` | Makes the props. Without one, the props are the entities |
| `handlers` | `defineEventHandlers` | The work behind the events. See [State and Events](state-and-events.md#handlers) |

A registry can't be changed after it is created. There are no change events, and it doesn't look for Flows in
your files: a Flow is registered when you list it. To add one, create a new registry. Both ideas were in the
original design and are among the things [left out](../reference/deferred.md).

## The Components

The page maps each `intentId` to a component. `lazy` keeps a component out of the first download:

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

A Flow without a component is shown as a notice with its title. That happens when a key is misspelt, so in development
the console names the intent and the ones that the component registry has.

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

They are checked against the **session**, which you give to the client:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/core/runtime'
declare const registry: FlowRegistry
declare const user: { id: string; roles: string[] }
-->

```ts
import { createFlowClient } from '@intentflow/core/runtime'

const client = createFlowClient({
  registry,
  session: { userId: user.id, roles: user.roles },
})
```

**`permissions` and `session` hide a Flow from those who cannot use it. They protect nothing.** They run on the user's
device, and a user can change what runs there. What someone may do is up to your API, which asks for it with each request;
see [Your API](../guides/your-api.md). The session is a copy of what your API says, so that nobody is offered what it
would refuse.

The client checks them when it offers Flows to a matcher or an agent, when a Flow opens, and on every event. A Flow the
user may not open is not offered for a message; when a button asks for it by name, the answer is `AUTH_REQUIRED` or
`PERMISSION_DENIED`. A client has one session for its whole life, so make a new one when somebody signs in or out.

Hydrators and handlers do not get the session. Your API knows who is asking from the credentials of the request.

## Asking the Registry

The same list serves a menu, a search field or a help page:

<!-- sample setup
import type { Session } from '@intentflow/core'
import type { FlowRegistry } from '@intentflow/core/runtime'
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
hosts](../guides/mcp-integration.md), so you only need this method for an integration of your own. In that case, let the
model say how well its call fits as well:

<!-- sample setup
import type { FlowRegistry, ToolDefinition } from '@intentflow/core/runtime'
declare const registry: FlowRegistry
declare const definition: ToolDefinition
-->

```ts
import { createFlowEngine, takeReading, withReading } from '@intentflow/core/runtime'

const engine = createFlowEngine({ registry })

// What the model is offered: the entities, with "unmatched" and "confidence"
const inputSchema = withReading(definition.inputSchema)

async function open(given: Record<string, unknown>) {
  const { input, reading } = takeReading(given)
  const request = { intentId: definition.intentId, entities: input, reading }
  // Throws NEEDS_CLARIFICATION when the user has to be asked first
  engine.check(request)
  return engine.open(request)
}
```

`open` and `send` of the engine judge the reading themselves. Call `check` before them when you ask the user to confirm
something, so that nobody confirms what is then refused.

## What It Refuses

`createRegistry` throws a `FlowDefinitionError` when the Flows don't fit together, so a mistake shows when the
page loads, not when a user gets there. It refuses:

- two Flows with the same `intentId`, or with names that become the same tool
- a name whose tool is taken: `send.event`, `dismiss.flow`, `ask.clarification`, and everything that starts with `event.` or
  `event_`. The MCP server also refuses `flow.send_event` and `flow.ui_run`
- an entity named `unmatched`, `confidence` or `replaces`, or a field of an event named `unmatched` or `confidence`. With
  these a model says [how well its request fits](../guides/ai-orchestration.md#when-a-request-does-not-fit), and which open
  Flow a new one takes the place of
- an entry without a `flow` or an `intent`
- a Flow that is about a record which has no reader
- an intent, hydrator or handlers that belong to another Flow, or to another definition with the same `intentId`
- a Flow without a hydrator that requires a prop which is not among its entities, because it could never open
- `defaultPermissions` with a rule that does not exist, or an `auth` other than `'anonymous'` and `'authenticated'`.
  `defineFlow` refuses the same in the `permissions` of a Flow, where a misspelt rule would let anyone in
- a handler for an event that is neither a client event nor a `done.` event of a child Flow
- a handler that names another one which isn't there
- a child Flow, a follow-up, `disambiguateFrom` or `contextRequires` that names a Flow which isn't registered
- a handler such as `done.selcted`, when no Flow ends in that state or no state of the machine takes the event
