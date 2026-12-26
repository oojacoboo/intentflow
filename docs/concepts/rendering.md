---
description: How your React components render a Flow of IntentFlow. The hooks they read it with, display modes, errors, and the conversation around them.
---

# Rendering

A Flow is rendered by a React component that you write. The server sends a snapshot, the client finds the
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
| `useFlowError()` | The last error of this Flow, until something the user does later is answered |
| `useFlow()` | `title`, `displayMode`, `dismissable`, `dismiss()`, `followUp`, `invokeFollowUp()` |
| `useRenderContext()` | `platform`, `displayMode`, and `interactive`, which is false in static HTML |
| `useIntentFlow()` | The whole conversation. The only one that works outside a Flow |

The type argument is the Flow's definition. With it, a misspelt state or event is a type error.

`dispatch` returns a promise that never rejects. It is `true` when the server has applied the event and its
handler didn't fail:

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

`app.tsx` connects the client to the server, and says which component renders which Flow:

```tsx [app.tsx]
import { createAgUiClient, createClientRegistry, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { CancelOrder } from './cancel-order.tsx'

const client = createAgUiClient({ url: '/agent' })
const registry = createClientRegistry({ 'order.cancel': CancelOrder })

export function App() {
  return (
    <IntentFlowProvider client={client} registry={registry}>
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
these props:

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
          <FlowRenderer key={message.id} instanceId={message.instanceId} />
        ) : (
          <p key={message.id}>{message.text}</p>
        ),
      )}
      {clarification?.options?.map(({ label, intentId, entities, text }) => (
        <button
          key={label}
          onClick={() => void (intentId ? invoke(intentId, entities) : prompt(text ?? label))}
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
messages. `FlowHost` then only draws the others. The question of a `clarification` is among the messages
already; only its options are missing.

With an [agent](../guides/agents.md#what-the-user-sees) on the server, a text grows while the model writes, and
`toolCalls` lists what the agent does: the `name` of each tool, its `input`, its `status` and its `result`. A user who
waits likes to see that something happens, but no Flow depends on it.

`isAnswering` is true while a prompt is being answered, and `stop()` ends that answer. Nobody has to wait for it: a click in a
Flow is sent at once. `status` is `'running'` during any request, a click included, so use `isAnswering` for the
chat's own buttons.

A conversation isn't required. A page with a button that calls `invoke('order.place')` and a `FlowHost` uses
the same Flows without any text.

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
| An MCP host with MCP Apps | The same component, in a frame inside the host | Tested with a small host page of our own. Not tried in Claude or ChatGPT |
| An MCP host without them | No component: the model reads the Flow as text | Tested with the official SDK |
| Static HTML | `renderToString`, with `interactive` false | Tested |
| React Native | The same component with the primitives of `@intentflow/ui`, or your own | Experimental. Never run on a device |

`useRenderContext` tells a component where it is, when it has to know:

```tsx
import { useRenderContext } from '@intentflow/react'

export function PrintReceipt() {
  const { platform } = useRenderContext()
  return platform === 'web' ? <button onClick={() => print()}>Print Receipt</button> : null
}
```

In an MCP host, `mountFlowView` from `@intentflow/mcp/view` renders your registry, and a click goes through
the host to your server, where the same checks and handlers run. See [MCP
Integration](../guides/mcp-integration.md), and [React Native and Native
Apps](../guides/react-native-and-native-apps.md) for a client that isn't in a browser.

The original design rendered HTML on the server for MCP hosts, from a second set of components. That is gone:
the same component runs in the host.
