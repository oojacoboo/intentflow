# Protocol Overview

**A Flow does not travel.** It lives in the client: the page, the app, or the view in an MCP host. The client runs its state
machine and calls your API, in the form that your API has. There is no protocol of ours between the two, and none that a
client in another language could follow to show Flows: it would have to run the machines itself.

What these pages specify is the little that has a fixed form:

- [`FlowSnapshot`](#flowsnapshot): how a Flow stands, as plain data. Components, tests, a model and an MCP host read it.
- [Questions](#questions): what the user is asked when a message could mean several things.
- [Errors](errors.md): every code, and who shows it.
- [Transport](transport.md): the request to an endpoint that asks a model, which is
  [AG-UI](https://docs.ag-ui.com) with nothing added.

| Between | What travels | Specified by |
|---|---|---|
| The client and your API | Your own requests, such as `POST /api/orders` | You. [Your API](../guides/your-api.md) has what it must do |
| The client and the [endpoint](../guides/agents.md) for a model | The conversation, the tools, and the open Flows as a text for the model | [Transport](transport.md) |
| An MCP host and your MCP server | Tool calls. A result has the snapshot in its `_meta`, and a text for the model | MCP, and [MCP Integration](../guides/mcp-integration.md) |
| The client and its component | The snapshot, taken apart by the hooks | This page |

The snapshots that go to a model or an MCP host are for reading. Nobody sends one back, and nothing that is sent back would be
believed: your API decides by what it knows itself.

## FlowSnapshot

Everything that is needed to show one open Flow, always complete and never a change to an earlier one. The state of a client,
`getState().flows`, is a list of them, and `useFlow` gives a component its own. This one is an order after it was paid:

```json
{
  "v": 1,
  "instanceId": "31c606b87db32abb910cda93246f2b42",
  "intentId": "order.place",
  "title": "Place Order",
  "revision": 4,
  "status": "done",
  "state": "confirmed",
  "context": {
    "lines": [
      {
        "itemId": "latte",
        "name": "Latte",
        "size": "small",
        "quantity": 1,
        "extras": [],
        "sizes": [
          { "size": "small", "price": 425 },
          { "size": "medium", "price": 475 },
          { "size": "large", "price": 525 }
        ]
      }
    ],
    "notice": null,
    "paymentMethodIds": ["visa-4242", "gift-card"],
    "paymentMethodId": "visa-4242",
    "failure": null,
    "failedPaymentMethodId": null,
    "receipt": {
      "orderId": "1001",
      "customerFirstName": "Alex",
      "lines": [
        {
          "itemId": "latte",
          "name": "Latte",
          "size": "small",
          "quantity": 1,
          "extras": [],
          "amount": 425
        }
      ],
      "total": 425,
      "paidWith": "Visa ending 4242",
      "readyAt": "2026-12-26T10:45:38.831Z"
    }
  },
  "tags": [],
  "events": [],
  "props": {
    "lines": [
      {
        "itemId": "latte",
        "name": "Latte",
        "size": "large",
        "quantity": 1,
        "extras": [],
        "sizes": [
          { "size": "small", "price": 425 },
          { "size": "medium", "price": 475 },
          { "size": "large", "price": 525 }
        ]
      }
    ],
    "notice": null,
    "paymentMethods": [
      { "id": "visa-4242", "label": "Visa ending 4242" },
      { "id": "gift-card", "label": "Gift Card" }
    ],
    "pickupPlace": "Friendly Face, 12 Market Street"
  },
  "output": { "orderId": "1001" },
  "displayMode": "inline",
  "dismissable": true,
  "about": { "record": "order", "id": "1001" },
  "followUp": {
    "intentId": "order.track",
    "label": "Track Order",
    "entities": { "orderId": "1001" }
  },
  "updatedAt": "2026-12-26T10:44:08.835Z"
}
```

A moment later there is a next revision. The client has then asked for order 1001, and `props.order` holds it.

| Field | Type | Present | Meaning |
|---|---|---|---|
| `v` | `1` | always | Version of this format |
| `instanceId` | string | always | Name of this open Flow. The client makes it up at random |
| `intentId` | string | always | The intent that the Flow answers, and so the component to draw |
| `title` | string | always | The Flow's title, for a heading, a dialog's name or a notice |
| `flowVersion` | string | when the Flow has a `version` | Version of the definition. A client with a `storage` [leaves out a Flow of another one](../concepts/state-and-events.md#after-a-reload) |
| `revision` | integer | always | 1 when the Flow opens, and 1 more with each change that can be seen |
| `status` | string | always | `active`, `done` or `dismissed`. See below |
| `state` | string, object | always | Where the state machine stands. See below |
| `context` | object | always | The state machine's data, such as the lines of the order. Can be empty |
| `tags` | string[] | always | Labels of the current state, such as `busy`. Can be empty |
| `events` | string[] | always | Events the user can send now. Empty unless the status is `active` |
| `props` | object | always | What the hydrator loaded for the Flow, valid by its `schema` |
| `output` | any | when finished, if it has one | Result of the Flow |
| `displayMode` | string | always | `inline`, `modal`, `sheet` or `fullscreen` |
| `dismissable` | boolean | always | Whether the user may close it before it is finished |
| `collapseOn` | string | when it is not `same-flow` | What collapses it to a line: `any-flow` or `never`. See [When a Flow Collapses](../concepts/flows.md#when-a-flow-collapses) |
| `about` | object | when the Flow is about a record, once there is one | The `record`, which is the name of the prop that holds it, and its `id`. See [Flows About the Same Record](../concepts/state-and-events.md#flows-about-the-same-record) |
| `parentInstanceId` | string | for a child Flow | The Flow that waits for this one |
| `followUp` | object | when finished, if it has one | A Flow to offer next: `intentId`, and maybe `label` and `entities` |
| `dismissReason` | string | when `dismissed` | Why it ended. See below |
| `updatedAt` | string | always | Time of the change, ISO 8601, by the clock of the client |

Optional fields are left out when they do not apply. They are never `null`.

**`status`.** An `active` Flow goes on. A `done` one has reached its end and stays on screen, for example as
a receipt, until it is closed. One with a `parentInstanceId` closes by itself, once its parent
[has taken its end](../concepts/state-and-events.md#child-flows). A `dismissed` one is gone; you see it in a result or an
event that says so, and not among `getState().flows`.

**`state`.** A string such as `"reviewing"` for a simple machine. For a machine with states inside states it is
an object: `{ "payment": "choosing" }` is the state `choosing` in the state `payment`, and an object with several
keys has several regions at once, each in its own state. A machine that has no states gives `{}`.

**`events`.** An event without a payload is listed only when it is possible now. An event with a payload is
listed when it could be, because the answer can depend on the payload; that is decided when it arrives.
The list has names only. What the payload looks like is in the Flow's definition.

**`dismissReason`** is one of:

| Reason | Meaning |
|---|---|
| `completed` | A finished Flow was closed, or a child gave its result to its parent |
| `cancelled` | The user closed it, or its parent went on without it |
| `replaced` | Another Flow took its place |
| `expired` | Your page closed it with the reason `timeout` |
| `error` | It started one child Flow after another without end, which is a mistake in its definition |

**Whoever reads the snapshot sees the whole context and all props.** What a user, or the model of an MCP host, must not know
does not belong in either, whether a component shows it or not.

## Questions

When a message can mean several things, or something is missing, the user is asked. The client has the open question in
`getState().clarification`, and its text is the last message of the conversation too. [Clarification](../guides/ai-orchestration.md#clarification) shows a
component for it.

```json
{
  "message": "Which of these do you mean?",
  "options": [
    {
      "label": "Track Order",
      "description": "Show the status of an order and when it is ready for pickup",
      "intentId": "order.track"
    },
    {
      "label": "Cancel Order",
      "description": "Cancel an order that is not ready yet. The screen asks to confirm it",
      "intentId": "order.cancel"
    }
  ]
}
```

| Field | Type | Present | Meaning |
|---|---|---|---|
| `message` | string | always | The question |
| `field` | string | sometimes | The entity, or the field of an event, that it is about |
| `options` | array | sometimes | Answers to offer. Without them, the user answers in words |
| `options[].label` | string | always | Text of the button |
| `options[].description` | string | sometimes | A sentence about it |
| `options[].intentId` | string | sometimes | The intent whose Flow this answer opens. Call `invoke` with it |
| `options[].entities` | object | sometimes | Entities for that `invoke` |
| `options[].replaces` | string | sometimes, with an `intentId` | The open Flow that this answer takes the place of. Pass it to `invoke`, or a second Flow opens beside the first |
| `options[].text` | string | sometimes | What to send as the user's next message, when there is no `intentId` |

An option with neither `intentId` nor `text` is answered with its `label` as a message. "What happens if I
confirm?" gets a question whose option has a `text`:

```json
{
  "message": "I have not changed anything in Place Order. Do you want to do this now?",
  "options": [{ "label": "Confirm", "text": "confirm" }]
}
```

An agent's question can offer a Flow that may change something as soon as it opens. The client writes that option itself:
the `label` is the title with the input, such as `Refund, with order number "A1"`, and the `description` is "This can
change something as soon as it opens." Show both as they are, because the press is the user's yes to exactly that.

When part of a message has no place in a Flow, nothing opens and nothing changes. The question names that part, and the
`description` of an answer says what a press would open:

```json
{
  "message": "I do not know what to do with \"cinnamon\". Do you want to go on without it?",
  "options": [
    {
      "label": "Go On Without It",
      "description": "Place Order, with items (item \"latte\")",
      "intentId": "order.place",
      "entities": { "lines": [{ "item": "latte" }] }
    }
  ]
}
```

Show the description. A press is an `invoke` like any other, and the user is not asked again. The question is gone when they
write or press something else.

## Schemas for Other Languages

A program in another language that reads snapshots, such as a test tool, a log or your API, can get JSON Schemas for them, and
for the schemas of your Flows:

<!-- sample setup
import { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

```ts
import { clarifyPayloadSchema, flowErrorPayloadSchema, flowSnapshotSchema } from '@intentflow/core'
import * as z from 'zod'

const schemas = {
  FlowSnapshot: z.toJSONSchema(flowSnapshotSchema),
  FlowError: z.toJSONSchema(flowErrorPayloadSchema),
  Clarify: z.toJSONSchema(clarifyPayloadSchema),
  // Of one Flow: its props, what may be asked for, and the payload of one event
  PlaceOrderProps: z.toJSONSchema(placeOrderFlow.schema),
  PlaceOrderEntities: z.toJSONSchema(placeOrderFlow.entities),
  PlaceOrderChangeSize: z.toJSONSchema(placeOrderFlow.events.CHANGE_SIZE),
}
console.log(JSON.stringify(schemas, null, 2))
```

The first three let unknown fields through, so a validator made from them does not break when a later version adds one. The
messages of AG-UI are specified at [docs.ag-ui.com](https://docs.ag-ui.com); `@ag-ui/core/schemas` has their schemas.

## Versions

- Every snapshot has `v: 1`. A change that old readers cannot read will have another number.
- New fields can appear without a new `v`. Ignore the ones you do not know.
- `RUN_STARTED` of an endpoint carries `protocolVersion`, which is the version of AG-UI, not of IntentFlow. It is `"1.0"`.

A page and your API can be of different versions, because a tab or an app stays open over your deploys. That is a matter of
your API, as for any client; see [Deployment](../guides/deployment.md#the-page).
