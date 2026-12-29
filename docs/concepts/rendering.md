---
description: How your React components render a Flow of IntentFlow. The hooks they read it with, display modes, errors, and the conversation around them.
---

# Rendering

A Flow is rendered by a React component that you write. The client runs the Flow, the page finds the
component for its `intentId`, and the component reads the Flow through hooks. `cancel-order.tsx`, for example:

<!-- sample file definition.ts
export { cancelOrderFlow } from 'repo/examples/coffee-shop/flows/order/cancel/definition.ts'
export type { CancelOrderFlow } from 'repo/examples/coffee-shop/flows/order/cancel/definition.ts'
-->

```tsx [cancel-order.tsx]
import { useFlowDispatch, useFlowError, useFlowProps, useFlowState } from '@intentflow/react'
import type { CancelOrderFlow } from './definition.ts'

export function CancelOrder() {
  const { order } = useFlowProps<CancelOrderFlow>()
  const { context, matches, can, hasTag } = useFlowState<CancelOrderFlow>()
  const dispatch = useFlowDispatch<CancelOrderFlow>()
  const error = useFlowError()

  if (matches('cancelled')) return <p>Order {order.id} is cancelled.</p>
  if (matches('refused')) return <p role="alert">{context.refusal}</p>
  if (matches('kept')) return null
  return (
    <section aria-busy={hasTag('busy')}>
      <h2>Cancel Order {order.id}?</h2>
      {error && <p role="alert">{error.message}</p>}
      <button disabled={!can('KEEP')} onClick={() => void dispatch('KEEP')}>
        Keep Order
      </button>
      <button disabled={!can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Cancel Order
      </button>
    </section>
  )
}
```

The component takes no props, and keeps no state that matters. It shows the state it is given and sends
events. Everything else is ordinary React: your design system, your styles, your own hooks.

A model has no part in this. It can't send markup, choose a component or change what one shows.

## The Hooks

