# Transport

One endpoint, one `POST` for each thing the user does, and a stream of events in the answer to that same
request. This is AG-UI's HTTP binding with server-sent events, and the only transport IntentFlow has.

On the server it is one function from `Request` to `Response`:

<!-- sample file registry.ts
export { createCoffeeShopFlows } from 'repo/examples/coffee-shop/server/registry.ts'
-->

```ts
import { createAgentHandler } from '@intentflow/server'
import { Hono } from 'hono'
import { createCoffeeShopFlows } from './registry.ts'

const agent = createAgentHandler(createCoffeeShopFlows())
export const app = new Hono().all('/agent', (context) => agent(context.req.raw))
```

What the bodies hold is in [Messages](messages.md). This page is about how they travel.

## The Request

```http
POST /agent HTTP/1.1
Content-Type: application/json
Accept: text/event-stream

{"threadId":"thread-1","runId":"run-1","messages":[{"id":"message-1","role":"user","content":"Order a large latte"}]}
```

- The path is up to your server. There is only the one: no address for events, for state or for polling.
- `Content-Type` must be `application/json`. Anything else gets a 415.
- `Accept` is good manners. The server does not look at it, and always answers with server-sent events.
- Who the user is comes from your own cookie or `Authorization` header, which the server's `resolveSession`
  reads for each request. IntentFlow defines no header of its own.
- The endpoint does not redirect. Configure the final URL, and have the client refuse a redirect, so that the
  user's credentials do not go somewhere else.

## The Answer

A request that is accepted gets status 200 and a stream:

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache, no-transform
X-Accel-Buffering: no
```

- Each event is one line, `data: ` and a JSON object, followed by an empty line. Lines end in `\n`.
- The kind of event is the `type` in the JSON. There are no `event:`, `id:` or `retry:` lines.
- A line that starts with `:` is a comment. The server sends `: keep-alive` when there was nothing to say for
  15 seconds, so that proxies leave the connection open. Skip it.
- The first event is `RUN_STARTED`. The last is `RUN_FINISHED` or `RUN_ERROR`, and then the server closes the
  stream.

This is what it looks like when a payment takes a while, here with a server that sends a comment every 300
milliseconds. The snapshots are left out:

```text
data: {"type":"RUN_STARTED","threadId":"k","runId":"run-42","protocolVersion":"1.0"}

data: {"type":"STEP_STARTED","stepName":"handle"}

: keep-alive

: keep-alive

data: {"type":"STEP_FINISHED","stepName":"handle"}

