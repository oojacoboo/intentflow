# Transport

There is one request that has a form of ours: the page asks an endpoint that asks a model. It is a `POST` with a stream of
events in the answer, as [AG-UI](https://docs.ag-ui.com) 1.0 defines them. Without a model there is no such request, and a
press on a button never makes one.

`agUiAgent` of `@intentflow/react` sends it, and `createAgentHandler` of `@intentflow/server` answers it. You need this page
to read the traffic, to answer with a server in another language, or to use an AG-UI agent that you already have. How to set
the two up is in [Agents](../guides/agents.md).

**One request goes on until the model calls a tool of the page, or nothing more.** The model writes something, and calls
tools. Those of the server run there. A call of one of the page's tools ends the run. The page carries it out, and sends the result with the next request, until the model calls nothing more. So the
endpoint has nothing to remember.

## The Request

"Order a large latte" on the coffee shop's page starts with this. The list of tools is cut to one, and its schema is
shortened:

```http
POST /agent HTTP/1.1
Content-Type: application/json
Accept: text/event-stream

{
  "threadId": "thread-1",
  "runId": "run-1",
  "protocolVersion": "1.0",
  "messages": [{ "id": "said-0", "role": "user", "content": "Order a large latte" }],
  "tools": [
    {
      "name": "order_place",
      "description": "Place Order: Order drinks and pastries for pickup, and pay for them",
      "parameters": {
        "type": "object",
        "properties": {
          "unmatched": { "type": "array", "items": { "type": "string" } },
          "lines": { "type": "array", "items": { "type": "object" } },
          "confidence": { "type": "number", "minimum": 0, "maximum": 1 }
        },
        "required": ["unmatched", "confidence"]
      }
    }
  ],
  "context": [{ "description": "flows", "value": "[]" }],
  "state": {},
  "forwardedProps": {}
}
```

| Field | What the page puts in it |
|---|---|
| `messages` | Up to 100 earlier messages, the new one, and what was called and answered for it so far |
| `tools` | What the user can do now: a tool for each Flow, and those that send an event, close a Flow or ask something |
| `context` | One entry named `flows`: the open Flows and the last finished ones, as JSON in a text for the model |
| `threadId`, `runId` | Made up by the client, because AG-UI wants them: a thread for each conversation, with a new one after `clear` and after a reload, and a run for each request. They protect nothing, and nothing is kept under them |
| `state`, `forwardedProps` | Empty. IntentFlow uses neither |

- The path is up to your server.
- `Content-Type` must be `application/json`. Anything else gets a 415.
- Who the user is comes from your own cookie or `Authorization` header, which `resolveSession` reads for each request. The
  `headers` of `agUiAgent` add one.
- The endpoint does not redirect. The page refuses a redirect, so that the user's credentials do not go somewhere else.
- **Everything in the body was written by the client.** The endpoint refuses messages of the system or the developer, and
  gives the rest to the model as what it is: something the user could have changed. That does no harm, because the model
  can do nothing at the endpoint but use your own tools.

## The Answer

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream
Cache-Control: no-cache, no-transform
X-Accel-Buffering: no
```

- Each event is one line, `data: ` and a JSON object, followed by an empty line. Lines end in `\n`.
- A line that starts with `:` is a comment. The endpoint sends `: keep-alive` when there was nothing to say for
  15 seconds, so that proxies leave the connection open. Skip it.
- The first event is `RUN_STARTED`. The last is `RUN_FINISHED` or `RUN_ERROR`, and then the endpoint closes the
  stream.

The answer to the request above. The model writes a sentence and calls `order_place`:

```text
data: {"type":"RUN_STARTED","threadId":"thread-1","runId":"run-1","protocolVersion":"1.0"}

data: {"type":"TEXT_MESSAGE_START","messageId":"run-1-message-1","role":"assistant"}

data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"run-1-message-1","delta":"One large latte, "}

data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"run-1-message-1","delta":"coming up."}

data: {"type":"TEXT_MESSAGE_END","messageId":"run-1-message-1"}

data: {"type":"TOOL_CALL_START","toolCallId":"run-1-call-2","toolCallName":"order_place","parentMessageId":"run-1-message-1"}

data: {"type":"TOOL_CALL_ARGS","toolCallId":"run-1-call-2","delta":"{\"unmatched\":[],\"lines\":[{\"item\":\"latte\",\"size\":\"large\"}],\"confidence\":0.95}"}