| Hook | Gives |
| --- | --- |
| `useFlowProps<Flow>()` | The props that your hydrator made |
| `useFlowState<Flow>()` | `value`, `context`, `status`, `output`, `tags`, `events`, `pending`, and `matches()`, `can()`, `hasTag()` |
| `useFlowDispatch<Flow>()` | A function that sends an event, as `'CONFIRM'` or `{ type: 'SELECT_PAYMENT', id }` |
| `useFlowError()` | The last error of this Flow, until its next event |
| `useFlow()` | `title`, `displayMode`, `dismissable`, `dismiss()`, `followUp`, `invokeFollowUp()` |
| `useRenderContext()` | `platform`, `displayMode`, and `interactive`, which is false in static HTML |
| `useIntentFlow()` | The whole conversation |
| `useCollapsedFlows()` | Which Flows of the conversation [are collapsed](#collapsing-older-flows) |

The last two also work outside a Flow. The others don't.

The type argument is the Flow's definition. With it, a misspelt state or event is a type error.

`dispatch` returns a promise that never rejects. It is `true` when the Flow took the event and its handler didn't fail:

<!-- sample setup
import { useFlowDispatch } from '@intentflow/react'
import type { CancelOrderFlow } from './definition.ts'
-->

```tsx
export function CancelButton({ onCancelled }: { onCancelled: () => void }) {
  const dispatch = useFlowDispatch<CancelOrderFlow>()
  return (
    <button
      onClick={async () => {
        if (await dispatch('CONFIRM')) onCancelled()
      }}
    >
      Cancel Order
    </button>
  )
}
```

`true` doesn't mean that the answer was yes. An order that couldn't be cancelled any more is in the state
`refused`, and that is for the component to show.

## The Provider and the Host

`app.tsx` gives the client to the components, and says which one renders which Flow. The client, which holds the open
Flows, comes from [`createFlowClient`](registry.md#the-flows):

<!-- sample file client.ts
import type { FlowClient } from '@intentflow/react'
export declare const client: FlowClient
-->

```tsx [app.tsx]
import { createClientRegistry, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { CancelOrder } from './cancel-order.tsx'
import { client } from './client.ts'

const components = createClientRegistry({ 'order.cancel': CancelOrder })

export function App() {
  return (
    <IntentFlowProvider client={client} registry={components}>
      <FlowHost container={FlowContainer} />
    </IntentFlowProvider>
  )
}
```

`FlowHost` renders every open Flow. Each component is behind an error boundary and a `Suspense`, so one that
throws doesn't take the page with it: a notice with a retry takes its place. `lazy` components work, and a
Flow without a component is shown as a notice with its title. To show something else, give the provider
`fallbacks` with a component for `error`, `unknown` or `loading`.

To hear of a component that failed, give React's `createRoot` an `onCaughtError`: it gets every error that a boundary
caught, those of Flows included. The component in `fallbacks.error` gets the `error` as well, to show something else for it.

## Display Modes

A Flow says how it wants to appear:

| Mode | Where it appears | Good for |
| --- | --- | --- |
| `inline` | Among the messages, or wherever `FlowHost` is | Most Flows. The default |
| `modal` | Over the page, in the middle | A question that needs an answer, such as `order.cancel` |
| `sheet` | Over the page, from an edge: the bottom on a phone, the side on a wide screen | A choice within another Flow, such as the menu for an order |
| `fullscreen` | Over the whole page | Long forms and wizards |

`displayMode` in the definition is the default. A client can ask for another when it opens a Flow, and a
parent when it opens a child.

IntentFlow tracks the mode, and the `container` you give to `FlowHost` draws it. `FlowContainer` from
`@intentflow/ui` uses the browser's own modal dialogs, with focus, Escape and a click on the backdrop taken
care of. What an overlay looks like is yours: give it a Close button of your own, and style the rest with CSS, as
[its README](../../packages/ui/README.md#your-own-look) shows. The coffee shop does both.

Without a container, Flows are rendered one after the other in any mode. A container of your own is a component with
these props. `dismissable` is also `false` for a child Flow that has ended and
[waits for its parent](state-and-events.md#child-flows):

```tsx
import type { FlowHostContainerProps } from '@intentflow/react'

export function Panel({ displayMode, dismissable, onDismiss, accessibilityLabel, children }: FlowHostContainerProps) {
  return (
    <section className={`panel panel-${displayMode}`} aria-label={accessibilityLabel}>
      {dismissable && (
        <button type="button" onClick={() => void onDismiss()}>
          Close
        </button>
      )}
      {children}
    </section>
  )
}
```

## The Conversation

IntentFlow has no chat window. `useIntentFlow` gives you what one needs, and you draw it:

```tsx
import { FlowHost, FlowRenderer, useIntentFlow } from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'

export function Conversation() {
  const { messages, isAnswering, clarification, errors, prompt, invoke, stop } = useIntentFlow()
  return (
    <>
      {messages.map((message) =>
        message.role === 'flow' ? (
          <FlowRenderer key={message.instanceId} instanceId={message.instanceId} />
        ) : (
          <p key={message.id}>{message.text}</p>
        ),
      )}
      {clarification?.options?.map(({ label, intentId, entities, replaces, text }) => (
        <button
          key={label}
          onClick={() =>
            void (intentId ? invoke(intentId, entities, { replaces }) : prompt(text ?? label))
          }
        >
          {label}
        </button>
      ))}
      {isAnswering && (
        <button type="button" onClick={() => void stop()}>
          Stop
        </button>
      )}
      {errors[''] && <p role="alert">{errors[''].message}</p>}
      <FlowHost container={FlowContainer} filter={({ displayMode }) => displayMode !== 'inline'} />
    </>
  )
}
```

A message with the role `flow` marks the place where an inline Flow appeared, so it can stay between the
messages. `FlowHost` then only draws the others.

**Use the `instanceId` as the key of a Flow, not the `id` of the message.** When words change an open Flow, it [moves to
the end](state-and-events.md#where-a-change-shows), and its entry gets a new `id`, such as `flow_1#2`. With that as the key,
React would throw the component away, and what was typed in it with it.

The question of a `clarification` is among the messages already; only its options are missing. An option can name the open
Flow that it takes the place of, in `replaces`. Pass it on, or a second Flow opens beside the first.

With an [agent](../guides/agents.md#what-the-user-sees), a text grows while the model writes, and
`toolCalls` lists what the agent does: the `name` of each tool, its `input`, its `status` and its `result`. A user who
waits likes to see that something happens, but no Flow depends on it.

`isAnswering` is true while a prompt is being answered, and `stop()` ends that answer. Nobody has to wait for it: a click in a
Flow counts at once. `status` is `'running'` while a hydrator or a handler is at work too, so use `isAnswering` for the
chat's own buttons.

A conversation isn't required. A page with a button that calls `invoke('order.place')` and a `FlowHost` uses
the same Flows without any text.

## Collapsing Older Flows

Inline Flows stay in the conversation, so one with several of them gets long. `useCollapsedFlows` says which ones
are out of the way, by the [`collapseOn`](flows.md#when-a-flow-collapses) of each Flow and by what the user did by
hand. It draws nothing. The line that stands for a collapsed Flow, its strip, is yours to draw:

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
    const title = flows.find((flow) => flow.instanceId === instanceId)?.title
    return (
      <article key={instanceId}>
        {hasStrip(instanceId) && (
          <button type="button" aria-expanded={!isCollapsed(instanceId)} onClick={() => toggle(instanceId)}>
            {title}
          </button>
        )}
        <div hidden={isCollapsed(instanceId)}>
          <FlowRenderer instanceId={instanceId} />
        </div>
      </article>
    )
  })
}
```

- **Without the hook, nothing collapses.** The setting alone changes nothing on the page.
- **A collapsed Flow stays mounted.** Hide it, as `hidden` does here, or `display: 'none'` in React Native. If you leave it
  out, what the user typed in it is lost.
- **Call the hook once for each feed**, and pass its answers down. What the user did by hand is kept in that call, so
  two calls wouldn't agree.
- **Keep the strip once it is there.** `hasStrip` is true from the first time a Flow collapses, and from the start
  when the user's choice for it came from `initial`, until it is gone. The strip then stays above the open Flow, and nothing
  moves under a finger.

### Keeping the User's Choice

IntentFlow does not remember what is collapsed. On your own page the feed is yours. `useCollapsedFlows` works out what is
collapsed by the rules of the Flows. If a choice of the user should outlast a reload, keep it where you keep your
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

`initial` is read when the hook is first called. `onToggle` hears of a press on a strip and of nothing else. `onForget` is
called when a rule ends what the user chose: the Flow has moved to the end, a newer one collapses it, or an error has
opened it. Without it, a reload would bring the old choice back. Clear the entry where you clear the conversation.

In a host such as Claude or ChatGPT the feed belongs to the host. A card there closes or collapses itself when the host
lets the cards of one app hear each other. No host promises that; see [Older
Cards](../guides/mcp-integration.md#older-cards).

### What Collapses a Flow

The definition of the older Flow decides, with one of three values:

| `collapseOn` | It collapses when | For example |
| --- | --- | --- |
| `same-flow`, the default | A newer Flow of the same intent opens, or one about the same record | An order. The user works on the new one, or follows this one in its tracker, and the first becomes a line that says what is in it |
| `any-flow` | Any newer Flow opens | A long list of search results. It has served its purpose once something else opens |
| `never` | It doesn't | The current temperature, or the status of an order. It shows something that still goes on |

**The same Flow** means the same `intentId`, whatever it shows. Trackers of two orders are the same Flow, so the
second would collapse the first. A Flow with an [`instanceKey`](state-and-events.md#more-than-one-flow-at-a-time) that
tells different things apart mostly wants `never`.

**The same record** means that both Flows name it in the [`about`](state-and-events.md#flows-about-the-same-record) of their
definitions, whatever their intents. The tracker of an order collapses its receipt, and not the receipt of another order.

**Newer** means later in the conversation. A press in an older Flow doesn't make it newer. Words that change it do, because
they move it to the end: an order that was collapsed opens there, and collapses the one that was newer.

Only inline Flows count, finished ones included. An overlay collapses nothing, and neither does a child Flow, which
is a part of the Flow that opened it. Both never have a strip.

### What Opens It Again

- **The user.** `toggle` opens a collapsed Flow, or collapses an open one. That holds until a newer Flow opens that
  collapses this one by its setting, or until this one moves to the end.
- **The newer Flow is gone**, because the user closed it, for example. The older one opens as soon as the client's
  `status` is `'idle'`. Until then it stays collapsed, because the newer one may only be making way for its successor.
- **An error of this Flow**, the one that `useFlowError` returns. The Flow then stays open when the error is gone. A
  refusal that the Flow shows as a state, such as a declined payment, is no such error and opens nothing. Say it in the
  strip.

After a reload, the setting alone decides, unless you [keep the user's choice](#keeping-the-users-choice).

### Flows That You Keep Open

The setting is the same in every state of a Flow. To keep every receipt open, for example, ignore the hook for the
Flows that are done:

<!-- sample setup
import type { FlowSnapshot } from '@intentflow/core'
import type { useCollapsedFlows } from '@intentflow/react'
declare const flow: FlowSnapshot
declare const instanceId: string
declare const hasStrip: ReturnType<typeof useCollapsedFlows>['hasStrip']
declare const isCollapsed: ReturnType<typeof useCollapsedFlows>['isCollapsed']
-->

```tsx
const mayCollapse = flow.status !== 'done'
const showsStrip = mayCollapse && hasStrip(instanceId)
const isHidden = mayCollapse && isCollapsed(instanceId)
```

Ignore both answers or neither. With the strip still there, it would be a button that changes nothing.

### What the Strip Says

A collapsed Flow still counts as [seen by the user](../guides/agents.md#who-may-press-what) when they write a message, because
the client doesn't know what you draw. A model may act in it by the same rules as in an open one. So let the strip say what
a "yes, do it" would mean: what is in the order, what it costs, and that it isn't placed yet.

A strip stands in the feed for a long time, so take what can change from the record that the Flow is
[about](state-and-events.md#flows-about-the-same-record), and not from what the Flow remembers. In the coffee shop, "Order 1001
Was Placed" becomes "Order 1001 Was Cancelled" that way, although its Flow is long finished.

A client that holds only a part of the conversation, as a view in an MCP host does, passes the whole list to the hook as `feed`:
the `instanceId`, `intentId` and `about` of every inline Flow without a parent, oldest first.

## Primitives and Themes

`@intentflow/ui` has a small set of primitives: stacks, `Text`, `Button`, `Card`, `Input`, `List`, `Table` and
a few more. They render plain, accessible HTML and take their colors and sizes from a theme:

```tsx
import { Button, createTheme, Text, ThemeProvider, YStack } from '@intentflow/ui'

const theme = createTheme({ colors: { primary: '#1d4f7c' }, radii: { md: 10 } })

export function Confirmation({ onDone }: { onDone: () => void }) {
  return (
    <ThemeProvider theme={theme}>
      <YStack padding="$4" gap="$3">
        <Text variant="heading">Order 1001 Was Placed</Text>
        <Button onPress={onDone}>Done</Button>
      </YStack>
    </ThemeProvider>
  )
}
```

They are optional. If you have a design system, use it, and take only `FlowContainer` or nothing at all. The
[README of the package](../../packages/ui/README.md) lists the primitives and the tokens.

## Where a Component Can Run

| Place | How | State |
| --- | --- | --- |
| A web app | `@intentflow/react` | Tested in Chromium, Firefox and WebKit, on Linux. Not tried in Safari itself |
| An MCP host with MCP Apps | The same component, in a frame inside the host | Tested with a small host page of our own. In the Claude desktop app, an order was placed, tracked and cancelled in its cards |
| An MCP host without them | No component: the model reads the Flow as text | Tested with the official SDK |
| Static HTML | `renderToString`, with `interactive` false | Tested |
| React Native | The same component with the primitives of `@intentflow/ui`, or your own | Experimental. Run in the iPhone simulator, never on a device |

Nobody has listened to the example with a screen reader yet, in any of these places.

`useRenderContext` tells a component where it is, when it has to know:

```tsx
import { useRenderContext } from '@intentflow/react'

export function PrintReceipt() {
  const { platform } = useRenderContext()
  return platform === 'web' ? <button onClick={() => print()}>Print Receipt</button> : null
}
```

In an MCP host, `mountFlowView` from `@intentflow/mcp/view` renders the same components. The Flow runs there, in the card,
and a press with a handler goes through the host to your MCP server, which calls your API. See [MCP
Integration](../guides/mcp-integration.md), and [React Native and Native
Apps](../guides/react-native-and-native-apps.md) for a client that isn't in a browser.