data: {"type":"RUN_FINISHED","threadId":"k","runId":"run-42","outcome":{"type":"success"}}
```

`RUN_FINISHED` has an `outcome`. It is `{"type":"success"}` also when the run brought an `intentflow.error`: the
run went through, and the error is about what the user asked for. `{"type":"cancelled"}` stands for a run that
was cancelled before it was through, which is what a caller of `runAgent` gets that aborts its signal. Over HTTP
hardly anybody sees it, because the client that cancelled is gone.

Set the client's timeouts for a stream and not for a short answer. A server handler may take 60 seconds
(`handlerTimeoutMs`), and nothing but comments comes in the meantime. An answer from an [agent](../guides/agents.md) may
take 5 minutes in all (`agentTimeoutMs`), with text and tool calls on the way.

## Refusals Before the Stream

A request the server cannot take gets another status, and a body of `application/json` with an
[error payload](errors.md) in place of the stream. Nothing has happened then.

| Status             | When                                                                                          | `code`                 |
| ------------------ | --------------------------------------------------------------------------------------------- | ---------------------- |
| 400                | The body is not JSON, not a `RunAgentInput`, or has an invalid client message, or invalid revisions or event ids with a prompt; or it asks for nothing | `INVALID_MESSAGE` |
| 401, 403, 429, 503 | The application's `resolveSession` threw that `FlowError`                                     | The one it threw       |
| 405                | The method is not `POST`. The answer has `Allow: POST`                                        | `INVALID_MESSAGE`      |
| 415                | The `Content-Type` is not `application/json`                                                  | `INVALID_MESSAGE`      |
| 500                | `resolveSession` failed in another way                                                        | `INTERNAL_ERROR`       |

A client message without an `eventId`, for example, gets a 400 with this body:

```json
{
  "code": "INVALID_MESSAGE",
  "category": "validation",
  "message": "forwardedProps.intentflow is not valid.",
  "recoverable": false,
  "details": {
    "issues": [
      {
        "path": "eventId",
        "code": "invalid_type",
        "message": "Invalid input: expected string, received undefined"
      }
    ]
  }
}
```

A proxy or a body limit in front of the endpoint has answers of its own, such as a 413 without such a payload.
A client must expect a body it cannot read. `@intentflow/react` then reports `SERVICE_UNAVAILABLE`.

## One Click at a Time

Send what the user does in the Flows one request after the other: each `event`, `dismiss`, `invoke` and `sync` when the
last one has its answer. The server would take several at once, and applies what concerns one instance, its parents and
its children one after another. But the user chose the second act on what the first one showed. When the first fails, do
not send the ones that wait for it: "Confirm" must not go out when the payment method chosen before it was refused.

A prompt is different, because an agent can take minutes to answer it. Its run may stay open while the clicks go
out beside it, and the buttons keep working. Send the prompt itself when the clicks before it are answered, or name them in
[`intentflowPendingEventIds`](messages.md#what-the-user-had-on-the-screen).

Because of that, a click can meet a Flow that the agent has just changed. The `expectedRevision` of the
[client message](messages.md#event) settles it: the click is refused, and the user sees the Flow as it is.
`@intentflow/react` does all of this.

The server never speaks first. Between two runs nothing arrives, so a Flow that shows something that changes by
itself, such as an order's progress, needs an event that the client or the user sends. In the coffee shop that is
`REFRESH`.

## Broken Connections

A stream that ends without `RUN_FINISHED` or `RUN_ERROR` was cut off, and the client cannot know how far the
server came. AG-UI cannot resume a stream. The rules on the server make it safe to ask again:

- Work that has started is finished and saved, whether or not somebody reads the stream. Work that has not
  started when the connection closes never does.
- An `eventId` is applied once. A repeated one is answered with the current snapshot, and with the original error
  if the event had failed. If the handler is still at work, the answer comes when it is finished.

So after a lost connection:

| The request was      | Do this                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `event`, `dismiss`   | Send the same message with the **same `eventId`** and a new `runId`                              |
| `invoke`             | The same. It returns the instance the first request opened, if it did                            |
| `sync`               | Send it again                                                                                    |
| A prompt             | Do not repeat it by yourself: it could open a second Flow. Send a `sync` to show what came of it, and let the user ask again |

`@intentflow/react` is more careful with events. It sends a `sync` first, and repeats an event only if the
snapshot shows that it had arrived. One that never arrived is reported to the user and not sent late.

What the server remembers, and what it does not:

- An `eventId` counts for one instance, or for `invoke`, for one Flow in one thread. The server remembers the last
  50 of each instance, for as long as the instance lives.
- A request that was refused, with `INVALID_TRANSITION` for example, is not remembered. Sent again, it is judged
  again.
- When the user tries once more after a failure, that is a new act and needs a **new `eventId`**. With the old one,
  the server only repeats the old error.
- With several server processes, the stored revision still lets only one of them take an event. But a repeat that
  reaches another process while the handler is at work is answered at once, with the state it waits in and not with
  the result, and a repeated `invoke` can open a second instance there. More than one process has never been tested;
  see [Deployment](../guides/deployment.md).
- A process that stops in the middle of a handler leaves the instance in the state it waited in, until it is dismissed
  or expires. The repeated event does not start the handler again. Whether the payment went through, only the payment
  provider knows, which is one reason why handlers get an `idempotencyKey` to pass on.

## Reloads and Sync

A client that starts with a `threadId` it had before sends a `sync`. The answer has the snapshot of each instance
of that thread that is not dismissed or expired and that this user may see, oldest first. Finished Flows are among
them, and the child Flows of others.

```text
data: {"type":"RUN_STARTED","threadId":"thread-8","runId":"run-44","protocolVersion":"1.0"}

