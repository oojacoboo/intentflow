# Protocol Overview

These pages specify what an IntentFlow client and server say to each other, so that you can build
either side in another language: a Swift or Kotlin app, a Python agent, a test tool. If you use
`@intentflow/react` with `@intentflow/server`, both sides are built already and you do not need them.

One exchange is one HTTP request. The client posts what the user wrote or did, and the server streams
back what changed. With the [coffee shop](../../examples/coffee-shop/README.md) running (`make start`):

```sh
curl --no-buffer http://localhost:4101/agent \
  --header 'content-type: application/json' \
  --data '{
    "threadId": "thread-1",
    "runId": "run-1",
    "messages": [{ "id": "message-1", "role": "user", "content": "Order a large latte" }]
  }'
```

The answer is a stream of events. One of them carries a snapshot of the order Flow that was opened. These
are the fields a client acts on first; [Messages](messages.md#flowsnapshot) has a snapshot in full.

```json
{
  "instanceId": "66fdd0dd-c3ef-4234-a5d9-3306fff40bc4",
  "intentId": "order.place",
  "title": "Place Order",
  "revision": 1,
  "status": "active",
  "state": "reviewing",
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
```

When the user presses a button, the client posts again:

```sh
curl --no-buffer http://localhost:4101/agent \
  --header 'content-type: application/json' \
  --data '{
    "threadId": "thread-1",
    "runId": "run-2",
    "messages": [],
    "forwardedProps": {
      "intentflow": {
        "type": "event",
        "eventId": "event-1",
        "instanceId": "<the instanceId from the first answer>",
        "event": { "type": "CONFIRM" },
        "expectedRevision": 1
      }
    }
  }'
```

`expectedRevision` is the `revision` that the user was looking at. If something else has changed the order since, it is not
placed, and the answer shows how it is now.

That is the whole protocol: a post, a stream of events, and a full snapshot of each Flow that changed.

- [Messages](messages.md): what a client sends, what a server sends, and in what order.
- [Transport](transport.md): the request, the stream, lost connections, retries and reloads.
- [Errors](errors.md): every error code, and what a client does about it.

## AG-UI Underneath

The envelope is [AG-UI](https://docs.ag-ui.com) 1.0 over HTTP. The request body is AG-UI's
`RunAgentInput`, the answer is a stream of AG-UI events, and an IntentFlow server works with a stock AG-UI
client such as `HttpAgent` from `@ag-ui/client`. IntentFlow adds six names to it and changes nothing:

| Name                       | Where                                         | Carries                                                |
| -------------------------- | --------------------------------------------- | ------------------------------------------------------ |
| `forwardedProps.intentflow` | In the request                                | What the user did, a [client message](messages.md#client-messages) |
| `forwardedProps.intentflowShownRevisions`, `forwardedProps.intentflowPendingEventIds` | In the request, with a prompt | [What the user had on the screen](messages.md#what-the-user-had-on-the-screen) when they wrote |
| `intentflow.flow`          | `activityType` of an `ACTIVITY_SNAPSHOT` event | A [`FlowSnapshot`](messages.md#flowsnapshot)            |
| `intentflow.error`         | `name` of a `CUSTOM` event                    | An [error](errors.md)                                  |
| `intentflow.clarify`       | `name` of a `CUSTOM` event                    | A [question to the user](messages.md#questions)        |

Other names that start with `intentflow.` are reserved. A client ignores the ones it does not know.

The first version of this specification had the client answer inside an open run, with events such as
`intentflow.render` and `intentflow.transition`. AG-UI has no channel from the client into a run, so every
click is a run of its own, and the server sends whole snapshots instead of transitions and patches.

## Terms

| Term        | Meaning                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------- |
| Thread      | One conversation, named by a `threadId` that the client makes up and keeps                         |
| Run         | One request and its answer, named by a `runId` that the client makes up for each request           |
| Intent      | One thing a user can ask for, named by an `intentId` such as `order.place`                         |
| Flow        | The screen that answers an intent. The server has its definition, under the same `intentId`        |
| Instance    | One Flow that was opened for a user in a thread, named by an `instanceId` that the server makes up |
| Revision    | Number of an instance's state. It grows by 1 with each change. A client sends back the one it shows |
| Event       | Something a user does in an instance, such as `CONFIRM`                                            |
| `eventId`   | Name the client gives to one act of the user, so that a repeated request is not applied twice      |

## Who Owns What

The server owns the state. A client shows the last snapshot and asks for changes; it never sends state
back, and a server never reads any from it. A client that has lost track of things asks for the current
snapshots with a `sync`.

The client owns the screen. A snapshot says which Flow is open, with what data and in which state. It does
not say what that looks like. A client has a component for each `intentId` it supports, and shows the
snapshot's `title` with a notice for one that it does not.

A run that carries a client message never reaches a language model. Only a prompt does, when the server has a matcher
or an agent that uses one. Either can open a registered Flow and suggest its entities, and act in one that is open; an
agent can do several of these in one run. The props always come from the server. Which of the two a server has makes no
difference to a client: the same events come, in more or fewer pieces.

## Writing a Client in Another Language

`@intentflow/react` is the only client there is today, for the web and, untested on a device, for
[React Native](../guides/react-native-and-native-apps.md). Nobody has written one in Swift or Kotlin yet.
This is what it takes. A client must:

1. Keep a random `threadId` for the conversation, and make a new `runId` for each request.
2. Post a JSON body and read the stream of `data:` lines until `RUN_FINISHED` or `RUN_ERROR`. A stream that
   ends without either was cut off. [Transport](transport.md) has the details.
3. Keep the instances in a map by `instanceId`. Put each `intentflow.flow` snapshot in the place of the one
   before, unless its `revision` is lower or the same, and remove the instance when its `status` is
   `dismissed`. [Client Rules](messages.md#client-rules) has them all.
4. Draw a component for the `intentId`, from `props`, `context` and `state`. Offer only the events listed in
   `events`.
5. Send what the user does as an `event` or `dismiss` message with a new `eventId`, one of them at a time.
6. Say what the user was looking at: the `revision` on the screen as `expectedRevision` with each `event` and `dismiss`,
   and the revisions of all Flows on the screen as `intentflowShownRevisions` with each prompt.
7. Show the text messages, the questions and the errors.
8. Send a `sync` when it starts with a `threadId` it had before, and after a connection that broke off.

A server takes requests without the revisions of step 6, and the difference shows only when something goes wrong:

| The client sends no | What it gets |
| --- | --- |
| `expectedRevision` | Its events apply to whatever the Flow has become. "Confirm" can place an order that an agent, a handler or another tab changed a moment before |
| `intentflowShownRevisions` | With an [agent](../guides/agents.md#who-may-press-what) on its default setting, "yes, place it" never places the order. The agent is told to ask the user to press the button |

It can leave out:

- **Prediction.** `@intentflow/react` can run a Flow's state machine to show the result of a click before
  the server answers. That needs an XState machine in the client. Without it, the user waits for one round
  trip: show that something is under way, and take no second click for the same instance until the run is
  over.
- **Pending events.** `pendingEventIds` and `intentflowPendingEventIds` are for a client in which the user can click or
  write again before the last click has its answer. One that waits, as the client below expects of its screen, has
  nothing to name.
- **Schemas and state machines.** `events` tells what is possible now, and the server checks everything
  again. Types for a Flow's props can be made from its Zod schema with `z.toJSONSchema(flow.schema)`, and
  the payloads of its events from `flow.events`, by any generator that reads JSON Schema.
- **Steps and tool calls.** They tell of progress, and of what the matcher chose or the agent did. Nothing depends on
  them.
- **Display modes.** An app may show every Flow in the same way.

This is a complete client without any of those, in TypeScript but with nothing from a library, so it
can be carried over line by line:

```ts
import type { ClarifyPayload, ClientMessage, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'

const url = 'http://localhost:4101/agent'
/** Store it, to find the same Flows after a restart */
const threadId = crypto.randomUUID()
/** What the user sees */
export const flows = new Map<string, FlowSnapshot>()
export const messages: { id: string; role: 'user' | 'assistant'; content: string }[] = []

interface Answer {
  instanceIds: Set<string>
  errors: FlowErrorPayload[]
  clarify?: ClarifyPayload
  isFinished: boolean
}

/** The events a client needs. All others can be skipped */
type ServerEvent =
  | { type: 'ACTIVITY_SNAPSHOT'; activityType: string; content: FlowSnapshot }
  | { type: 'CUSTOM'; name: 'intentflow.error'; value: FlowErrorPayload }
  | { type: 'CUSTOM'; name: 'intentflow.clarify'; value: ClarifyPayload }
  | { type: 'TEXT_MESSAGE_START'; messageId: string }
  | { type: 'TEXT_MESSAGE_CONTENT'; messageId: string; delta: string }
  | { type: 'RUN_FINISHED' }
  | { type: 'RUN_ERROR'; message: string; code?: string }

/** Sends what the user did, or the conversation when that was to write something */
async function run(message?: ClientMessage): Promise<Answer> {
  const shown = [...flows.values()].map(({ instanceId, revision }) => [instanceId, revision])
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      threadId,
      runId: crypto.randomUUID(),
      messages: message ? [] : messages,
      forwardedProps: message
        ? { intentflow: message }
        : { intentflowShownRevisions: Object.fromEntries(shown) },
    }),
  })
  // The body is an error payload, not a stream
  if (!response.ok || !response.body) throw new Error(await response.text())

  const answer: Answer = { instanceIds: new Set(), errors: [], isFinished: false }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let received = ''
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    received += part.value
    const frames = received.split('\n\n')
    received = frames.pop() ?? ''
    for (const frame of frames) {
      // Anything else is a comment that keeps the connection open
      if (frame.startsWith('data: ')) receive(JSON.parse(frame.slice(6)) as ServerEvent, answer)
    }
  }
  if (!answer.isFinished) throw new Error('The connection broke off')
  return answer
}

function receive(event: ServerEvent, answer: Answer): void {
  switch (event.type) {
    case 'ACTIVITY_SNAPSHOT': {
      if (event.activityType !== 'intentflow.flow') return
      const snapshot = event.content
      const { instanceId, revision, status } = snapshot
      answer.instanceIds.add(instanceId)
      if (status === 'dismissed') flows.delete(instanceId)
      else if (revision > (flows.get(instanceId)?.revision ?? 0)) flows.set(instanceId, snapshot)
      return
    }
    case 'CUSTOM':
      if (event.name === 'intentflow.error') answer.errors.push(event.value)
      else if (event.name === 'intentflow.clarify') answer.clarify = event.value
      return
    case 'TEXT_MESSAGE_START':
      messages.push({ id: event.messageId, role: 'assistant', content: '' })
      return
    case 'TEXT_MESSAGE_CONTENT': {
      const message = messages.find(({ id }) => id === event.messageId)
      if (message) message.content += event.delta
      return
    }
    case 'RUN_FINISHED':
      answer.isFinished = true
      return
    case 'RUN_ERROR':
      throw new Error(event.message)
  }
}

export async function prompt(content: string): Promise<Answer> {
  messages.push({ id: crypto.randomUUID(), role: 'user', content })
  return run()
}

export async function send(
  instanceId: string,
  event: { type: string } & Record<string, unknown>,
): Promise<Answer> {
  const message: ClientMessage = {
    type: 'event',
    eventId: crypto.randomUUID(),
    instanceId,
    event,
    // What the user is looking at. When something else has changed it since, the event is refused
    expectedRevision: flows.get(instanceId)?.revision,
  }
  try {
    return await run(message)
  } catch {
    // The event may have arrived. With the same eventId, it is not applied a second time
    return run(message)
  }
}

/** After a restart, or when a connection broke off */
export async function sync(): Promise<void> {
  const { instanceIds, errors } = await run({ type: 'sync' })
  if (errors.length > 0) return
  for (const instanceId of flows.keys()) {
    if (!instanceIds.has(instanceId)) flows.delete(instanceId)
  }
}
```

A client that also validates what it receives fails earlier and more clearly.
[Schemas for Other Languages](messages.md#schemas-for-other-languages) shows how to get JSON Schemas of the
messages.

## Security Rules for Implementers

A server must:

- Take the user from the request's own credentials, such as a cookie or a token. Nothing in the body says
  who is asking.
- Read state, props and permissions from its own store, and never from the request. `RunAgentInput` has a
  `state` field; an IntentFlow server ignores it.
- Let an instance be read or changed only in the thread it was opened in and by the user who opened it, and
  answer `INSTANCE_NOT_FOUND` for all others, the same as for one that never existed.
- Refuse an event that the Flow does not declare for clients, with `INVALID_EVENT`. A Flow's internal events,
  such as `SUCCESS` after a payment, are among those: only the server's own code raises them.
- Validate the payload of each event, then ask the state machine whether the event is possible now.
- Check the user's permissions for each event, and not only when the Flow opens.
- Apply an `eventId` once.
- Refuse an event whose `expectedRevision` is not the instance's own, apart from what the events in `pendingEventIds`
  changed. Compare the two in the same step that saves the change, or another change can come in between.
- Never take a model's word for a user's yes. An event that may change something outside the Flow is sent for the
  user only when they saw the Flow as it is, or not at all.
- Accept only `application/json`, because a form on another site can post anything as `text/plain` with the
  user's cookies.

A client must:

- Make `threadId` long and random (128 bits or more). For a user who is not signed in, it is all that
  protects their Flows.
- Treat props and context as data. Never render a string from them as HTML, and check a URL before opening it.
- Refuse redirects. Following one sends the headers and the body, credentials included, to wherever it leads.
- Never start a follow-up, an option or a recovery action by itself. They are offers to the user.

**The client sees the whole context and all props of a Flow.** What a user must not know does not belong in
either, whether a component shows it or not.

## Versions

- Every snapshot has `v: 1`. A change that old clients cannot read will have another number. The TypeScript
  client refuses a snapshot with any other `v`.
- New fields can appear in any message without a new `v`. Ignore the ones you do not know.
- `RUN_STARTED` carries `protocolVersion`, which is the version of AG-UI, not of IntentFlow. It is `"1.0"`.
- `flowVersion` in a snapshot is the `version` in the Flow's definition, if it has one. It is there for logs
  and for a client that wants to compare it. Nothing in IntentFlow does.

Nothing is negotiated. A client does not say which versions it understands, a server does not adapt to one,
and the props of a stored instance are not converted when their schema changes. So release a server that old
apps in the field can still read: add optional props rather than changing or removing them. What happens to
instances that were open during a deployment is under [Reloads](transport.md#reloads-and-sync), and
[what version 0.1 leaves out](../reference/deferred.md) has the list.

## MCP Hosts

An MCP host such as Claude does not speak this protocol. There, each Flow is a tool, and the snapshot comes
as the `structuredContent` of the tool result, with a text for the model beside it. Only the page that shows
Flows inside the host uses the same [client messages](messages.md#client-messages), wrapped in a tool call, and sends
the revision it shows as well.
[MCP Integration](../guides/mcp-integration.md) describes that side, which has been tested with the official SDK
and not yet in a real host.
