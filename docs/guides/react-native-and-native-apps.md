# React Native and Native Apps

There are three ways to put Flows into a mobile app. In all of them the app holds the Flows and calls your API, as a web page
does, and the definitions, the matching and the handlers are the same. What differs is who draws the screens.

| Route | You write | It costs |
|---|---|---|
| [A React Native app](#a-react-native-app) | React components, which can be the ones of your web app | An experimental package, and some setup |
| [React Native inside a Swift or Kotlin app](#react-native-inside-a-swift-or-kotlin-app) | The same, plus a native host for it | A second runtime and its build in your app |
| [A web view](#a-web-view) | Nothing new for the Flows | Screens that are web pages, and a bridge for all that is native |

The repo has an app that takes the first route: the [coffee shop in React
Native](../../examples/coffee-shop-native/README.md), for Expo Go. That app has run in the iPhone simulator and on no device, and
nobody has tried the other two routes. [What Was Tested](#what-was-tested) says how far each one got.

**There is no way in Swift or Kotlin alone.** A client runs the state machines of the Flows and calls your API, so one in
another language would need the machines, not only a screen for each state. There is no protocol to follow for that. An app
without React Native can of course use your API directly, as it does today.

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
draw the shop's own design in HTML and CSS, so the [app](../../examples/coffee-shop-native/README.md) has a second
component for each of those Flows. It shares their definitions.

### Connecting

The client needs some things that a browser has. React Native does not give you all of them:

- **An address and a credential for your API.** An app has no origin and usually no cookie, so the function that calls your
  API gets the full address and a token, which it reads for each call. The token belongs in the device's secure storage.
- **A `fetch` that streams and does not follow redirects**, when [an endpoint](agents.md) answers. React Native's own follows
  them, and would send the user's token along to wherever they lead. `agUiAgent` sends nothing there until you pass another
  `fetch` and declare with `fetchHonorsManualRedirect` that it returns a redirect instead. `expo/fetch` streams, and by its
  source in Expo SDK 58 it returns the redirect on iOS and on Android. Check any other one before you set the flag.
- **`crypto.getRandomValues`.** The client makes its ids with it, with or without a model. In an Expo app
  `expo-crypto` has it, but does not install it as a global: a file `random-values.ts` does that, below. Without
  Expo, the package `react-native-get-random-values` adds it when it is imported; Expo SDK 58 does not list that
  package among the ones it supports. Either way, import it before anything else.
- **`TextDecoder`,** to read the stream of an endpoint. Hermes has it in React Native 0.88, and earlier versions of Expo add it. With
  another version, check that `typeof TextDecoder` is `'function'`.
- **Newer functions of JavaScript that Hermes does not have**, such as `Array.prototype.toSorted` and `Array.fromAsync`.
  IntentFlow does not use them, and a check of this repo keeps them out. Definitions, hydrators and handlers that you share
  with a web page run on Hermes too, so do not call them there. `crypto.randomUUID` is missing in React Native as well.

```ts ignore [random-values.ts]
import { getRandomValues } from 'expo-crypto'

if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...globalThis.crypto, getRandomValues },
  })
}
```

```tsx ignore
import './random-values'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { agUiAgent, createFlowClient, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { FlowContainer, OverlayHost, ThemeProvider } from '@intentflow/ui'
import { fetch } from 'expo/fetch'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { fallbacks } from './fallbacks'
import { components } from './flows'
import { createShopRegistry } from './flows/registry'
import { getToken, userId } from './session'

const url = 'https://shop.example.com'

const client = createFlowClient({
  // Hydrators and handlers call your API with the token of this moment
  registry: createShopRegistry({ url, getToken }),
  agent: agUiAgent({
    url: `${url}/agent`,
    headers: async () => ({ authorization: `Bearer ${await getToken()}` }),
    // The answer of expo/fetch lacks parts of a Response that the client does not use
    fetch: (address, init) => fetch(address, init) as unknown as Promise<Response>,
    fetchHonorsManualRedirect: true,
  }),
  // The conversation and its Flows are there again at the next start
  storage: AsyncStorage,
  storageKey: `intentflow-${userId}`,
})

export function App() {
  return (
    <SafeAreaProvider>
      <Flows />
    </SafeAreaProvider>
  )
}

function Flows() {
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

These two samples are not compiled with the others. The app has the same in files that are:
[`random-values.ts`](../../examples/coffee-shop-native/random-values.ts),
[`index.ts`](../../examples/coffee-shop-native/index.ts), which imports it first,
[`connection.ts`](../../examples/coffee-shop-native/screen/connection.ts),
[`root.tsx`](../../examples/coffee-shop-native/screen/root.tsx) with the `SafeAreaProvider`, and
[`app.tsx`](../../examples/coffee-shop-native/screen/app.tsx), which draws inline Flows in the conversation itself.

Without a model, pass `matcher: keywordMatcher()` in place of the `agent`. The app then needs only your API.

`OverlayHost` lets an overlay keep its state when another one below it closes. With `insets` it also keeps
overlays clear of the system bars, which on Android nothing else does. `useSafeAreaInsets` works only below the
`SafeAreaProvider`, so the two cannot be in the same component.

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

`unknown` is for a Flow without a component in this app.

### What a Phone Changes

- **The Flows run in the version of the app that is installed**, which can be months old. Your API has to go on accepting what
  that version sends, and refuse what is no longer possible with a sentence for the user. A new Flow comes with an update of
  the app.
- **The system stops an app in the background.** With a `storage` the conversation is there again, its open Flows
  included. A press whose answer never came shows as an error, and the next press has the same idempotency key. The
  whole of it is in [After a Reload](../concepts/state-and-events.md#after-a-reload).
- **What the storage keeps is on the device**, as text: messages and what the Flows show.
  [Clear the client](../concepts/state-and-events.md#starting-over) when the user signs out, and put the user's id in the
  `storageKey`.
- **A Flow that shows something of your API gets old.** Flows
  [about the same record](../concepts/state-and-events.md#flows-about-the-same-record) keep each other up to date in an app as they
  do in a page, and `client.refresh` tells them of a push message. For the rest, give a Flow an event that reads it again, such as the `REFRESH` of the
  example's tracker, and send that when the app comes back to the front.

### Metro

Metro needs one setting. Without it `zod` leads to one build of Zod, `zod/mini` and `zod/v4/core` lead to another, and both
are in your app. The same happens to RxJS. This is a `metro.config.js` for Expo:

```js [metro.config.js]
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
config.resolver.unstable_resolveExportsFromPackageRoot = true

module.exports = config
```

It takes half a megabyte off the coffee shop's bundle for iOS. The app's own
[`metro.config.js`](../../examples/coffee-shop-native/metro.config.js) also fails the build when a second copy gets in.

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
halves: the app gives the React side the credential for your API, and the React side tells the app when a Flow asks for
something native. IntentFlow has no code for this, and nobody has tried it with IntentFlow.

## A Web View

Load your web app, or a page of it that holds only the conversation and the Flows, in a `WKWebView` or an Android
`WebView`. It is the web client, so it needs no native package and is updated with your site.

- **Sign-in** has to reach the page. A cookie on your own origin is the simplest; it goes with each call of your API.
- **The camera, sharing, biometrics and push** go through a bridge that you write. IntentFlow has no
  [platform actions](../reference/deferred.md).
- **It looks and scrolls like a web page.** The keyboard, the back gesture and offline screens need care.

The web client was tested in Chromium and in WebKit, the engine that `WKWebView` uses, both on Linux and also in the
size of a phone. It was not tried in Safari itself, nor in a web view of either system. Try this one on a device first.

## What Was Tested

| What | How far |
|---|---|
| `@intentflow/react` | Its source is checked for browser globals and `react-dom`. Its own tests run in jsdom. The tests of the [app](../../examples/coffee-shop-native/README.md#what-is-tested) run it on React Native's JavaScript in Node, against the shop's real API |
| The runtime, the keyword matcher and the texts of IntentFlow on Hermes | In the iPhone simulator, with the app in Expo Go: an order was opened, changed and placed in words, a question was answered, and an order was tracked and cancelled, and the conversation was [started over](../concepts/state-and-events.md#starting-over). Their source is also checked for functions that Hermes lacks |
| The setup under [Connecting](#connecting) | In the app's tests, in Node, with stand-ins for `expo/fetch`, `expo-crypto`, the safe area, the storage and the drawings. `index.ts`, which imports `random-values.ts` first, ran in the iPhone simulator with keywords, so without a model. That `expo/fetch` streams and returns a redirect was read in its source for iOS and Android, not run |
| The bundle | Metro bundles the app for iOS and Android with Expo SDK 58: from the packages as they are published, and from their source. Neither has `react-dom` or a module of Node in it |
| The React Native build of `@intentflow/ui` | Type-checked, and unit-tested with React Native 0.88's own JavaScript in Node, where the native side is replaced |
| Layout, gestures, keyboard and screen readers on iOS and Android | The app's screens were seen and pressed in the iPhone simulator. The keyboard on the screen, screen readers, a device and all of Android: never |
| React Native inside a native app | Never |
| The web client in a web view | Never |

Run the native tests with `make test package=ui` and `make test package=coffee-shop-native`, and Metro with
`make build`, which builds the packages first. The tests are in [`packages/ui/src/native`](../../packages/ui/src/native/) and
[`examples/coffee-shop-native`](../../examples/coffee-shop-native/).
