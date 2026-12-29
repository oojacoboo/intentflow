# @intentflow/react

The React side of [IntentFlow](https://github.com/oojacoboo/intentflow): a provider and hooks for a client that
holds the Flows of a conversation, a host that renders the component you registered for each of them, and an agent
that asks your model. It uses no DOM API, so the same entry works on the web, in React Native and in static
rendering.

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/react @intentflow/core @intentflow/ui react react-dom xstate zod
```

`@intentflow/ui` is optional: the example below takes the container that draws modals and sheets from it.

## A Page With Keywords

The page holds the Flows and calls your API. No server of IntentFlow is involved. `shop.ts` is your registry: the
Flows, how users ask for them, and the functions that call your API. The README of
[`@intentflow/core`](https://github.com/oojacoboo/intentflow/blob/main/packages/core/README.md) shows how to write
one.

A Flow component takes no props. It reads its Flow through the hooks, which are typed by the Flow's
definition; without the type argument they accept anything.

<!-- sample file shop.ts
export { shop, type PlaceOrderFlow } from 'repo/packages/react/src/shop.test.fixture.ts'
-->

```tsx
import { keywordMatcher } from '@intentflow/core/runtime'
import {
  createClientRegistry,
  createFlowClient,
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
import { Question } from './question.tsx'
import { shop, type PlaceOrderFlow } from './shop.ts'

function PlaceOrder() {
  const { drink, paymentMethods } = useFlowProps<PlaceOrderFlow>()
  const { context, matches, can, pending } = useFlowState<PlaceOrderFlow>()
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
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

const client = createFlowClient({ registry: shop, matcher: keywordMatcher() })
const components = createClientRegistry({ 'order.place': PlaceOrder })

function Chat() {
  const { messages, isAnswering, errors, prompt, stop } = useIntentFlow()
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
      <Question />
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
    <IntentFlowProvider client={client} registry={components}>
      <Chat />
      <FlowHost container={FlowContainer} />
    </IntentFlowProvider>
  )
}
```

`Question`, in `question.tsx`, shows the answers to a question. It is [below](#questions).

`FlowHost` renders the live Flows one after the other. The `container` gives each one its display mode;
`FlowContainer` from `@intentflow/ui` draws modals, sheets and fullscreen Flows, and any component with
the same props will do.

| Hook | Gives |
|---|---|
| `useIntentFlow()` | `flows`, `messages`, `toolCalls`, `status`, `clarification`, `errors`, `pending`, `isAnswering`, and `prompt`, `stop`, `invoke`, `dismiss`, `clear` |
| `useFlowProps()` | The props that the hydrator made |
| `useFlowState()` | `value`, `context`, `status`, `output`, `tags`, `events`, `pending`, `matches()`, `can()`, `hasTag()` |
| `useFlowDispatch()` | Sends an event. The promise is `true` when the Flow took it and its handler did not fail |
| `useFlowError()` | The Flow's last error, until its next event |
| `useFlow()` | `instanceId`, `title`, `displayMode`, `followUp`, `dismiss()`, `invokeFollowUp()` and the rest of the instance |
| `useRenderContext()` | `platform`, `displayMode`, and `interactive`, which is false in static HTML |
| `useCollapsedFlows()` | `isCollapsed()`, `hasStrip()` and `toggle()`, for a feed whose [older Flows collapse](#collapsing-older-flows) |

All but `useIntentFlow` and `useCollapsedFlows` work only inside a Flow.

An event without a handler changes the screen at once. One with a handler shows the machine's next state first, such
as `processing`, and then what the handler answers. `pending` is true while a handler of the Flow is at work.

## A Page With a Model

Give the client an `agent` in place of the `matcher`. `agUiAgent` asks an endpoint, and asks it again
each time the model has called a tool of the page. The endpoint holds your key and no Flows; `createAgentHandler` of
[`@intentflow/server`](https://github.com/oojacoboo/intentflow/blob/main/packages/server/README.md) makes one.

```ts
import { agUiAgent, createFlowClient } from '@intentflow/react'
import { shop } from './shop.ts'

export const client = createFlowClient({
  registry: shop,
  agent: agUiAgent({ url: '/agent' }),
})
```

One message can take several requests. The model asks for something to be done, such as opening a Flow. The page does
it, and asks again with the result, until the answer has no such call. It stops after a question, and after
`maxSteps` requests, which is 8 unless you say otherwise.

| Option | |
|---|---|
| `url` | The endpoint. Redirects are not followed |
| `headers` | An object, or a function that makes them for each request, such as with a token that expires |
| `fetch` | In place of the built-in one |
| `fetchHonorsManualRedirect` | Says that your `fetch` returns a redirect instead of following it, for [React Native](#react-native) |
| `agent` | An AG-UI agent of your own in place of the connection options above. Each request runs on a copy from its `clone()` |
| `maxSteps` | How often the endpoint may be asked for one message |

A request carries the last 100 things that were said, the new message with the calls and results that belong to it,
and the user's open Flows as they are when its turn begins. Set `includeFlowData: false` on the client to keep
their data out of it.

The endpoint can be any AG-UI agent that leaves the calls of the client's tools to the client. Its own tools run where
it is, and the page shows the calls. A tool that neither side has ends the answer with an error, and so does an id that
an earlier step had, because every message and every call needs one of its own. This was tested with
`createAgentHandler` and with scripted streams, not with another agent framework.

`toolCalls` has an entry for each call, for a line that says what goes on. Each has an `id`, the tool's `name`
(`order_place` for the Flow `order.place`), its `input`, a `status`, and the `result` once there is one. `messageId` is
the user's message that it was made for. The names are the model's, so show words of your own:

<!-- sample setup
import type { ReactNode } from 'react'
-->

```tsx
import { useIntentFlow } from '@intentflow/react'

const labels: Record<string, string> = { search_help: 'Searching the help pages' }

export function Activity(): ReactNode {
  const { toolCalls, isAnswering } = useIntentFlow()
  const call = toolCalls.findLast((candidate) => candidate.status === 'running')
  if (!isAnswering) return null
  return <p role="status">{(call && labels[call.name]) ?? 'Working on it'}…</p>
}
```

`isAnswering` is true until the whole answer is there. The user can go on in a Flow meanwhile, and another
`prompt` waits for its turn. `stop()` ends the answer that is being written: what was said stays, and what was done is
not undone. `clear()` is for a "New Chat" button. It leaves
[nothing of the conversation](../core/README.md#a-new-conversation), and the endpoint gets a new `threadId`. An AG-UI agent of
your own that you give to `agUiAgent` as `agent` starts with its own `threadId`, and does so again after a reload. When its
endpoint keeps things by the thread, give the agent another one once the client was cleared.

## Questions

When a message could mean several things, `clarification` holds the question and up to a few answers. Its words are in
`messages` too. An answer either opens a Flow or is sent as the user's next message. This is `question.tsx`:

```tsx [question.tsx]
import { useIntentFlow } from '@intentflow/react'

export function Question() {
  const { clarification, invoke, prompt } = useIntentFlow()
  return clarification?.options?.map(({ label, intentId, entities, replaces, text }) => (
    <button
      key={label}
      type="button"
      onClick={() =>
        // `replaces` names the open Flow that this answer takes the place of
        void (intentId ? invoke(intentId, entities, { replaces }) : prompt(text ?? label))
      }
    >
      {label}
    </button>
  ))
}
```

Pass `replaces` on. Without it, an answer that should take the place of an open Flow opens a second one beside it. The
question goes away as soon as the user does something else.

## The Feed

`messages` holds what was said, and an entry with `role: 'flow'` for each inline Flow. To show the Flows there, render
a `FlowRenderer` for those entries, and give `FlowHost` the others:
`filter={({ displayMode }) => displayMode !== 'inline'}`.

```tsx
import { FlowRenderer, useCollapsedFlows, useIntentFlow } from '@intentflow/react'
import { forgetChoice, keepChoice, readChoices } from './choices.ts'

export function Feed() {
  const { flows, messages } = useIntentFlow()
  const { isCollapsed, hasStrip, toggle } = useCollapsedFlows({
    initial: readChoices(),
    onToggle: keepChoice,
    onForget: forgetChoice,
  })
  return messages.map((message) => {
    if (message.role !== 'flow') return <p key={message.id}>{message.text}</p>
    const { instanceId } = message
    const flow = flows.find((candidate) => candidate.instanceId === instanceId)
    if (!flow) return null
    // A receipt stays as it is
    const mayCollapse = flow.status !== 'done'
    const showsStrip = mayCollapse && hasStrip(instanceId)
    const isHidden = mayCollapse && isCollapsed(instanceId)
    // Not message.id, which is a new one when the Flow moves to the end
    return (
      <article key={instanceId}>
        {showsStrip && (
          <button type="button" aria-expanded={!isHidden} onClick={() => toggle(instanceId)}>
            {flow.title}
          </button>
        )}
        <div hidden={isHidden}>
          <FlowRenderer instanceId={instanceId} />
        </div>
      </article>
    )
  })
}
```

**A Flow can move.** When words change an open Flow, it leaves its place and stands at the end, as the latest answer.
It is the same Flow, and its entry gets a new `id`, such as `flow_1#2`. **Use the `instanceId` as the key**, as above.
With `message.id`, React would throw the component away, and what was typed in it with it. A press changes a Flow where
it stands.

### Collapsing Older Flows

A conversation with several Flows gets long. `useCollapsedFlows` says which of them are out of the way. It draws
nothing: the line that stands for a collapsed Flow, its strip, is yours. Without the hook, nothing collapses.

`meta.collapseOn` in a Flow's definition says when it collapses:

| Value | It collapses when | For example |
|---|---|---|
| `same-flow` | A newer Flow of the same intent opens, or one about the same record. The default | An order: the new one is the one the user works on |
| `any-flow` | Any newer Flow opens | A long list of search results, once something else has opened |
| `never` | It does not | The status of an order |

- **The same Flow** means the same `intentId`, not the same content. A Flow whose `instanceKey` tells different
  things apart, such as a tracker for each order, mostly wants `never`, or the second collapses the first.
- **The same record** means that both Flows name it in the `about` of their definitions, whatever their intents. So the
  receipt of an order collapses when its tracker opens below it, and not for the tracker of another order. It counts from
  when the Flow has its record. The README of `@intentflow/core` shows `about`, with which a collapsed receipt also
  learns that its order was cancelled.
- **Newer** means later in the feed. Only inline Flows count. One with a `parentInstanceId` is a part of another Flow
  and neither collapses nor makes another collapse. The same goes for overlays.
- `toggle` is for a press on the strip. What the user chose holds until a newer Flow opens that collapses this one, or
  until this one moves to the end.
- When the newer Flow is gone, the older one opens again, as soon as `status` is `'idle'`.
- An error in `errors[instanceId]` opens the Flow, and it stays open when the error is gone. A refusal that the Flow
  shows as a state, such as a declined payment, is no such error and opens nothing, so say it in the strip.
- `hasStrip` is true from the first time a Flow collapses, and from the start when the user's choice for it came from
  `initial`. Keep the strip above the Flow when it is open, so that nothing moves under a finger.

**Hide a collapsed Flow and keep it mounted**, as `hidden` does above, or what was typed in it is lost. In React Native,
use the style `display: 'none'`.

**Call the hook once for each feed** and pass its answers down. What the user did by hand is kept in that call, so
two calls would not agree.

**To keep some Flows open**, ignore both answers for them, as the example does for a receipt. Ignoring only
`isCollapsed` would leave a strip that changes nothing.

A collapsed Flow still counts as seen by the user when they write, so a model may act in it as in an open one. The
strip should therefore say what a "yes, do it" would mean: what is in the order, what it costs, and that it is not
placed yet.

A client that holds only a part of the conversation, such as a view in an MCP host, passes the whole list as
`feed`: the `instanceId`, `intentId` and `about` of each inline Flow without a parent, oldest first. For a Flow that the
client holds itself, its own `about` counts.

### Keeping What the User Collapsed

IntentFlow does not remember what is collapsed. On your own page the feed is yours. `useCollapsedFlows` works out what
is collapsed by the rules of the Flows. If a choice of the user should outlast a reload, keep it where you keep your
conversation, with `initial`, `onToggle` and `onForget`. This is `choices.ts`, which the feed above imports:

```ts [choices.ts]
const key = 'collapsed-flows'

/** What the user opened or collapsed by hand, by instanceId */
export function readChoices(): Record<string, boolean> {
  return JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, boolean>
}

export function keepChoice(instanceId: string, isCollapsed: boolean): void {
  sessionStorage.setItem(key, JSON.stringify({ ...readChoices(), [instanceId]: isCollapsed }))
}

export function forgetChoice(instanceId: string): void {
  const { [instanceId]: _, ...others } = readChoices()
  sessionStorage.setItem(key, JSON.stringify(others))
}
```

`initial` is read once, when the hook is first called. `onToggle` is called for a press on a strip and for nothing
else, so what the rules collapse is never kept. `onForget` is called when a rule ends what the user chose: the Flow has
moved to the end, a newer one collapses it, or an error has opened it. Without it, a reload would bring the old choice
back. Clear the entry where you clear the conversation. Read it after
the page has mounted if your server renders the feed, because a server has no `sessionStorage`.

The conversation itself, with its Flows, outlasts a reload when the client has a `storage`; the README of
`@intentflow/core` shows it.

## Errors

No method of the client rejects. An error of one Flow is in `errors[instanceId]`, which is what
`useFlowError` reads. `errors['']` holds the ones that belong to no live Flow, such as a model that cannot be reached;
the next thing the user does clears it.

When a handler fails, the Flow goes back to how it was before the event, `useFlowError` has the reason, and the user
can press again. The second request has the same idempotency key, so your API can tell that it is the same one. An
event that the Flow cannot take now does nothing, and its promise is `false`.

A component that throws is replaced by a notice with a retry, and one the registry does not have by a
notice with the Flow's title; in development the console says which keys the registry has. A `React.lazy` component
whose import failed is imported again on retry. Pass `fallbacks={{ error, unknown, loading }}` to the provider to use
your own. A React Native app has to, because the built-in ones render HTML elements; with `platform="native"` they
render nothing.

## React Native

React Native's own `fetch` follows redirects, and would send the headers and the body along to wherever they
lead. `agUiAgent` sends nothing there until you pass a `fetch` that returns a redirect instead of following it, and
say so with `fetchHonorsManualRedirect`. It must also stream the response. In an Expo app, `expo/fetch` does
both, by its source in SDK 58.

The client also needs `crypto.getRandomValues` to make its ids, with or without a model, and React Native does not have
it. Install it before anything else is imported: with the package `react-native-get-random-values`, or in an Expo app
with a
[file that takes it from `expo-crypto`](https://github.com/oojacoboo/intentflow/blob/main/examples/coffee-shop-native/random-values.ts).
The stream is read with `TextDecoder`, which React Native 0.88 has, and not every version before it. This setup has
not been tried on a device yet:

```tsx ignore
import './random-values'
import { agUiAgent, createFlowClient, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { fetch } from 'expo/fetch'
import { NotSupported, OrderFailed, components } from './flows'
import { shop } from './shop'

const client = createFlowClient({
  registry: shop,
  agent: agUiAgent({
    url: 'https://example.com/agent',
    fetch: (url, init) => fetch(url, init) as unknown as Promise<Response>,
    fetchHonorsManualRedirect: true,
  }),
})

export function App() {
  return (
    <IntentFlowProvider
      client={client}
      registry={components}
      platform="native"
      fallbacks={{ error: OrderFailed, unknown: NotSupported }}
    >
      <FlowHost />
    </IntentFlowProvider>
  )
}
```

Do not set the flag with a `fetch` that follows redirects.

## Testing

`@intentflow/react/testing` runs one Flow with the client of an application, and with handlers of the test in place of
yours:

<!-- sample setup
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { placeOrderFlow } from './definition.ts'
declare function PlaceOrder(): React.ReactNode
-->
<!-- sample file definition.ts
export { placeOrderFlow } from 'repo/packages/react/src/shop.test.fixture.ts'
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

A handler gets `{ event, props, context, state }` and answers like one of yours, with `event`, `props`
or both. One that throws puts the Flow back where it was. So does one that answers what your Flow does not take, and the
console says what was wrong. `state={{ value: 'failed', context: { ... } }}` starts the Flow somewhere else than at the
beginning. A Flow whose `permissions` ask for a user needs a `session`, such as `{ userId: 'user-1' }`.

For a test that reads or drives the client, create it first and pass it as `client`. `raise` sends an
internal event, as the answer of a handler or the end of a child Flow does:

<!-- sample setup
import { createTestClient } from '@intentflow/react/testing'
import { placeOrderFlow } from './definition.ts'
const props = { drink: 'Latte', paymentMethods: [{ id: 'visa', label: 'Visa' }] }
-->

```ts
const client = createTestClient({ flow: placeOrderFlow, props })
await client.send(client.instanceId, 'CONFIRM')
await client.raise({ type: 'FAILURE', message: 'Card declined' })
client.getState().flows[0]?.state // 'failed'
```

A state that opens a child Flow has a stand-in for it in `flows`, after the Flow that you test.
`raise({ type: 'done.selected', output })` ends it, and `raise('done.dismissed')` closes it. One that has ended stays in
`flows` until your handler for that has answered.