data: {"type":"ACTIVITY_SNAPSHOT","messageId":"a723fff8-e63c-4c30-99d4-56845158361f","activityType":"intentflow.flow","content":{"v":1,"instanceId":"a723fff8-e63c-4c30-99d4-56845158361f","intentId":"order.cancel","title":"Cancel Order","revision":1,"status":"active","state":"confirming","context":{"refusal":null},"tags":[],"events":["CONFIRM","KEEP"],"props":{"order":{"id":"1002","status":"received","customerFirstName":"Alex","lines":[{"itemId":"mocha","name":"Mocha","size":"medium","quantity":1,"amount":525}],"total":525,"paidWith":"Visa ending 4242","readyAt":"2026-12-25T06:05:41.135Z","pickupPlace":"Friendly Face, 12 Market Street"}},"displayMode":"modal","dismissable":true,"ackEventIds":["event-27"],"updatedAt":"2026-12-25T06:04:12.303Z"},"replace":true}

data: {"type":"RUN_FINISHED","threadId":"thread-8","runId":"run-44","outcome":{"type":"success"}}
```

- The `threadId` must be the same, and the user too. For another user, the answer is empty.
- If a handler is at work, the run stays open until it has finished, and the new snapshot follows. A user who
  reloads during a payment sees how it ended. This works for handlers in the process that answers the `sync`.
  With several processes, ask again while an instance stays in a waiting state.
- An instance that is not in the answer is gone. Remove it, but only when the run finished and no
  `intentflow.error` came.
- Messages do not come back. A client that wants to show the conversation after a reload stores it.

After a deployment, an instance whose Flow or state no longer exists is left out of the answer and reported to the
server's log. An event for it gets `FLOW_NOT_FOUND` or `STATE_CONFLICT`, and it can still be dismissed.

## Cancelling

Closing the connection cancels a run. That is a weak promise: a handler that has started runs to its end, and its
result is saved. An agent starts nothing new. A Flow that should be undone needs an event for it. After a cancelled run,
send a `sync`. This is how a Stop button works, `stop()` in `@intentflow/react`.

## Browsers on Another Origin

A page on another origin than the endpoint needs CORS, which is off until you turn it on:

<!-- sample setup
import type { FlowServer } from '@intentflow/server'
declare const flows: FlowServer
-->

```ts
import { createAgentHandler } from '@intentflow/server'

export const handler = createAgentHandler(flows, {
  cors: {
    origin: ['https://shop.example.com'],
    // Besides content-type
    headers: ['authorization'],
    // For cookies. Needs named origins, not "*"
    credentials: true,
  },
})
```

The handler then answers `OPTIONS` with a 204, so route that method to it as well, as `all` does above. Native apps need none of this.

## Without HTTP

- `runAgent(flows, input, session)` from `@intentflow/server` takes a `RunAgentInput` and yields the same events, for
  a transport of your own.
- `createLocalAgent(flows)` runs the server in the same process as the client, for tests and for a page that brings its
  Flow server along. See [Without HTTP](../../packages/server/README.md#without-http) in the README of the server.
- `flows.watch({ threadId, session, signal })` gives every change of a Flow in a thread, whoever caused it, so an
  endpoint of your own can push what another connection did. It knows only its own process.
- `createFlowClient(transport)` from `@intentflow/react` is the client without AG-UI. A transport is one function
  that carries a client message or a prompt and passes on what comes back: snapshots, text, tool calls, errors and
  questions.

## MCP

An MCP host is not a client of this endpoint. `@intentflow/mcp` serves the same Flows as tools: opening one is a
tool call whose arguments are the entities, and the result has the snapshot as `structuredContent`. A tool error has
an [error payload](errors.md) there. There is no stream, so a result holds the last snapshot of a call and not the
ones on the way. The page that shows a Flow inside the host sends [client messages](messages.md#client-messages)
through a tool that hosts hide from the model, and gets `{ "snapshots": [...], "errors": [...] }`. See
[MCP Integration](../guides/mcp-integration.md).

## What There Is Not

There is no WebSocket transport, no push from the server between runs, no resuming of a stream and no binary
encoding. AG-UI defines a protobuf binding; IntentFlow does not offer it, whatever the `Accept` header says.
[Deferred](../reference/deferred.md) lists what else version 0.1 leaves out.
