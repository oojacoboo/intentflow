# Errors

An error is a message with a code, a text for the user, and what the user can do about it. This one came back
for an order with a size that does not exist:

```json
{
  "code": "INVALID_PAYLOAD",
  "category": "validation",
  "message": "Some of the details are missing or not valid.",
  "recoverable": true,
  "details": {
    "issues": [
      {
        "path": "size",
        "code": "invalid_value",
        "message": "Invalid option: expected one of \"small\"|\"medium\"|\"large\"|\"regular\""
      }
    ]
  },
  "instanceId": "66fdd0dd-c3ef-4234-a5d9-3306fff40bc4",
  "eventId": "event-2"
}
```

A client shows the `message` beside the Flow named by `instanceId` and goes on. Most errors change nothing: the
Flow is as it was, and the user can try something else.

## Where Errors Arrive

| Where                                      | When                                                                 | What it means                         |
| ------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------- |
| `CUSTOM` event named `intentflow.error`    | Something was refused or failed. The run finishes as usual            | About one act, or one instance        |
| HTTP status of 400 or more, with a JSON body | The request was not taken. See [Transport](transport.md#refusals-before-the-stream) | Nothing has happened |
| `RUN_ERROR`                                | The run as a whole broke. Nothing follows it                          | The outcome is unknown. Send a `sync` |

The first two carry the payload below. `RUN_ERROR` has only a `message` and a `code`:

```json
{
  "type": "RUN_ERROR",
  "message": "Something went wrong. Please try again.",
  "code": "INTERNAL_ERROR"
}
```

Handlers, hydrators, matchers and agents that fail do not lead to a `RUN_ERROR`. They are an `intentflow.error`, or an answer
in words. A `RUN_ERROR` is rare, and comes from something like a value that JSON cannot hold. A prompt can meet
a failure of the matcher or the agent, such as a language model that cannot be reached: the user gets a text that asks
them to try again, and no error. What the server refuses an agent is the [result of its tool
call](messages.md#an-answer-from-an-agent), and no error either.

## Payload

| Field         | Type    | Present   | Meaning                                                                                      |
| ------------- | ------- | --------- | -------------------------------------------------------------------------------------------- |
| `code`        | string  | always    | One of the [codes](#codes)                                                                   |
| `category`    | string  | always    | `validation`, `state`, `permission`, `external` or `internal`                                |
| `message`     | string  | always    | Safe to show to the user. Never the text of an unexpected exception                          |
| `recoverable` | boolean | always    | Whether the user can do something about it, such as trying again or changing what they entered |
| `instanceId`  | string  | sometimes | The instance it is about. Without one, it belongs to the run                                 |
| `eventId`     | string  | sometimes | The client's message it answers                                                              |
| `details`     | object  | sometimes | `issues`, for a validation error. [More in debug mode](#debug-mode)                          |
| `retryAfter`  | number  | sometimes | Seconds to wait before another try                                                           |
| `recovery`    | array   | sometimes | [Actions to offer](#recovery)                                                                |

An issue in `details.issues` has the `path` of the field, such as `lines[0].item`, a `code` from Zod and a
`message` in technical words. It is meant for marking a field, not for the user to read.

The messages that IntentFlow writes itself are in English. The ones your handlers and hydrators throw are passed on
as they are.

## Codes

"HTTP" is the status when the error comes before the stream. Inside a stream the status is always 200, whatever the
code. The column "Recoverable" is the usual value; the server's code can say otherwise for a single error, so read the
field and not the code.

### Validation

| Code                 | HTTP | Recoverable | When                                                                             | What a client does                                             |
| -------------------- | ---- | ----------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `INVALID_MESSAGE`    | 400  | no          | The request is not a valid message. In a stream: a prompt that is too long, which is recoverable | A mistake in the client, unless recoverable: then show it |
| `INVALID_ENTITIES`   | 400  | yes         | The `entities` of an `invoke` do not fit the Flow                                | Ask for the fields in `issues`, then `invoke` again            |
| `INVALID_PROPS`      | 500  | no          | The server's own hydrator or handler produced props that do not fit the Flow     | Show it. Only the server's developer can fix it                 |
| `INVALID_EVENT`      | 400  | no          | The Flow has no such event for clients, or may not be closed yet                 | A mistake in the client, or a version that is too old or too new |
| `INVALID_PAYLOAD`    | 400  | yes         | The payload does not fit the event                                               | Mark the fields in `issues`                                    |
| `INVALID_TRANSITION` | 409  | yes         | The event is not possible in the current state, or its instance is closed        | Show the snapshot that came with it                            |

### State

| Code                 | HTTP | Recoverable | When                                                                             | What a client does                                             |
| -------------------- | ---- | ----------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `FLOW_NOT_FOUND`     | 404  | no          | The server has no Flow with this `intentId`                                      | Show it. After a deployment: dismiss the instance              |
| `INSTANCE_NOT_FOUND` | 404  | no          | No such instance in this thread for this user. It never existed, is gone, or is somebody else's | Remove the instance, and say why if the user was acting in it |
| `INSTANCE_EXPIRED`   | 410  | no          | It expired and the store still has it. The memory store answers `INSTANCE_NOT_FOUND` instead | The same                                        |
| `STATE_CONFLICT`     | 409  | yes         | The instance has changed since the `expectedRevision` that came with the event, or an event it was built on has failed. Also: another process changed it at the same time, or a deployment changed its state machine | Show the snapshot that came with it; another try is a new event with the new revision. If none came, send a `sync`, and remove the instance if it does not come back |

### Permission

| Code                | HTTP | Recoverable | When                                                                              | What a client does                                             |
| ------------------- | ---- | ----------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `AUTH_REQUIRED`     | 401  | yes         | The Flow, or the whole endpoint, needs a signed-in user                           | Sign the user in, then try again with a new `eventId`           |
| `PERMISSION_DENIED` | 403  | no          | The user may not use this Flow. In the result of an agent's tool call also: only the user may do this | Show it                                      |
| `RATE_LIMITED`      | 429  | yes         | Only if your own code throws it. An agent, not the client, gets it for a tool call beyond `maximumToolCalls` | Wait for `retryAfter` seconds                |

### External

| Code                  | HTTP | Recoverable | When                                                                            | What a client does                                             |
| --------------------- | ---- | ----------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `HYDRATION_FAILED`    | 502  | yes         | The Flow could not open: its data could not be loaded, or there is a reason to tell, such as "You have not ordered anything yet." | Show it, with the `recovery` if there is one |
| `MUTATION_FAILED`     | 502  | yes         | An event's handler failed. The Flow is back in the state before the event        | Show it in the Flow. Another try is a new event                |
| `SERVICE_UNAVAILABLE` | 503  | yes         | Only if your own code throws it. `@intentflow/react` uses it for a server that cannot be reached, and a tool call that an agent left unfinished has it | Try again later |

### Internal

| Code             | HTTP | Recoverable | When                                                                                 | What a client does                                             |
| ---------------- | ---- | ----------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| `INTERNAL_ERROR` | 500  | yes         | Anything unexpected. The server's `onError` has the cause                            | Show it. Another try is a new event                            |
| `TIMEOUT`        | 504  | yes         | A handler or a hydrator took longer than `handlerTimeoutMs`. As after any other failure, the Flow is back in the state before the event | Show it. The work may still have succeeded, so do not repeat it unasked |

These are all the codes. If a later version adds one, a client that does not know it can go by `category` and
`recoverable`. The TypeScript client passes such an error on to your component with the code it came with. For a request
that was refused before the stream, it uses `INTERNAL_ERROR` and keeps the unknown code in `details.code`.

`recoverable: true` never means that a client may repeat something by itself. It is a hint that a way on can be offered
to the user. The only thing to repeat unasked is a request whose connection broke off, with the same `eventId`; see
[Broken Connections](transport.md#broken-connections).

## What Has Changed After an Error

| The server refused or failed               | The instance                                         | Snapshot                                       |
| ------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------- |
| An `event`, with `INVALID_TRANSITION`      | Unchanged                                            | The current one comes first                    |
| An `event` or `dismiss` with an `expectedRevision`, with `STATE_CONFLICT` | Unchanged by it       | The current one comes first                    |
| An `event`, with another refusal           | Unchanged                                            | None                                           |
| The handler of an `event`                  | Back in the state before it, with a higher revision  | One with the event applied, then one without   |
| An `invoke`                                | None was opened                                      | None                                           |
| A `dismiss`, with another refusal          | Unchanged                                            | None                                           |

This is a payment that failed because the provider was down. The Flow goes to `processing` and back to `reviewing`,
and the error follows:

```json
[
  {
    "revision": 2,
    "status": "active",
    "state": "processing",
    "tags": ["busy"],
    "events": [],
    "ackEventIds": ["event-28"]
  },
  {
    "revision": 3,
    "status": "active",
    "state": "reviewing",
    "tags": [],
    "events": [
      "CHANGE_SIZE",
      "CHANGE_QUANTITY",
      "REMOVE_ITEM",
      "ADD_TO_ORDER",
      "SELECT_PAYMENT",
      "ADD_ITEM",
      "CONFIRM"
    ]
  }
]
```

```json
{
  "code": "MUTATION_FAILED",
  "category": "external",
  "message": "Place Order did not work. Please try again.",
  "recoverable": true,
  "instanceId": "01af079d-e4ae-43af-ad80-c77bda8fc99a",
  "eventId": "event-28"
}
```

After the second snapshot the `eventId` is no longer in `ackEventIds`. If the request is repeated with the same
`eventId`, the handler does not run again: the server sends the snapshot and the same error.

A failure can also be a state. When the card is declined, the coffee shop's handler raises an event that leads to the
state `failed`, with the reason in the `context`. That is no error for the protocol, and the Flow's own component shows
it. [Building Flows](../guides/building-flows.md) says when to use which.

## Recovery

`recovery` lists what to offer the user as buttons. Here the user wanted to cancel an order and has none:

```json
{
  "code": "HYDRATION_FAILED",
  "category": "external",
  "message": "You have not ordered anything yet.",
  "recoverable": true,
  "eventId": "event-17",
  "recovery": [{ "type": "invoke", "label": "Place Order", "intentId": "order.place" }]
}
```

| Field      | Type   | Meaning                                                                                              |
| ---------- | ------ | ---------------------------------------------------------------------------------------------------- |
| `type`     | string | `invoke` opens another Flow, `retry` does the same again, `modify` lets the user change what they entered, `dismiss` closes the Flow |
| `label`    | string | Text of the button                                                                                   |
| `intentId` | string | The intent whose Flow to open, for `invoke`                                                          |
| `entities` | object | The entities for it                                                                                  |
| `event`    | string | The event to send to the instance                                                                    |

`type` and `label` are always there. IntentFlow itself only sends `invoke`, when a hydrator throws a `HydrationError`
with a `suggest`. The others are for errors that your own handlers throw, and mean what your client makes of them:
`@intentflow/react` hands them to your component and does nothing by itself.

In answer to a prompt, the same failure is not an `intentflow.error`. It comes as a text and a
[question](messages.md#questions) with the other Flow as its option.

## Errors From Your Server Code

A handler or a hydrator that throws a `FlowError` chooses the code and the text. The options go into the payload:

```ts
import { FlowError } from '@intentflow/core'

export function assertOpen(minutesUntilOpen: number): void {
  if (minutesUntilOpen <= 0) return
  throw new FlowError('SERVICE_UNAVAILABLE', 'The shop is closed right now.', {
    retryAfter: minutesUntilOpen * 60,
    recovery: [{ type: 'invoke', label: 'See the Menu', intentId: 'menu.browse' }],
  })
}
```

Anything else that is thrown becomes `MUTATION_FAILED` or `HYDRATION_FAILED` with a general text, and the original goes
to `onError` of `createFlowServer`. Its message never reaches the client.

## Debug Mode

With `createFlowServer({ debug: true })`, `details` has more: the state and the possible events for an
`INVALID_TRANSITION`, the reason for a refused permission, and the text of the exception behind a failure. The failed
payment then says:

```json
{
  "code": "MUTATION_FAILED",
  "category": "external",
  "message": "Place Order did not work. Please try again.",
  "recoverable": true,
  "details": { "cause": "Error: payment provider at 10.0.0.1 is down" },
  "instanceId": "3397fe4c-1b6a-4230-8a43-d2ac4cc6fa3a",
  "eventId": "event-22"
}
```

Without it, `details` holds only `issues`. Never turn it on where users are: the text of an exception can name
hosts, queries and keys.
