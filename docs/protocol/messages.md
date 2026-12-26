# Messages

What a client can send, what a server sends back, and in what order. Every example on this page was sent
to, or received from, the [coffee shop](../../examples/coffee-shop/README.md) over HTTP. The examples use
short ids such as `thread-1` and `event-1` so that they can be followed; real ones are random.

## Requests

Every request is an AG-UI `RunAgentInput`. IntentFlow reads four of its fields:

| Field            | Type     | Meaning                                                                                          |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `threadId`       | string   | The conversation. Required, and not empty                                                        |
| `runId`          | string   | This request. Required, not empty, and new each time: the ids of messages in the answer are made from it |
| `messages`       | array    | The conversation so far, for a prompt. Required, and may be empty for a client message            |
| `forwardedProps` | object   | What the user did, under the key `intentflow`, or two keys that go [with a prompt](#what-the-user-had-on-the-screen). Keys of others are left alone. Leave the field out when there is nothing to send; `null` is refused |

The fields `tools`, `context`, `state`, `resume`, `parentRunId` and `protocolVersion` are accepted when they
are valid AG-UI, and ignored. Other AG-UI servers require `tools` and `context`, so a client that also talks
to those sends them as empty arrays.

### Prompts

A request without `forwardedProps.intentflow` is a prompt: the last message with the role `user` is what the
user wrote.

```json
{
  "threadId": "thread-1",
  "runId": "run-1",
  "messages": [{ "id": "message-1", "role": "user", "content": "Order a large latte" }]
}
```

- `content` is a string, or a list of AG-UI content parts, of which only the ones with `"type": "text"` are
  read. Pictures and files are dropped without a word, so do not offer to attach them.
- The matcher or the agent also gets the `user` and `assistant` messages before the last user message, all that you
  send. Send them: "make it two" means nothing to a language model without them. The server keeps no transcript. The
  matcher and the agent on the AI SDK pass on the last 20, up to 4000 characters of each and 40,000 of all together.
  `@intentflow/react` sends the last 100.
- Messages with other roles, and those after the last user message, are ignored.
- A prompt of more than 4000 characters is refused. The server's `maximumPromptLength` sets the limit.
- A prompt has no `eventId`. See [Broken Connections](transport.md#broken-connections) before you repeat one.

#### What the User Had on the Screen

"Yes, place it" is about the order that the user was looking at. Two more keys of `forwardedProps` tell the server what
that was:

```json
{
  "threadId": "thread-1",
  "runId": "run-7",
  "messages": [{ "id": "message-3", "role": "user", "content": "Yes, place it" }],
  "forwardedProps": {
    "intentflowShownRevisions": { "66fdd0dd-c3ef-4234-a5d9-3306fff40bc4": 1 },
    "intentflowPendingEventIds": ["event-1"]
  }
}
```

| Key                         | Type     | Meaning                                                                                      |
| --------------------------- | -------- | -------------------------------------------------------------------------------------------- |
| `intentflowShownRevisions`  | object   | The `revision` of each Flow on the screen when the user wrote, by `instanceId`                 |
| `intentflowPendingEventIds` | string[] | The `eventId` of every act of the user, in any Flow, that had no answer yet when they wrote. Leave it out when there is none |

An [agent](../guides/agents.md#who-may-press-what) reads them, and a matcher does not. By default an agent may place an
order for the user only when the Flow is still as they saw it. In the example above they had made the latte small just
before, with `event-1`. The Flow is at revision 2 because of that and of nothing else, so the order is placed. Without
the second key the agent is refused, because something had changed. It is refused as well when `event-1` failed.

**A client that sends no `intentflowShownRevisions` has shown nothing.** Its prompts are answered as usual, but the
agent can send no event that runs a handler which may change something, unless the server is set to `'always'`. The user
presses the button.

Either key with a value of another form is a 400, `INVALID_MESSAGE`.

### Client Messages

A request with `forwardedProps.intentflow` carries one of four messages. None of them reaches a language
model, and `messages` is not read.

#### `event`

The user did something in a Flow.

```json
{
  "threadId": "thread-1",
  "runId": "run-2",
  "messages": [],
  "forwardedProps": {
    "intentflow": {
      "type": "event",
      "eventId": "event-1",
      "instanceId": "66fdd0dd-c3ef-4234-a5d9-3306fff40bc4",
      "event": { "type": "CHANGE_SIZE", "size": "small" },
      "expectedRevision": 1
    }
  }
}
```

| Field              | Type      | Required | Meaning                                                                               |
| ------------------ | --------- | -------- | ------------------------------------------------------------------------------------- |
| `type`             | `"event"` | yes      |                                                                                       |
| `eventId`          | string    | yes      | A new one for each act of the user. The same one again when a request is repeated     |
| `instanceId`       | string    | yes      | The instance, from its snapshot                                                       |
| `event`            | object    | yes      | `type` is the name of the event. The payload stands beside it, not in an object of its own |
| `expectedRevision` | integer   | no, but send it | The `revision` of the snapshot that the user was looking at                    |
| `pendingEventIds`  | string[]  | no       | The `eventId` of every earlier act of the user, in any Flow, that has no answer yet    |

The Flow's definition says which events a client may send, and with which payload. Fields that the payload
schema does not name are dropped.

**`expectedRevision`** keeps a click from acting on something the user did not see. A handler, an agent or another tab
can change the Flow while the click is on its way. The server compares the number with the instance when the turn of
the event comes. If they differ, nothing is applied, and the answer has the instance as it is now and an error:

```json
{
  "code": "STATE_CONFLICT",
  "category": "state",
  "message": "This changed in the meantime. Please check it and try again.",
  "recoverable": true,
  "instanceId": "66fdd0dd-c3ef-4234-a5d9-3306fff40bc4",
  "eventId": "event-2"
}
```

Show both, and let the user press again. That is a new act, with a new `eventId` and the new revision. **Without
`expectedRevision` there is no such check: the event is applied to whatever the Flow has become.**

**`pendingEventIds`** is for a client that lets the user go on before the last answer is there. The changes that the
named events made are then no conflict: "small" and "Confirm" can both be sent with revision 1, when the second names
the first. This holds across Flows. A choice in a child Flow changes its parent, so an event for the parent names the
event that ended the child. When a named event has failed, an `event` that names it is refused with
`STATE_CONFLICT`, because it was chosen on the strength of the first.

#### `dismiss`

The user closed a Flow.

```json
{
  "threadId": "thread-1",
  "runId": "run-17",
  "messages": [],
  "forwardedProps": {
    "intentflow": {
      "type": "dismiss",
      "eventId": "event-14",
      "instanceId": "9af3708d-11c0-418f-88cb-b7dccb57412a",
      "reason": "user_cancelled"
    }
  }
}
```

| Field        | Type        | Required | Meaning                                                                             |
| ------------ | ----------- | -------- | ----------------------------------------------------------------------------------- |
| `type`       | `"dismiss"` | yes      |                                                                                     |
| `eventId`    | string      | yes      | As for `event`                                                                      |
| `instanceId` | string      | yes      | The instance, from its snapshot                                                     |
| `reason`     | string      | no       | `user_cancelled` (the default), `navigation` or `timeout`                           |
| `expectedRevision`, `pendingEventIds` | integer, string[] | no | As for `event`. A named event that failed does not stop a `dismiss` |

The server closes the child Flows of the instance too. It refuses with `INVALID_EVENT` when the snapshot says
`"dismissable": false` and the Flow is not finished.

#### `invoke`

The user chose a Flow without words: a menu entry, a follow-up, an option of a question.

```json
{
  "threadId": "thread-1",
  "runId": "run-8",
  "messages": [],
  "forwardedProps": {
    "intentflow": {
      "type": "invoke",
      "eventId": "event-6",
      "intentId": "order.track",
      "entities": { "orderId": "1001" }
    }
  }
}
```

| Field         | Type       | Required | Meaning                                                                            |
| ------------- | ---------- | -------- | ---------------------------------------------------------------------------------- |
| `type`        | `"invoke"` | yes      |                                                                                    |
| `eventId`     | string     | yes      | As for `event`. A repeated one gets the instance that the first one opened         |
| `intentId`    | string     | yes      | The intent whose Flow to open                                                      |
| `entities`    | object     | no       | What the user asked for, by the Flow's `entities` schema. These are not the props: the server makes those |
| `displayMode` | string     | no       | `inline`, `modal`, `sheet` or `fullscreen`, in place of the Flow's own              |

#### `sync`

The client wants every live Flow of the thread, after a reload or a lost connection. It has no other fields.

```json
{
  "threadId": "thread-1",
  "runId": "run-20",
  "messages": [],
  "forwardedProps": { "intentflow": { "type": "sync" } }
}
```

[Reloads and Sync](transport.md#reloads-and-sync) says what comes back.

## Events From the Server

These are all the AG-UI events an IntentFlow server sends. A client can ignore a type it does not know, and
the ones marked "optional" here.

| Event                                                              | Meaning                                                                   |            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- | ---------- |
| `RUN_STARTED`                                                      | Always first. Repeats `threadId` and `runId`, with AG-UI's `protocolVersion` | optional   |
| `ACTIVITY_SNAPSHOT` with `activityType: "intentflow.flow"`          | An instance as it is now. `messageId` is the `instanceId`, `replace` is always `true` | **needed** |
| `CUSTOM` with `name: "intentflow.error"`                           | Something was refused or failed. `value` is an [error](errors.md)         | **needed** |
| `CUSTOM` with `name: "intentflow.clarify"`                         | A [question](#questions) with answers to choose from                      | **needed** |
| `TEXT_MESSAGE_START`, `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END`   | Something the assistant says. Append each `delta` to the message of its `messageId` | **needed** |
| `STEP_STARTED`, `STEP_FINISHED`                                    | Work the user waits for. `stepName` is `match`, `think`, `hydrate` or `handle` | optional   |
| `TOOL_CALL_START`, `TOOL_CALL_ARGS`, `TOOL_CALL_END`, `TOOL_CALL_RESULT` | The intent that a prompt was matched to, or a tool that an agent used | optional   |
| `RUN_FINISHED`                                                     | Always last, unless the run failed                                        | **needed** |
| `RUN_ERROR`                                                        | Last in its place when the [run failed as a whole](errors.md#where-errors-arrive) | **needed** |

An IntentFlow server never sends `STATE_SNAPSHOT`, `STATE_DELTA`, `MESSAGES_SNAPSHOT` or `ACTIVITY_DELTA`. The
shared state of AG-UI belongs to your application, and a Flow always comes whole.

A text that the server or a matcher writes comes in one `TEXT_MESSAGE_CONTENT`. The text of an
[agent](../guides/agents.md) comes in many, as the model writes it. So append each `delta` to what you have, spaces
included.

### Order

What stands between `RUN_STARTED` and `RUN_FINISHED` depends on the request, and for a prompt on whether the server
has a matcher or an agent. The rows with the step `match` are for a matcher. "Snapshot" is an
`ACTIVITY_SNAPSHOT`, and each step is a pair of `STEP_STARTED` and `STEP_FINISHED`.

| Request                                  | Events, in order                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Prompt to an agent                       | step `think`, with text inside it; tool call (start, args, end); what the call does, as in the rows below; tool call result; and again from `think`, until the agent is done |
| Prompt that opens a Flow                 | step `match`; tool call (start, args, end); step `hydrate`; snapshot; tool call result           |
| Prompt that is answered in words         | step `match`; text                                                                               |
| Prompt that leads to a question          | step `match`; `intentflow.clarify`; text with the same question                                  |
| Prompt that acts in an open Flow         | step `match`; then as for `event`                                                                |
| Prompt that closes the open Flow         | step `match`; dismissed snapshot; text, or a tool call and the Flow that takes its place          |
| `event` without a server handler         | snapshot                                                                                         |
| `event` with a server handler            | snapshot after the event; step `handle`; snapshot after the handler                              |
| `event` whose handler failed             | snapshot after the event; step `handle`; snapshot of the state before it; `intentflow.error`     |
| `event` that is not possible now         | snapshot as it is; `intentflow.error`                                                            |
| `event` or `dismiss` for a Flow that has changed since `expectedRevision` | snapshot as it is; `intentflow.error` with `STATE_CONFLICT`       |
| `event` that is refused for another reason | `intentflow.error`                                                                             |
| `event` that opens a child Flow          | snapshot of the parent; step `hydrate`; snapshot of the child                                    |
| `event` that ends a child Flow           | child `done`; child `dismissed`; snapshot of the parent; then the parent's step `handle` and another snapshot, if it has a handler |
| `dismiss`                                | dismissed snapshots, children first; then the parent's snapshots, if it was a child              |
| `invoke`                                 | step `hydrate`; dismissed snapshot of the instance whose place it takes, if any; snapshot        |
| `event`, `dismiss` or `invoke` repeated  | snapshot as it is; `intentflow.error` again, if the event had failed                             |
| `sync`                                   | a snapshot of each live instance, oldest first; then those that a handler at work has changed    |

The step `hydrate` comes only for a Flow with a hydrator. A snapshot of another instance can come at any
place, for example when a child Flow that was lost with a stopped server is cleared up. So act on each
snapshot by its `instanceId`, and do not count on the position in this table. What always holds: the
snapshots of one instance come in the order of their revisions, and every step, message and tool call that
was started is ended before `RUN_FINISHED`.

### A Prompt

The whole answer to "Order a large latte":

```text
data: {"type":"RUN_STARTED","threadId":"thread-1","runId":"run-1","protocolVersion":"1.0"}

data: {"type":"STEP_STARTED","stepName":"match"}

data: {"type":"STEP_FINISHED","stepName":"match"}

data: {"type":"TOOL_CALL_START","toolCallId":"run-1-call-1","toolCallName":"order_place"}

data: {"type":"TOOL_CALL_ARGS","toolCallId":"run-1-call-1","delta":"{\"lines\":[{\"size\":\"large\",\"item\":\"latte\"}]}"}

data: {"type":"TOOL_CALL_END","toolCallId":"run-1-call-1"}

data: {"type":"STEP_STARTED","stepName":"hydrate"}

data: {"type":"STEP_FINISHED","stepName":"hydrate"}

data: {"type":"ACTIVITY_SNAPSHOT","messageId":"66fdd0dd-c3ef-4234-a5d9-3306fff40bc4","activityType":"intentflow.flow","content":{"v":1,"instanceId":"66fdd0dd-c3ef-4234-a5d9-3306fff40bc4","intentId":"order.place","title":"Place Order","revision":1,"status":"active","state":"reviewing","context":{"lines":[{"itemId":"latte","name":"Latte","size":"large","quantity":1,"sizes":[{"size":"small","price":425},{"size":"medium","price":475},{"size":"large","price":525}]}],"notice":null,"paymentMethodIds":["visa-4242","gift-card","mastercard-0002"],"paymentMethodId":"visa-4242","failure":null,"failedPaymentMethodId":null,"receipt":null},"tags":[],"events":["CHANGE_SIZE","CHANGE_QUANTITY","REMOVE_ITEM","ADD_TO_ORDER","SELECT_PAYMENT","ADD_ITEM","CONFIRM"],"props":{"lines":[{"itemId":"latte","name":"Latte","size":"large","quantity":1,"sizes":[{"size":"small","price":425},{"size":"medium","price":475},{"size":"large","price":525}]}],"notice":null,"paymentMethods":[{"id":"visa-4242","label":"Visa ending 4242"},{"id":"gift-card","label":"Gift Card"},{"id":"mastercard-0002","label":"Mastercard ending 0002","note":"This demo card is always declined, so you can see a payment fail."}],"pickupPlace":"Friendly Face, 12 Market Street"},"displayMode":"inline","dismissable":true,"updatedAt":"2026-12-25T06:04:11.019Z"},"replace":true}

data: {"type":"TOOL_CALL_RESULT","messageId":"run-1-result-2","toolCallId":"run-1-call-1","content":"{\"instanceId\":\"66fdd0dd-c3ef-4234-a5d9-3306fff40bc4\",\"state\":\"reviewing\",\"confidence\":0.993}","role":"tool"}

data: {"type":"RUN_FINISHED","threadId":"thread-1","runId":"run-1","outcome":{"type":"success"}}
```

The tool call says what the matcher chose. The name is the `intentId` with `_` for each `.`, the arguments are
the entities, and the result has the `instanceId` and the state, with the `confidence` of the match from 0 to 1
if there was one. If the Flow could not open, the result has an `error` instead: an error code, or
`not opened`. The call is there so that an agent that keeps the history has a complete record. It is not a tool
for the client to run.

### An Answer From an Agent

The whole answer to "What is my usual?", where the agent has a tool that finds the last order. It says something, uses
the tool, and says the rest:

```text
data: {"type":"RUN_STARTED","threadId":"thread-9","runId":"run-50","protocolVersion":"1.0"}

data: {"type":"STEP_STARTED","stepName":"think"}

data: {"type":"TEXT_MESSAGE_START","messageId":"03403ec0-1720-4331-9c1b-9a15444b92bb","role":"assistant"}

data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"03403ec0-1720-4331-9c1b-9a15444b92bb","delta":"Let me see"}

data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"03403ec0-1720-4331-9c1b-9a15444b92bb","delta":" what you usually have."}

data: {"type":"STEP_FINISHED","stepName":"think"}

data: {"type":"TEXT_MESSAGE_END","messageId":"03403ec0-1720-4331-9c1b-9a15444b92bb"}

data: {"type":"TOOL_CALL_START","toolCallId":"0a203c0d-9bd4-425f-8a32-a3be6573d158","toolCallName":"find_usual_order"}

data: {"type":"TOOL_CALL_ARGS","toolCallId":"0a203c0d-9bd4-425f-8a32-a3be6573d158","delta":"{}"}

data: {"type":"TOOL_CALL_END","toolCallId":"0a203c0d-9bd4-425f-8a32-a3be6573d158"}

data: {"type":"TOOL_CALL_RESULT","messageId":"run-50-result-1","toolCallId":"0a203c0d-9bd4-425f-8a32-a3be6573d158","content":"{\"lines\":[{\"item\":\"cappuccino\",\"quantity\":1,\"size\":\"medium\"},{\"item\":\"croissant\",\"quantity\":1}]}","role":"tool"}

data: {"type":"STEP_STARTED","stepName":"think"}

data: {"type":"TEXT_MESSAGE_START","messageId":"e4c1cea3-6dca-43d7-88c8-0607b6d09e37","role":"assistant"}

data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"e4c1cea3-6dca-43d7-88c8-0607b6d09e37","delta":"You usually have a medium cappuccino"}

data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"e4c1cea3-6dca-43d7-88c8-0607b6d09e37","delta":" and a butter croissant."}

data: {"type":"STEP_FINISHED","stepName":"think"}

data: {"type":"TEXT_MESSAGE_END","messageId":"e4c1cea3-6dca-43d7-88c8-0607b6d09e37"}

data: {"type":"RUN_FINISHED","threadId":"thread-9","runId":"run-50","outcome":{"type":"success"}}
```

This came from the coffee shop with a scripted model in the place of a real one.

- `think` runs while the model works, and stops while a tool runs. A client can show it as "Thinking". After
  `ask_clarification` it does not start again: the turn is over.
- Text after a tool call is a new message, with a `messageId` of its own.
- A tool call that opens a Flow or sends an event has the steps and snapshots of that between `TOOL_CALL_END` and
  `TOOL_CALL_RESULT`.
- The name is a Flow's (`order_place`), `send_event`, `dismiss_flow`, `ask_clarification`, or a tool of the application.
  The arguments come in one `TOOL_CALL_ARGS`.
- The `content` of a result is JSON. For a tool that acts on Flows it is what the model reads: the `flow` as it is now, or
  an `error` with a `code` and a `message` when the server refused. A refusal is no `intentflow.error`, because the
  agent goes on and tells the user in words.
- A Flow tool that the agent calls after its limit for one message (`maximumToolCalls`) is not in the stream at all.
- A call that was still open when the turn ended gets a result with the error `SERVICE_UNAVAILABLE`.
- `ask_clarification` sends the same `intentflow.clarify` and text as a question from a matcher.

The client runs none of these tools and sends no results back. Everything a tool returns is in this stream, so an
application's own tool must return only what this user may see.

### An Event With a Handler

`CONFIRM` in the Flow that cancels an order. The first snapshot comes at once, so the screen can show that
something is under way. The second comes when the shop has cancelled the order.

```text
data: {"type":"RUN_STARTED","threadId":"thread-1","runId":"run-19","protocolVersion":"1.0"}

data: {"type":"ACTIVITY_SNAPSHOT","messageId":"cb2d4166-dc3f-4357-b7ca-d835d7a9c5cb","activityType":"intentflow.flow","content":{"v":1,"instanceId":"cb2d4166-dc3f-4357-b7ca-d835d7a9c5cb","intentId":"order.cancel","title":"Cancel Order","revision":2,"status":"active","state":"cancelling","context":{"refusal":null},"tags":["busy"],"events":[],"props":{"order":{"id":"1001","status":"received","customerFirstName":"Alex","lines":[{"itemId":"latte","name":"Latte","size":"small","quantity":1,"amount":425}],"total":425,"paidWith":"Visa ending 4242","readyAt":"2026-12-25T06:05:41.064Z","pickupPlace":"Friendly Face, 12 Market Street"}},"displayMode":"sheet","dismissable":true,"ackEventIds":["event-15","event-16"],"updatedAt":"2026-12-25T06:04:11.093Z"},"replace":true}

data: {"type":"STEP_STARTED","stepName":"handle"}

data: {"type":"STEP_FINISHED","stepName":"handle"}

data: {"type":"ACTIVITY_SNAPSHOT","messageId":"cb2d4166-dc3f-4357-b7ca-d835d7a9c5cb","activityType":"intentflow.flow","content":{"v":1,"instanceId":"cb2d4166-dc3f-4357-b7ca-d835d7a9c5cb","intentId":"order.cancel","title":"Cancel Order","revision":3,"status":"done","state":"cancelled","context":{"refusal":null},"tags":[],"events":[],"props":{"order":{"id":"1001","status":"received","customerFirstName":"Alex","lines":[{"itemId":"latte","name":"Latte","size":"small","quantity":1,"amount":425}],"total":425,"paidWith":"Visa ending 4242","readyAt":"2026-12-25T06:05:41.064Z","pickupPlace":"Friendly Face, 12 Market Street"}},"displayMode":"sheet","dismissable":true,"ackEventIds":["event-15","event-16"],"updatedAt":"2026-12-25T06:04:11.094Z"},"replace":true}

data: {"type":"RUN_FINISHED","threadId":"thread-1","runId":"run-19","outcome":{"type":"success"}}
```

### A Child Flow

A Flow can open another one and wait for it. Here the customer presses **Cancel Order** in the tracker
(`order.track`), which opens `order.cancel` as its child, and then **Keep Order** in that. These are the
snapshots of the two runs, with the fields that matter here:

```json
[
  {
    "instanceId": "7fb736cf-687e-47c9-b14c-54076f828c37",
    "intentId": "order.track",
    "revision": 2,
    "status": "active",
    "state": "cancelling",
    "events": [],
    "ackEventIds": ["event-6", "event-7"]
  },
  {
    "instanceId": "e5132c76-418d-4e21-a31b-5a135f335904",
    "intentId": "order.cancel",
    "revision": 1,
    "status": "active",
    "state": "confirming",
    "events": ["CONFIRM", "KEEP"],
    "parentInstanceId": "7fb736cf-687e-47c9-b14c-54076f828c37"
  }
]
```

```json
[
  {
    "instanceId": "e5132c76-418d-4e21-a31b-5a135f335904",
    "intentId": "order.cancel",
    "revision": 2,
    "status": "done",
    "state": "kept",
    "events": [],
    "parentInstanceId": "7fb736cf-687e-47c9-b14c-54076f828c37",
    "ackEventIds": ["event-9"]
  },
  {
    "instanceId": "e5132c76-418d-4e21-a31b-5a135f335904",
    "intentId": "order.cancel",
    "revision": 3,
    "status": "dismissed",
    "state": "kept",
    "events": [],
    "parentInstanceId": "7fb736cf-687e-47c9-b14c-54076f828c37",
    "dismissReason": "completed",
    "ackEventIds": ["event-9"]
  },
  {
    "instanceId": "7fb736cf-687e-47c9-b14c-54076f828c37",
    "intentId": "order.track",
    "revision": 3,
    "status": "active",
    "state": "following",
    "events": ["REFRESH", "CANCEL_ORDER"],
    "ackEventIds": ["event-6", "event-7"]
  },
  {
    "instanceId": "7fb736cf-687e-47c9-b14c-54076f828c37",
    "intentId": "order.track",
    "revision": 4,
    "status": "active",
    "state": "following",
    "events": ["REFRESH", "CANCEL_ORDER"],
    "ackEventIds": ["event-6", "event-7"]
  }
]
```

While a child is open, its parent accepts no events in this Flow. The child's `parentInstanceId` says whose it
is. The end of a child comes as two snapshots, `done` and then `dismissed`, so a client that removes dismissed
instances needs no rule for children.

## FlowSnapshot

Everything a client needs to draw one instance. This one is an order after payment:

```json
{
  "v": 1,
  "instanceId": "66fdd0dd-c3ef-4234-a5d9-3306fff40bc4",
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
        "sizes": [
          { "size": "small", "price": 425 },
          { "size": "medium", "price": 475 },
          { "size": "large", "price": 525 }
        ]
      }
    ],
    "notice": null,
    "paymentMethodIds": ["visa-4242", "gift-card", "mastercard-0002"],
    "paymentMethodId": "visa-4242",
    "failure": null,
    "failedPaymentMethodId": null,
    "receipt": {
      "orderId": "1001",
      "customerFirstName": "Alex",
      "total": 425,
      "readyAt": "2026-12-25T06:05:41.064Z"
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
      { "id": "gift-card", "label": "Gift Card" },
      {
        "id": "mastercard-0002",
        "label": "Mastercard ending 0002",
        "note": "This demo card is always declined, so you can see a payment fail."
      }
    ],
    "pickupPlace": "Friendly Face, 12 Market Street"
  },
  "output": { "orderId": "1001" },
  "displayMode": "inline",
  "dismissable": true,
  "followUp": {
    "intentId": "order.track",
    "label": "Track Order",
    "entities": { "orderId": "1001" }
  },
  "ackEventIds": ["event-1", "event-5"],
  "updatedAt": "2026-12-25T06:04:11.065Z"
}
```

| Field              | Type            | Present                       | Meaning                                                                   |
| ------------------ | --------------- | ----------------------------- | ------------------------------------------------------------------------- |
| `v`                | `1`             | always                        | Version of this format                                                    |
| `instanceId`       | string          | always                        | Name of the instance, unique on the server                                |
| `intentId`         | string          | always                        | The intent that the Flow answers, and so the component to draw            |
| `title`            | string          | always                        | The Flow's title, for a heading, a dialog's name or a notice               |
| `flowVersion`      | string          | when the Flow has a `version` | Version of the definition. Informational                                  |
| `revision`         | integer         | always                        | 1 when the instance opens, and 1 more with each change                    |
| `status`           | string          | always                        | `active`, `done` or `dismissed`. See below                                |
| `state`            | string, object  | always                        | Where the state machine stands. See below                                 |
| `context`          | object          | always                        | The state machine's data, such as the lines of the order. Can be empty    |
| `tags`             | string[]        | always                        | Labels of the current state, such as `busy`. Can be empty                 |
| `events`           | string[]        | always                        | Events the user can send now. Empty unless the status is `active`         |
| `props`            | object          | always                        | What the server loaded for the Flow, valid by its `schema`                |
| `output`           | any             | when finished, if it has one  | Result of the Flow                                                        |
| `displayMode`      | string          | always                        | `inline`, `modal`, `sheet` or `fullscreen`                                 |
| `dismissable`      | boolean         | always                        | Whether the user may close it before it is finished                       |
| `parentInstanceId` | string          | for a child Flow              | The instance that waits for this one                                      |
| `followUp`         | object          | when finished, if it has one  | A Flow to offer next: `intentId`, and maybe `label` and `entities`         |
| `dismissReason`    | string          | when `dismissed`              | Why it ended. See below                                                   |
| `ackEventIds`      | string[]        | when there are any            | The last `eventId`s that were applied to this instance, at most 50         |
| `updatedAt`        | string          | always                        | Time of the change, ISO 8601                                              |

Optional fields are left out when they do not apply. They are never `null`.

**`status`.** An `active` instance goes on. A `done` one has reached its end and stays on screen, for example as
a receipt, until the user closes it or it expires. A `dismissed` one is gone; the snapshot is there to say so.

**`state`.** A string such as `"reviewing"` for a simple machine. For a machine with states inside states it is
an object: `{ "payment": "choosing" }` is the state `choosing` in the state `payment`, and an object with several
keys has several regions at once, each in its own state. A machine that has no states gives `{}`.

**`events`.** An event without a payload is listed only when it is possible now. An event with a payload is
listed when it could be, because the answer can depend on the payload; the server decides when it arrives.
The list has names only. What the payload looks like is in the Flow's definition.

**`displayMode`.** A thread has at most one `modal`, one `sheet` and one `fullscreen` Flow outside of a chain of
parents and children. Opening another closes the one before with the reason `replaced`. Any number of `inline`
Flows stand beside each other, except that a Flow can be made to replace its own earlier instance, as the
tracker of one order does.

**`dismissReason`** is one of:

| Reason      | Meaning                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------- |
| `completed` | A finished Flow was closed, or a child gave its result to its parent                                 |
| `cancelled` | The user closed it (`user_cancelled` or `navigation`), or its parent went on without it               |
| `replaced`  | Another Flow took its place                                                                          |
| `expired`   | The client closed it with the reason `timeout`                                                       |
| `error`     | The server gave it up, for example a child that it could no longer reach                             |

The children of an instance that is closed get its reason. An instance that expires on the server, by default
30 minutes after its last change, sends nothing: the next `event` finds nothing, and the next `sync` leaves it
out.

**`ackEventIds`** tells a client that predicts which of its events are in the snapshot. When a handler fails, its
event is taken out again, so an `eventId` can be in one snapshot and missing in the next. The ids of events that
a prompt led to are made by the server, and mean nothing to a client. An event that ended a child Flow is in the
snapshots of the child and not in those of its parent, although it changed both.

### Client Rules

1. Keep instances by `instanceId`. A new snapshot replaces the old one as a whole; nothing is merged.
2. Ignore a snapshot whose `revision` is not higher than the one you have. The answer to a repeated event or to a
   `sync` can bring the same revision again.
3. Remove an instance whose `status` is `dismissed`. Remember its last revision if you allow several runs at a
   time, such as a click during an answer, or a late snapshot can bring it back.
4. An event was applied when the run has finished, the last snapshot of the instance has its `eventId` in
   `ackEventIds`, and no error with that `eventId` came.
5. Send the `revision` you show as `expectedRevision` with each `event` and `dismiss`, and the revisions of all Flows
   you show with each prompt.
6. Offer only what is in `events`, and a way to close the Flow only if `dismissable` is `true` or the status is
   `done`.
7. Offer the `followUp` of a finished Flow as a button that sends an `invoke` with its `intentId` and `entities`.
   Never open it unasked.
8. For an `intentId` you have no component for, show the `title` with a notice.
9. After a `sync` that finished without an error, remove the instances it did not mention.
10. Ignore fields you do not know.

## Questions

When a prompt can mean several things, or something is missing, the server asks. `intentflow.clarify` carries
the question with answers to choose from, and a text message repeats it for a client that shows only text. A
client that offers the options shows the question once.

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
      "description": "Cancel an order that is not ready yet, after asking for confirmation",
      "intentId": "order.cancel"
    }
  ]
}
```

| Field                   | Type   | Present   | Meaning                                                                      |
| ----------------------- | ------ | --------- | ---------------------------------------------------------------------------- |
| `message`               | string | always    | The question                                                                 |
| `field`                 | string | sometimes | The entity, or the field of an event, that it is about                       |
| `options`               | array  | sometimes | Answers to offer. Without them, the user answers in words                    |
| `options[].label`       | string | always    | Text of the button                                                           |
| `options[].description` | string | sometimes | A sentence about it                                                          |
| `options[].intentId`    | string | sometimes | The intent whose Flow this answer opens. Send an `invoke` with it            |
| `options[].entities`    | object | sometimes | Entities for that `invoke`                                                   |
| `options[].text`        | string | sometimes | What to send as the user's next prompt, when there is no `intentId`          |

An option with neither `intentId` nor `text` is answered with its `label` as a prompt. "What happens if I
confirm?" gets a question whose option has a `text`:

```json
{
  "message": "I have not changed anything in Place Order. Do you want to do this now?",
  "options": [{ "label": "Confirm", "text": "confirm" }]
}
```

An agent's question can offer a Flow that may change something as soon as it opens. The server writes that option itself:
the `label` is the title with the input, such as `Refund, with order number "A1"`, and the `description` is "This can
change something as soon as it opens." Show both as they are, because the press is the user's yes to exactly that.

The server does not remember the question. The next prompt is answered afresh, with the question in `messages` if
the client sent it back as an `assistant` message. Take the options away when the user does something else.

## Schemas for Other Languages

`@intentflow/core` exports a Zod schema for each message. They become JSON Schemas for a code generator or for a
validator in another language, and so do the schemas of your Flows:

<!-- sample setup
import { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->

```ts
import {
  clarifyPayloadSchema,
  clientMessageSchema,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  pendingEventIdsSchema,
  shownRevisionsSchema,
} from '@intentflow/core'
import * as z from 'zod'

const schemas = {
  FlowSnapshot: z.toJSONSchema(flowSnapshotSchema),
  FlowError: z.toJSONSchema(flowErrorPayloadSchema),
  Clarify: z.toJSONSchema(clarifyPayloadSchema),
  ClientMessage: z.toJSONSchema(clientMessageSchema),
  // The two keys that go with a prompt
  ShownRevisions: z.toJSONSchema(shownRevisionsSchema),
  PendingEventIds: z.toJSONSchema(pendingEventIdsSchema),
  // Of one Flow: its props, what may be asked for, and the payload of one event
  PlaceOrderProps: z.toJSONSchema(placeOrderFlow.schema),
  PlaceOrderEntities: z.toJSONSchema(placeOrderFlow.entities),
  PlaceOrderChangeSize: z.toJSONSchema(placeOrderFlow.events.CHANGE_SIZE),
}
console.log(JSON.stringify(schemas, null, 2))
```

The first four let unknown fields through, so a validator made from them does not break when a later
version adds one. The AG-UI events around them are specified at [docs.ag-ui.com](https://docs.ag-ui.com);
`@ag-ui/core/schemas` has their schemas.
