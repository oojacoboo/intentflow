# @intentflow/react

The React client of [IntentFlow](https://github.com/oojacoboo/intentflow): it holds the live Flows of a
conversation, renders the component you registered for the intent that each one answers, and carries what the
user does to the server. It uses no DOM API, so the same entry works on the web, in React Native and in
static rendering.

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/react @intentflow/core @intentflow/ui react react-dom xstate zod
```

`@intentflow/ui` is optional: the example below takes the container that draws modals and sheets from it.

## A client

A Flow component takes no props. It reads its Flow through the hooks, which are typed by the Flow's
definition; without the type argument they accept anything.

<!-- sample file flows.ts
export { orderFlow as placeOrderFlow } from 'repo/packages/react/src/order-flow.test.fixture.ts'
-->

```tsx
import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { useState } from 'react'
import type { placeOrderFlow } from './flows.ts'

function PlaceOrder() {
  const { drink, paymentMethods } = useFlowProps<typeof placeOrderFlow>()
  const { context, matches, can, pending } = useFlowState<typeof placeOrderFlow>()
  const dispatch = useFlowDispatch<typeof placeOrderFlow>()
  const { followUp, invokeFollowUp } = useFlow()
  const error = useFlowError()

  if (matches('confirmed')) {
    return (
      <section>
        <p>Order {context.orderId} is on its way.</p>
        {followUp && <button onClick={() => void invokeFollowUp()}>{followUp.label}</button>}
      </section>
    )
  }
  return (
    <section>
      <h2>{drink}</h2>
      {paymentMethods.map(({ id, label }) => (
        <label key={id}>
          <input
            type="radio"
            checked={context.paymentId === id}
            onChange={() => void dispatch({ type: 'SELECT_PAYMENT', id })}
          />
          {label}
        </label>
      ))}
      {error && <p role="alert">{error.message}</p>}
      <button disabled={pending || !can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Place Order
      </button>
    </section>
  )
}

const client = createAgUiClient({ url: '/agent' })
const registry = createClientRegistry({ 'order.place': PlaceOrder })

function Chat() {
  const { messages, isAnswering, clarification, errors, prompt, stop } = useIntentFlow()
  const [text, setText] = useState('')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setText('')
        void prompt(text)
      }}
    >
      {messages.map((message) => message.role !== 'flow' && <p key={message.id}>{message.text}</p>)}
      {clarification && <p>{clarification.message}</p>}
      {errors[''] && <p role="alert">{errors[''].message}</p>}
      <input aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
      <button>Send</button>
      {isAnswering && (
        <button type="button" onClick={() => void stop()}>
          Stop
        </button>
      )}
    </form>
  )
}

export function App() {
  return (
    <IntentFlowProvider client={client} registry={registry}>
      <Chat />
      <FlowHost container={FlowContainer} />
    </IntentFlowProvider>
  )
}
```

`FlowHost` renders the live Flows one after the other. The `container` gives each one its display mode;
`FlowContainer` from `@intentflow/ui` draws modals, sheets and fullscreen Flows, and any component with
the same props will do.

| Hook | Gives |
|---|---|
| `useIntentFlow()` | `flows`, `messages`, `toolCalls`, `status`, `clarification`, `errors`, `pending`, `isAnswering`, and `prompt`, `stop`, `invoke`, `dismiss`, `sync` |
| `useFlowProps()` | The props the server hydrated |
| `useFlowState()` | `value`, `context`, `status`, `output`, `tags`, `events`, `pending`, `matches()`, `can()`, `hasTag()` |
| `useFlowDispatch()` | Sends an event. The promise is `true` when the server applied it and its handler did not fail |
| `useFlowError()` | The Flow's last error, until the server answers something the user did after it |
| `useFlow()` | `instanceId`, `title`, `displayMode`, `followUp`, `dismiss()`, `invokeFollowUp()` and the rest of the instance |
| `useRenderContext()` | `platform`, `displayMode`, and `interactive`, which is false in static HTML |

All but `useIntentFlow` work only inside a Flow.

### Flows in the transcript

`messages` also holds an entry with `role: 'flow'` where each inline Flow first appeared. To show them
there, render `<FlowRenderer instanceId={message.instanceId} />` for those entries and give `FlowHost` the
others: `filter={({ displayMode }) => displayMode !== 'inline'}`.

### An agent's answer

A server with an agent writes its answer in pieces: the text of its entry in `messages` grows, and after the
agent has used a tool a new entry starts. `toolCalls` holds what it did in between. `isAnswering`
is true until the whole answer is there. `status` is `'running'` during any request, so also for a moment
after a click.

The user does not have to wait for an answer to go on. What they do in a Flow is sent at once, and the
agent sees it in its next look at the Flows. Another `prompt` waits for the one before it and for the clicks
made before it. It is in `messages` at once, and stays at the end until its turn: the rest of the answer that is
being written, and the Flows that open meanwhile, come in before it.

`stop()` ends the answer that is being written. The request is aborted, what was written stays in
`messages`, a call that had no result counts as failed, and the prompt that waits next gets its turn. A
change the server had already begun, such as a payment, is not undone: the client asks for the Flows once
more and shows what came of it, and the promise of `stop()` resolves after that. A prompt that was still
waiting is not sent at all.

Each call has an `id`, the tool's `name` (`order_place` for the Flow `order.place`), its `input`, a
`status`, and the `result` once there is one. `messageId` is the user's message it was made for. A call
failed when its result has an `error`, or when the answer broke off before it had a result. The names are
the model's, so show words of your own:

<!-- sample setup
import type { ReactNode } from 'react'
-->

```tsx
import { useIntentFlow } from '@intentflow/react'

