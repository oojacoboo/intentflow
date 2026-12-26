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
        "message": "Invalid option: expected one of \"small\"|\"medium\"|\"large\""
      }
    ]
  },
  "instanceId": "31c606b87db32abb910cda93246f2b42"
}
```

In your code an error is a `FlowError`, which you can throw from a hydrator, a handler, an agent or `resolveSession`. The
payload is what a component gets, and what goes over the wire. Most errors change nothing: the Flow is as it was, and the
user can try something else.

## Who Shows an Error

| Where it happened | Where the user reads it |
|---|---|
| A press in a Flow: refused, or its handler failed | In the Flow. `useFlowError()` of its component has it, until the next press |
| `invoke`, or a Flow that could not open | Where you like in your page: `errors['']` of `useIntentFlow()` has it, until the user acts |
| A message, answered by a matcher | A sentence in the conversation, or a [question](overview.md#questions) |
| A tool call of a model | Not the user. The model reads the code and the message, and does something else or tells the user |
| An agent that failed | "Sorry, I could not answer that just now. Please try again.", as a message. When it threw a `FlowError`, such as `AUTH_REQUIRED` of [the endpoint](transport.md#when-it-fails), its own message is shown as an error |
| A component that failed while rendering | The [fallback](../concepts/rendering.md) in the place of the Flow |
| A tool call over MCP | The model, as a tool error with this payload. In a view, the Flow itself shows what a press led to |

What is a fault, and not only a refusal, also goes to `onError` of the client, of the endpoint or of the MCP server, with the
original as its `cause`. The user never reads the text of an exception that you did not write for them.

## Payload

| Field | Type | Present | Meaning |
|---|---|---|---|
| `code` | string | always | One of the [codes](#codes) |
| `category` | string | always | `validation`, `state`, `permission`, `external` or `internal` |
| `message` | string | always | Safe to show to the user |
| `recoverable` | boolean | always | Whether the user can do something about it, such as trying again or changing what they entered |
| `instanceId` | string | sometimes | The Flow it is about |
| `details` | object | sometimes | `issues`, for a validation error, and nothing else. What else a `FlowError` has in its `details` stays in the program that threw it |
| `retryAfter` | number | sometimes | Seconds to wait before another try |
| `recovery` | array | sometimes | [Actions to offer](#recovery) |

An issue in `details.issues` has the `path` of the field, such as `lines[0].item`, a `code` from Zod and a
`message` in technical words. It is meant for marking a field, not for the user to read.

The messages that IntentFlow writes itself are in English. The ones your handlers and hydrators throw are passed on
as they are.

## Codes

"HTTP" is the status that `errorStatus(code)` gives, for an endpoint that answers with such an error: `createAgentHandler`
does, and [your API](../guides/your-api.md) can. The column "Recoverable" is the usual value; whoever throws the error can say
otherwise.

### Validation

| Code | HTTP | Recoverable | When |
|---|---|---|---|
| `INVALID_MESSAGE` | 400 | no | A message of the user that is too long, which they can shorten. From the endpoint: a request it cannot read |
| `INVALID_ENTITIES` | 400 | yes | The entities of an `invoke` do not fit the Flow |
| `INVALID_PROPS` | 500 | no | Your hydrator or handler returned props that do not fit the Flow. Only you can fix it |
| `INVALID_EVENT` | 400 | no | The Flow has no such event for clients, or may not be closed yet |
| `INVALID_PAYLOAD` | 400 | yes | The payload does not fit the event. From a tool: the input does not fit |
| `INVALID_TRANSITION` | 409 | yes | The event is not possible in the current state |
| `NEEDS_CLARIFICATION` | 409 | yes | Something was asked for that has no place in the input, or it is not sure enough that this is what the user wants. Its message is written for a model, which has to ask the user |

### State

| Code | HTTP | Recoverable | When |
|---|---|---|---|
| `FLOW_NOT_FOUND` | 404 | no | The registry has no Flow with this `intentId` |
| `INSTANCE_NOT_FOUND` | 404 | no | The Flow is closed, or never was there |
| `STATE_CONFLICT` | 409 | yes | The Flow has changed since a model or a matcher looked at it. A press of the user never gets it from IntentFlow. Your handler can throw it when your API says that something has changed |

### Permission

| Code | HTTP | Recoverable | When |
|---|---|---|---|
| `AUTH_REQUIRED` | 401 | yes | The Flow, the endpoint or your API needs a signed-in user |
| `PERMISSION_DENIED` | 403 | no | The user may not use this Flow. In the result of a tool call also: only the user may do this |
| `RATE_LIMITED` | 429 | yes | A tool call beyond `maximumToolCalls`; the model gets it. Otherwise only if your own code throws it |

### External

| Code | HTTP | Recoverable | When |
|---|---|---|---|
| `HYDRATION_FAILED` | 502 | yes | The Flow could not open: its data could not be loaded, or there is a reason to tell, such as "You have not ordered anything yet." |
| `MUTATION_FAILED` | 502 | yes | An event's handler failed with something other than a `FlowError`. The Flow is back in the state before the event |
| `SERVICE_UNAVAILABLE` | 503 | yes | The endpoint or the MCP server cannot be reached, a handler was interrupted by a reload, or the storage failed. Your own code can throw it for an API that is down |

### Internal

| Code | HTTP | Recoverable | When |
|---|---|---|---|
| `INTERNAL_ERROR` | 500 | yes | Anything unexpected. `onError` has the cause |
| `TIMEOUT` | 504 | yes | A handler, a hydrator or an agent took too long. The work of a handler may still have succeeded, so the next press has the same [idempotency key](../concepts/state-and-events.md#doing-something-only-once) |

These are all the codes. If a later version adds one, whoever does not know it can go by `category` and
`recoverable`.

`recoverable: true` never means that a program may repeat something by itself. It is a hint that a way on can be offered
to the user.

## What Has Changed After an Error

| What was refused or failed | The Flow |
|---|---|
| An event | Unchanged |
| The handler of an event | Back in the state before it. What the user changed in the meantime, such as another size, is still there |
| `invoke`, or a tool that opens a Flow | None was opened. The Flow that it was to replace is still there |
| Closing | Unchanged |

**What your API did stays done.** A handler that fails after the order was placed, because the answer got lost, leaves the
order there. The next press sends the same key, and an API that knows its keys answers with that order.

A failure can also be a state. When the card is declined, the coffee shop's handler returns an event that leads to the
state `failed`, with the reason in the `context`. That is no error here, and the Flow's own component shows
it. [Building Flows](../guides/building-flows.md) says when to use which.

## Recovery

`recovery` lists what to offer the user as buttons. Here the user wanted to cancel an order and has none:

```json
{
  "code": "HYDRATION_FAILED",
  "category": "external",
  "message": "You have not ordered anything yet.",
  "recoverable": true,
  "recovery": [{ "type": "invoke", "label": "Place Order", "intentId": "order.place" }]
}
```

| Field | Type | Meaning |
|---|---|---|
| `type` | string | `invoke` opens another Flow, `retry` does the same again, `modify` lets the user change what they entered, `dismiss` closes the Flow |
| `label` | string | Text of the button |
| `intentId` | string | The intent whose Flow to open, for `invoke` |
| `entities` | object | The entities for it |
| `event` | string | The event to send to the Flow |

`type` and `label` are always there. IntentFlow itself only makes `invoke`, when a hydrator throws a `HydrationError`
with a `suggest`. The others are for errors that your own handlers throw, and mean what your component makes of them:
`@intentflow/react` hands them over and does nothing by itself.

In answer to a message, the same failure is a sentence and a [question](overview.md#questions) with the other Flow as its
option.

## Errors From Your Code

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
to `onError`. So turn what your API says into a `FlowError`, or into an event of the Flow, where you call it. Pass the
original as `cause`, and `onError` hears of it.