data: {"type":"TOOL_CALL_END","toolCallId":"run-1-call-2"}

data: {"type":"RUN_FINISHED","threadId":"thread-1","runId":"run-1","outcome":{"type":"success","pendingToolCallIds":["run-1-call-2"]}}
```

`pendingToolCallIds` names the calls that are left to the page. The page opens the Flow, with what your API says, and shows
it. Then it asks again. The call and its result are among the messages now; the result is shortened here, and has the Flow as
it stands:

```http
POST /agent HTTP/1.1
Content-Type: application/json

{
  "threadId": "thread-1",
  "runId": "run-2",
  "messages": [
    { "id": "said-0", "role": "user", "content": "Order a large latte" },
    {
      "id": "run-1-message-1",
      "role": "assistant",
      "content": "One large latte, coming up.",
      "toolCalls": [
        {
          "id": "run-1-call-2",
          "type": "function",
          "function": {
            "name": "order_place",
            "arguments": "{\"unmatched\":[],\"lines\":[{\"item\":\"latte\",\"size\":\"large\"}],\"confidence\":0.95}"
          }
        }
      ]
    },
    {
      "id": "result-run-1-call-2",
      "role": "tool",
      "toolCallId": "run-1-call-2",
      "content": "{\"flow\":{\"title\":\"Place Order\",\"tool\":\"order_place\",\"status\":\"open\",\"state\":\"reviewing\"}}"
    }
  ],
  "tools": [],
  "context": []
}
```

This time the model only writes, `RUN_FINISHED` names no call, and the answer is complete.

Two more kinds of events can come:

- **A tool of the endpoint's own**, such as one that finds the usual order, has its result in the same stream, as
  `TOOL_CALL_RESULT` with the `toolCallId` and the result as JSON in `content`. The page shows the call and does nothing
  with it.
- **`REASONING_ENCRYPTED_VALUE`** carries what a provider wants back with the next step, such as its signed reasoning. The
  page sends it along with the call it belongs to, as `encryptedValue`, and shows it nowhere.

`{"type":"cancelled"}` as the `outcome` stands for a run that nobody waited for any more.

## When It Fails

A request that the endpoint cannot take gets another status, and a body of `application/json` with an
[error payload](errors.md) in place of the stream:

| Status | When | `code` |
|---|---|---|
| 400 | The body is not JSON, not a `RunAgentInput`, or has a conversation that no model can be given | `INVALID_MESSAGE` |
| 401, 403, 429, 503 | Your `resolveSession` threw that `FlowError` | The one it threw |
| 405 | The method is not `POST`. The answer has `Allow: POST` | `INVALID_MESSAGE` |
| 413 | The body has more than `maximumInputLength` characters | `INVALID_MESSAGE` |
| 415 | The `Content-Type` is not `application/json` | `INVALID_MESSAGE` |
| 500 | `resolveSession` failed in another way | `INTERNAL_ERROR` |

A message with the role `system`, for example, gets a 400 with this body:

```json
{
  "code": "INVALID_MESSAGE",
  "category": "validation",
  "message": "A message may not have the role \"system\" here.",
  "recoverable": false
}
```

When something breaks after the stream has begun, it ends with an event:

```json
{
  "type": "RUN_ERROR",
  "message": "This took too long. Please try again.",
  "code": "TIMEOUT"
}
```

What the user reads is under [Who Shows an Error](errors.md#who-shows-an-error).

**A connection that breaks off is not repeated.** AG-UI cannot resume a stream. The Flows that opened before stay as they are,
the user reads that it did not work, and writes again. Nothing is done twice, since the page alone carries out the calls.

**Stop closes the connection.** The endpoint then stops the model through the `signal`. A handler that the page has started
still finishes.

## Browsers on Another Origin

A page on another origin than the endpoint needs CORS, which is off until you turn it on with the option `cors`;
[Deployment](../guides/deployment.md#another-origin) has a sample. The endpoint then answers `OPTIONS` with a 204, so route
that method to it as well. Native apps need none of this.

## What There Is Not

There is no WebSocket transport, no push from a server into the page, no resuming of a stream and no binary
encoding. AG-UI defines a protobuf binding; the endpoint does not offer it, whatever the `Accept` header says.
[Deferred](../reference/deferred.md) lists what else version 0.1 leaves out.

News from your own API, such as an order that is ready, comes to the page in your own way; see [News From
Outside](../concepts/state-and-events.md#news-from-outside).