const labels: Record<string, string> = { search_help: 'Searching the help pages' }

export function Activity(): ReactNode {
  const { toolCalls, status } = useIntentFlow()
  const call = toolCalls.findLast((candidate) => candidate.status === 'running')
  if (status === 'idle') return null
  return <p role="status">{(call && labels[call.name]) ?? 'Working on it'}…</p>
}
```

A server with a matcher has at most one call for each message, for the Flow it chose.

### Errors

No method of the client rejects. An error of one Flow is in `errors[instanceId]`, which is what
`useFlowError` reads. `errors['']` holds the ones that belong to no live Flow, such as a lost connection or
an answer the client cannot read; the next action clears it.

Events, dismissals, invokes and syncs run one at a time, beside the prompts. When an event fails, the later
ones of that Flow that still wait are dropped, because the user chose them on the strength of the first.

An event or dismissal counts for the Flow as it is on the screen. If an agent, another tab or anyone else
has changed it since, the server does not apply it: the Flow shows its new state, `errors[instanceId]` has
the code `STATE_CONFLICT`, and a second press goes through. Show the message of `useFlowError`, or the press
seems to do nothing. What the user did just before does not count as such a change, so two quick clicks both
apply, also when the first one was in a child Flow whose end changed this one.

After a connection that broke off nobody knows whether the event arrived. Its promise is `false`, the error
is in `errors['']`, and the client asks the server for the Flow's true state by itself. An event that did
arrive is not applied twice. If the server cannot be reached for that either, call `sync()` when the
connection is back, for example on the browser's `online` event.

A Flow the server no longer has, because it expired for example, is removed: by a `sync()`, or by the next
event or dismissal. After an event, `errors['']` says why.

A component that throws is replaced by a notice with a retry, and one the registry does not have by a
notice with the Flow's title; in development the console says which keys the registry has. A `React.lazy` component whose import failed is imported again on retry.
Pass `fallbacks={{ error, unknown, loading }}` to the provider to use your own. A React Native app has to,
because the built-in ones render HTML elements; with `platform="native"` they render nothing.

### Threads

`IntentFlowProvider` asks the server for the thread's live Flows when it mounts (`syncOnMount={false}`
turns that off). To find them again after a reload, store `client.threadId` and pass it as `threadId`.

### Other agents and transports

`createAgUiClient` also takes any AG-UI `agent` in place of a `url` and its `headers` and `fetch`, such as
one that runs in the same process. The client runs its prompts on that agent, so nothing else should. Events,
dismissals, invokes and syncs run on copies made with `agent.clone()`; an agent class of your own that takes
more than the usual configuration has to implement it. `stop()` calls the agent's `abortRun()`.

A prompt carries the last 100 messages of the conversation, in words only: no tool calls and none of their
results. The other requests carry no messages. The client keeps the agent's `messages` to the same, and a
server that needs more has to keep it itself.

`createFlowClient(transport)` builds a client over something other than AG-UI: the transport is one
function, `(request, receive, signal)`, that sends a request and passes on what comes back. It must answer a
`sync` with every live instance, since the client removes the others, and must not apply an event with the
same `eventId` twice. It may be called while a prompt is still being answered. `signal` comes with a prompt
and is aborted by `stop()`. An event or dismissal has the `expectedRevision` and `pendingEventIds` that a
server refuses outdated ones by, and a prompt has `shownRevisions`, the revision of each Flow on the screen,
with `pendingEventIds` beside it. `pendingEventIds` is left out when everything has been answered.

### React Native

React Native's own `fetch` follows redirects, and would send the headers and the body along to wherever they
lead. Nothing is sent there until you pass a `fetch` that returns a redirect instead of following it, and
say so with `fetchHonorsManualRedirect`. It must also stream the response. In an Expo app, `expo/fetch` is
meant to do both.

AG-UI's client also needs `crypto.getRandomValues` to make its ids, which React Native does not have; the
package `react-native-get-random-values` adds it, imported before anything else. The stream is read with
`TextDecoder`, which not every version of React Native and Expo has. This setup has not been tried on a device
yet:

```tsx ignore
import 'react-native-get-random-values'
import { createAgUiClient, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { fetch } from 'expo/fetch'
import { NotSupported, OrderFailed, registry } from './flows'

const client = createAgUiClient({
  url: 'https://example.com/agent',
  fetch: (url, init) => fetch(url, init),
  fetchHonorsManualRedirect: true,
})

export function App() {
  return (
    <IntentFlowProvider
      client={client}
      registry={registry}
      platform="native"
      fallbacks={{ error: OrderFailed, unknown: NotSupported }}
    >
      <FlowHost />
    </IntentFlowProvider>
  )
}
```

Do not set the flag with a `fetch` that follows redirects.

## Prediction

By default the client shows what the server last sent, and `pending` is true while an event is on its way.
Disable a control while `pending`, or a second press is sent as well and comes back as an error.
Pass the definitions to show the result of an event at once:

<!-- sample setup
import { createAgUiClient } from '@intentflow/react'
import { placeOrderFlow } from './flows.ts'
-->

```ts
const client = createAgUiClient({ url: '/agent', flows: [placeOrderFlow] })
```

The client then runs the Flow's machine over the server's last snapshot. The server's answer replaces the
prediction, and an error undoes it. An event that the shown state does not accept is refused without a
request.

**Definitions must be pure.** Guards, `assign` actions and the context factory run in the browser as well as
on the server, more than once for the same event. They may use only the context and the event: no clock, no
random values, no requests. The definitions, and all they import, are part of the browser bundle.

## Testing

`@intentflow/react/testing` runs a Flow in memory, with handlers in place of the server's:

<!-- sample setup
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { placeOrderFlow } from './flows.ts'
declare function PlaceOrder(): React.ReactNode
-->

```tsx
import { FlowTestProvider } from '@intentflow/react/testing'

test('shows the order number', async () => {
  render(
    <FlowTestProvider
      flow={placeOrderFlow}
      props={{ drink: 'Latte', paymentMethods: [{ id: 'visa', label: 'Visa' }] }}
      handlers={{ CONFIRM: () => ({ event: { type: 'SUCCESS', orderId: 'A7' } }) }}
    >
      <PlaceOrder />
    </FlowTestProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Place Order' }))
  expect(await screen.findByText('Order A7 is on its way.')).toBeDefined()
})
```

A handler gets `{ event, props, context, state }` and answers like a server handler, with `event`, `props`
or both. One that throws, or answers what a server would refuse, puts the Flow back where it was. `state={{ value: 'failed', context: { ... } }}`
starts the Flow somewhere else than at the beginning.

Like the client, a test does not predict by default: a press shows its result a moment later, so wait for it
with `findBy`, and a second press reaches the "server", which refuses it. If your app passes this Flow in
`flows`, pass `predict` to `FlowTestProvider` or `createTestClient` to test what your users will see.

For a test that reads or drives the client, create it first and pass it as `client`. `raise` sends an
internal event, as the server does when a child Flow ends:

<!-- sample setup
import { createTestClient } from '@intentflow/react/testing'
import { placeOrderFlow } from './flows.ts'
const props = { drink: 'Latte', paymentMethods: [{ id: 'visa', label: 'Visa' }] }
-->

```ts
const client = createTestClient({ flow: placeOrderFlow, props })
await client.send(client.instanceId, 'CONFIRM')
await client.raise({ type: 'FAILURE', message: 'Card declined' })
client.getState().flows[0]?.state // 'failed'
```
