# React Native and Native Apps

There are four ways to put Flows into a mobile app. The server is the same for all of them, and so are the
definitions, the matching and the handlers. What differs is who draws the screens.

| Route | You write | It costs |
|---|---|---|
| [A React Native app](#a-react-native-app) | React components, which can be the ones of your web app | An experimental package, and some setup |
| [React Native inside a Swift or Kotlin app](#react-native-inside-a-swift-or-kotlin-app) | The same, plus a native host for it | A second runtime and its build in your app |
| [A web view](#a-web-view) | Nothing new for the Flows | Screens that are web pages, and a bridge for all that is native |
| [A client of your own](#a-client-of-your-own) | The client and each screen, in Swift or Kotlin | The most work, and two sets of screens |

None of the four has run on a device or in a simulator. [What Was Tested](#what-was-tested) says how far each
one got.

## A React Native App

A component that uses only the hooks of `@intentflow/react` and the primitives of `@intentflow/ui` has no HTML
in it, so there is nothing to port. This is a `cancel-order.tsx` for both:

<!-- sample file definition.ts
export type { CancelOrderFlow } from 'repo/examples/coffee-shop/flows/order/cancel/definition.ts'
-->

```tsx [cancel-order.tsx]
import { useFlowDispatch, useFlowProps, useFlowState } from '@intentflow/react'
import { Button, Text, XStack, YStack } from '@intentflow/ui'
import type { CancelOrderFlow } from './definition.ts'

export function CancelOrder() {
  const { order } = useFlowProps<CancelOrderFlow>()
  const { context, can, hasTag, matches } = useFlowState<CancelOrderFlow>()
  const dispatch = useFlowDispatch<CancelOrderFlow>()

  if (matches('cancelled')) return <Text variant="heading">Order {order.id} Is Cancelled</Text>
  if (matches('refused')) return <Text accessibilityRole="alert">{context.refusal}</Text>
  if (matches('kept')) return null
  return (
    <YStack gap="$4">
      <Text variant="heading">Cancel Order {order.id}?</Text>
      <XStack gap="$2" justifyContent="flex-end">
        <Button variant="secondary" disabled={!can('KEEP')} onPress={() => void dispatch('KEEP')}>
          Keep Order
        </Button>
        <Button
          variant="destructive"
          loading={hasTag('busy')}
          onPress={() => void dispatch('CONFIRM')}
        >
          Cancel Order
        </Button>
      </XStack>
    </YStack>
  )
}
```

The components in [`examples/coffee-shop/flows`](../../examples/coffee-shop/flows/) are not written this way. They
draw the shop's own design in HTML and CSS, so an app would need a second component for each of those Flows.

### Connecting

The client needs three things that a browser has and React Native does not give it:

- **A `fetch` that streams and does not follow redirects.** React Native's own follows them, and would send the
  user's token along to wherever they lead. AG-UI's client sends nothing there until you pass another `fetch`
  and declare with `fetchHonorsManualRedirect` that it returns a redirect instead. `expo/fetch` is meant to do
  both; check that yours does before you set the flag.
- **`crypto.getRandomValues`.** AG-UI's client makes its ids with it, and throws without it. The package
  `react-native-get-random-values` adds it. Import it before anything else.
- **`TextDecoder`,** to read the stream. Whether you have it depends on your versions of React Native and Expo.

```tsx ignore
import 'react-native-get-random-values'
import { createAgUiClient, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { FlowContainer, OverlayHost, ThemeProvider } from '@intentflow/ui'
import { fetch } from 'expo/fetch'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { fallbacks } from './fallbacks'
import { components } from './flows'
import { getToken } from './session'

const client = createAgUiClient({
  url: 'https://api.example.com/agent',
  fetch: async (url, init) =>
    fetch(url, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${await getToken()}` },
    }),
  fetchHonorsManualRedirect: true,
})

export function App() {
  return (
    <IntentFlowProvider
      client={client}
      registry={components}
      platform="native"
      fallbacks={fallbacks}
    >
      <ThemeProvider>
        <OverlayHost insets={useSafeAreaInsets()}>
          <FlowHost container={FlowContainer} />
        </OverlayHost>
      </ThemeProvider>
    </IntentFlowProvider>
  )
}
```

This sample is not compiled with the others, because Expo is not installed in this repo.

`OverlayHost` lets an overlay keep its state when another one below it closes. With `insets` it also keeps
overlays clear of the system bars, which on Android nothing else does. `useSafeAreaInsets` needs the
`SafeAreaProvider` of `react-native-safe-area-context` around the app.

Set `platform="native"`. The built-in fallbacks are HTML, which React Native cannot draw, so on `native` they
draw nothing and warn in development. Bring your own, here in `fallbacks.tsx`:

```tsx [fallbacks.tsx]
import { useFlow, type FlowErrorFallbackProps, type FlowFallbacks } from '@intentflow/react'
import { Button, Card, Spinner, Text } from '@intentflow/ui'

function FlowFailed({ retry }: FlowErrorFallbackProps) {
  const { title } = useFlow()
  return (
    <Card variant="error" accessibilityRole="alert">
      <Text>{title} could not be shown.</Text>
      <Button onPress={retry}>Try Again</Button>
    </Card>
  )
}

function FlowUnknown() {
  return <Text>Update the app to see this.</Text>
}

export const fallbacks: FlowFallbacks = {
  error: FlowFailed,
  unknown: FlowUnknown,
  loading: Spinner,
}
```

`unknown` matters more than on the web: a phone keeps an old version of the app long after the server has learned
new Flows. [Versions](../protocol/overview.md#versions) says what else to keep in mind for old clients.

Keep `client.threadId` in the device's storage and pass it as `threadId` at the next start. After a `sync`, the
user finds the same Flows. [Reloads and Sync](../protocol/transport.md#reloads-and-sync) has the details.

### The Primitives

`@intentflow/ui` has a second build for React Native, with the same names, props and types. Metro picks it by the
`react-native` export condition, which is on by default since React Native 0.79. **It is experimental**: it was
tested without a device.

These differ from the web:

| Primitive | On React Native |
|---|---|
| `FlowContainer` | A React Native `Modal` for `modal`, `sheet` and `fullscreen`. Android's back button asks to dismiss. It takes a `closeButton` of your own, and the rest of its look from the theme only |
| `accessibilityRole="alert"` | Announced through VoiceOver on iOS, with the label or the text passed to it, and as a live region on Android |
| `Link` | Opens the address with `Linking`, whatever the `target` |
| `Table` | Cells of equal width, since there is no table layout |
| `Input` | An `error` is also read out as the field's hint, since there is no invalid state |
| `fontFamily` | The first family of a CSS list; a generic one becomes the system's |
| Colors | Must be ones React Native can draw. `var(--brand)` in a theme and `rgb(0 0 0 / 50%)` throw |

React Native throws on text that is not inside a `Text`. The primitives wrap text that is their direct child, but
cannot reach text inside a fragment or returned by a component of yours. Use `Text`.

The package's README lists [what differs](../../packages/ui/README.md#what-differs) in full, and the
[known gaps](../../packages/ui/README.md#known-gaps).

You don't need this package. `FlowHost` takes any container, and a Flow component can use React Native's own
`View` and `Pressable`, or your design system. For a screen that differs on the phone, register another component
for the same `intentId` in the app's registry.

## React Native Inside a Swift or Kotlin App

If the app is native and only the Flows should not be, React Native can own one screen, or a part of one. React
Native's guide to
[integration with existing apps](https://reactnative.dev/docs/integration-with-existing-apps) covers the build.
Inside that screen, everything above applies unchanged.

What you take on is the JavaScript runtime and its size, React Native's upgrades, and a bridge between the two
halves: the app gives the React side the session, and the React side tells the app when a Flow asks for
something native. IntentFlow has no code for this, and nobody has tried it with IntentFlow.

## A Web View

Load your web app, or a page of it that holds only the conversation and the Flows, in a `WKWebView` or an Android
`WebView`. It is the web client, so it needs no native package and is updated with your site.

- **Sign-in** has to reach the page. A cookie on your own origin is the simplest;
  [`resolveSession`](deployment.md#sessions) reads it from the request.
- **The camera, sharing, biometrics and push** go through a bridge that you write. IntentFlow has no
  [platform actions](../reference/deferred.md).
- **It looks and scrolls like a web page.** The keyboard, the back gesture and offline screens need care.

The web client was tested in Chromium and in WebKit, the engine that `WKWebView` uses, both on Linux and also in the
size of a phone. It was not tried in Safari itself, nor in a web view of either system. Try this one on a device first.

## A Client of Your Own

There is no Swift or Kotlin package. The protocol is JSON over `POST` with server-sent events in the answer, and
small enough to write a client for:

1. [Writing a Client in Another Language](../protocol/overview.md#writing-a-client-in-another-language) lists what
   a client must do and what it can leave out, with a complete one that uses no library.
2. [Schemas for Other Languages](../protocol/messages.md#schemas-for-other-languages) shows how to get JSON
   Schemas, from which you can generate the types.
3. [Client Rules](../protocol/messages.md#client-rules) and
   [Security Rules for Implementers](../protocol/overview.md#security-rules-for-implementers) are the parts to
   check your client against.

You then draw a view for each `intentId`. It gets `props`, `context`, `state` and the list of `events` the server
will take, and sends one of those back, with the `revision` that was on the screen. Business rules stay on the server, so there are none to repeat in Swift.

Without the state machine in the client, a tap shows its result after one round trip, because
[prediction](../concepts/state-and-events.md#prediction) needs XState. Mark the Flow as busy until the run is
over.

## What Was Tested

| What | How far |
|---|---|
| `@intentflow/react` | Its source is checked for browser globals and `react-dom`. Tests run it in jsdom, not on React Native |
| The setup under [Connecting](#connecting) | Never run. The redirect refusal and the missing `crypto.getRandomValues` were reproduced in Node with the installed packages |
| The React Native build of `@intentflow/ui` | Type-checked, and unit-tested with React Native 0.88's own JavaScript in Node, where the native side is replaced |
| Layout, gestures, keyboard and screen readers on iOS and Android | Never |
| React Native inside a native app | Never |
| The web client in a web view | Never |
| A client in Swift or Kotlin | None exists |

Run the native tests with `make test package=ui`. They are in
[`packages/ui/src/native`](../../packages/ui/src/native/).
