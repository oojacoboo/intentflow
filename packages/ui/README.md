# @intentflow/ui

UI primitives, a theme and the Flow container for IntentFlow components. The primitives render plain
semantic HTML, need nothing but React 19, and work without any setup: with no `ThemeProvider` they
use the default theme. An experimental entry [draws them in React Native](#react-native-experimental).

The packages are not on npm yet. [Getting Started](https://github.com/oojacoboo/intentflow/blob/main/docs/getting-started.md#1-install-the-packages)
shows how to pack them from the repo and install the files. Once they are published, this will do:

```
npm install @intentflow/ui react react-dom
```

Style props are a flat whitelist. A value is a token (`padding="$4"`), a number of pixels
(`padding={12}`), a percentage (`width="50%"`) or a hex, `rgb()` or `hsl()` color. A mistyped token
fails type-checking, and there is no `style` prop. Forms that only CSS has, such as `calc()`, `rem`
and `var()`, are left out so that a component can also run on React Native; a theme's color and font
tokens may use them.

A value that holds more than one CSS value (a `;`, a brace, a backslash, a comment) or a `url()`
throws, so a color or size taken from data cannot add styles of its own.

<!-- sample setup
interface ReviewOrderProps {
  total: string
  onConfirm: () => void
  onCancel: () => void
}
-->

```tsx
import { Button, Card, Text, XStack, YStack } from '@intentflow/ui'

export function ReviewOrder({ total, onConfirm, onCancel }: ReviewOrderProps) {
  return (
    <YStack padding="$4" gap="$3">
      <Text variant="heading">Review Order</Text>
      <Card variant="subtle">
        <XStack justifyContent="space-between">
          <Text>Total</Text>
          <Text variant="bold">{total}</Text>
        </XStack>
      </Card>
      <XStack gap="$2" justifyContent="flex-end">
        <Button variant="secondary" onPress={onCancel}>Cancel</Button>
        <Button onPress={onConfirm}>Place Order</Button>
      </XStack>
    </YStack>
  )
}
```

## Primitives

| Primitive | Purpose |
|---|---|
| `Stack`, `XStack`, `YStack` | Lay children out in a row or a column |
| `Text` | A block of text, inline inside another `Text`, in a variant: `body`, `heading`, `label`, `caption`, `bold` |
| `Button` | An action: `primary`, `secondary`, `destructive`, `ghost`; takes `onPress`, `disabled`, `loading`. Use `loading` while an action runs: it blocks presses but keeps keyboard focus. Use `selected` for one of several choices |
| `Card` | A bordered group: `default`, `subtle`, `highlight`, `success`, `error` |
| `Input` | A text field with its label and error message |
| `Separator` | A line between groups |
| `Spinner` | Progress, announced as "Loading" unless `accessibilityLabel` says otherwise |
| `List` | A list from `items`; `renderItem` draws the ones React cannot render as they are |
| `Table` | Rows and columns with real header cells |
| `Link` | An anchor; one that opens a new tab gets a safe `rel` |
| `FlowContainer` | Presents a Flow `inline`, or over the page as a `modal`, `sheet` or `fullscreen` |
| `OverlayHost` | For React Native: goes around `FlowHost` so that [overlays keep their state](#overlayhost). On the web it does nothing |
| `ThemeProvider` | Applies a theme to its subtree |
| `Platform` | `Platform.OS`: `'web'`, `'ios'` or `'android'` |

All of the visual ones take `accessibilityLabel`, `accessibilityRole`, `accessibilityHint` and
`testID`, except `FlowContainer`, which takes only `accessibilityLabel`.

## Theme

`createTheme` replaces or adds tokens and keeps the rest of the default theme. Register the theme's
type once to have your own token names accepted and autocompleted.

```tsx
import { createTheme, Stack, ThemeProvider } from '@intentflow/ui'

const theme = createTheme({
  colors: { primary: '#7c3aed', brand: '#0d9488' },
  spacing: { huge: 64 },
})

declare module '@intentflow/ui' {
  interface Register {
    theme: typeof theme
  }
}

export function App() {
  return (
    <ThemeProvider theme={theme}>
      <Stack padding="$huge" backgroundColor="$brand" />
    </ThemeProvider>
  )
}
```

| Scale | Used by | Default tokens |
|---|---|---|
| `colors` | `color`, `backgroundColor`, `borderColor` | `primary`, `onPrimary`, `secondary`, `background`, `surface`, `text`, `textMuted`, `border`, `error`, `onError`, `success` |
| `spacing` | padding, margin, `gap`, sizes | `0` to `8` (4 pixel steps), `xs` 4, `sm` 8, `md` 16, `lg` 24, `xl` 32 |
| `radii` | `borderRadius` | `sm`, `md`, `lg`, `full` |
| `fontSizes` | `fontSize` | `1` to `8`, `xs` to `xl` |
| `fonts` | `fontFamily` | `body`, `heading`, `mono` |

Providers nest; an inner theme replaces the outer one whole rather than merging with it. Tokens
reach the browser as CSS custom properties named `--if-<scale>-<token>`, such as
`--if-colors-primary`.

`createTheme`, `defaultTheme` and `Platform` can be used in a React Server Component. Only the
primitives that need the browser are client components.

To follow the colors of a host page, point a token at its custom property:
`createTheme({ colors: { text: 'var(--host-text)' } })`.

React puts one `<style>` tag in the document for the default tokens and for hover and focus. A
Content Security Policy has to allow it, as it does the inline styles of server-rendered markup.

## FlowContainer

Pass it to `FlowHost` from `@intentflow/react`:

<!-- sample setup
import { FlowHost } from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
-->

```tsx
<FlowHost container={FlowContainer} />
```

The overlays are native modal dialogs, so the page behind is inert and focus returns to where it was.
Safari gives no focus to a button that is pressed, so what opens an overlay has to take it: `Button`
does, and a button of your own can call `focus()` on itself in `onClick`. In a submit button, do that only when
`event.detail` is above 0, which is a press with a pointer: Enter in a field clicks the submit button as well, and the
field should keep the focus.

A dismissable overlay can be left with Escape, a click on the backdrop, or its Close button. Each of
those calls `onDismiss` once, and the overlay stays until its owner stops rendering it. When
`onDismiss` returns a promise, the overlay does not ask again until it settles. An overlay is named
by the first `<Text variant="heading">` inside it, or by `accessibilityLabel`; give it one of the
two. Overlays stack in the order they were opened, with one inside another always above it.

### Your Own Look

An overlay can look like the rest of your application and keep its behavior.

**The Close button** is a component of yours. It gets the label, which is `closeLabel` or "Close", and a function
to call when it is pressed. Set it in a component around `FlowContainer`, and give that one to `FlowHost`. This works
in React Native too, with a button made of its parts.

<!-- sample setup
import { FlowHost, type FlowHostContainerProps } from '@intentflow/react'
-->

```tsx
import { type CloseButtonProps, FlowContainer } from '@intentflow/ui'

function CloseButton({ accessibilityLabel, onPress }: CloseButtonProps) {
  return <button type="button" className="close" aria-label={accessibilityLabel} onClick={onPress} />
}

function ShopOverlay(props: FlowHostContainerProps) {
  return <FlowContainer {...props} closeButton={CloseButton} />
}

export const overlays = <FlowHost container={ShopOverlay} />
```

It is left out when the Flow is not dismissable, or is a child that has ended and waits for its parent. Define the components
outside of any other, as here: one that is made again on each render loses its state, and the keyboard focus on the button.

**Everything else** is plain CSS, on the web only. These class names are part of the package's API:

| Selector | What it is | What the kit's style sheet sets |
|---|---|---|
| `.if-dialog` | The `<dialog>` of any overlay. It scrolls when the content is taller | `background-color`, `border`, `color`, `display`, `flex-direction`, `font-family`, `overflow`, `overscroll-behavior`, `padding` |
| `.if-dialog::backdrop` | What covers the page behind it | `background` |
| `.if-dialog-modal` | The same `<dialog>`, for the mode `modal` | `border-radius`, `margin`, `max-height`, `max-width`, `width` |
| `.if-dialog-sheet` | For the mode `sheet`: from the bottom, and at the side from 40rem wide, where it has no corners | `border-radius`, `height`, `margin`, `max-height`, `max-width`, `width` |
| `.if-dialog-fullscreen` | For the mode `fullscreen` | `height`, `margin`, `max-height`, `max-width`, `width` |
| `.if-dialog-panel` | The one child of the `<dialog>`, a column: the place of the Close button, then the Flow's component | `display`, `flex`, `flex-direction`, `gap`, `padding`, `padding-bottom` |
| `.if-dialog-close` | The place of the Close button, first in the panel. It stays in sight when the overlay scrolls | `align-self`, `background-color`, `border-radius`, `margin`, `position`, `top`, `z-index` |

```css
.if-dialog {
  background: #fdf6e3;
}

.if-dialog-modal {
  border-radius: 0;
}

.if-dialog::backdrop {
  background: rgb(60 30 0 / 0.6);
}
```

- One class name is enough to win from the kit, whose style sheet React puts first in the `<head>`. Only a style sheet
  that React places by its `precedence` can come before it. In one of those, name the element too: `dialog.if-dialog`.
- Set `display` on `.if-dialog[open]`. On the class alone it wins as well, but it also shows a dialog that is not open
  yet, as in server-rendered markup.
- The colors, corners, spacing and font come from the theme until you set them, so without the kit's primitives you need
  no `ThemeProvider`.
- The panel has to cover the `<dialog>`, because a press on the `<dialog>` itself is one on the backdrop. Put
  space around the content in the panel, not as `padding` of the `<dialog>`.
- The dialog and the panel have `box-sizing: border-box` and no border or minimum width. Other class names that start
  with `if-` are not part of the API and may change.

## React Native (Experimental)

The same import gives a React Native app its own implementation of every primitive: `View`, `Text`,
`Pressable`, `TextInput` and `Modal` in place of HTML. The names, props and tokens are the same, so a Flow
component that uses only these primitives needs no change. There is nothing to configure: Metro picks the
entry by the package's `react-native` export condition, which Metro reads by default since React Native
0.79. A web build never loads it, and `react-native` is an optional peer dependency.

<!-- sample setup
import { type ClientRegistry, type FlowClient, type FlowErrorFallbackProps, FlowHost, IntentFlowProvider } from '@intentflow/react'
import type { ComponentType } from 'react'
declare const client: FlowClient
declare const registry: ClientRegistry
declare const OrderFailed: ComponentType<FlowErrorFallbackProps>
declare const NotSupported: ComponentType
-->

```tsx
import { createTheme, FlowContainer, OverlayHost, ThemeProvider } from '@intentflow/ui'

const theme = createTheme({ colors: { primary: '#7c3aed' } })

export function App() {
  return (
    <ThemeProvider theme={theme}>
      <IntentFlowProvider
        client={client}
        registry={registry}
        platform="native"
        fallbacks={{ error: OrderFailed, unknown: NotSupported }}
      >
        <OverlayHost>
          <FlowHost container={FlowContainer} />
        </OverlayHost>
      </IntentFlowProvider>
    </ThemeProvider>
  )
}
```

The README of `@intentflow/react` has the client for a native app.

### OverlayHost

iOS does not show two modals side by side, so an overlay opened over another is drawn inside the lower one.
Without `OverlayHost` the upper one starts over when the lower one closes: what the user typed and all other
component state is lost. `OverlayHost` stays mounted under both, and each keeps its state whatever closes
first. Put it directly around `FlowHost`, inside the providers your Flows read.

It also takes the insets of the screen. React Native's own `SafeAreaView` handles only iOS, so on Android, and
to avoid that deprecated component on iOS, pass the ones of `react-native-safe-area-context`, which is not a
dependency of this package:

```tsx ignore
<OverlayHost insets={useSafeAreaInsets()}>
  <FlowHost container={FlowContainer} />
</OverlayHost>
```

### What Differs

- A string directly in a `Stack`, `Card`, `Button`, `List`, `Table` or `FlowContainer` is put in a `Text`,
  because React Native throws on it. A string that a fragment or another component returns is not.
- `modal`, `sheet` and `fullscreen` are React Native modals. Android's back button does what Escape does on
  the web.
- `closeButton` works as on the web, and gets a component made of React Native's parts. The class names do not exist:
  an overlay takes its colors, corners and spacing from the theme, and the rest of its look is fixed. The Close button
  is above what scrolls, on the right.
- An overlay directly inside an `OverlayHost` is drawn there; any other one that opens over an overlay is drawn
  in the lower one. It then reads React contexts from where it is drawn, and an error boundary or a `Suspense`
  around the `FlowContainer` does not catch what happens in it. Put those inside the `FlowContainer`, as
  `FlowHost` does with its own.
- A color has to be one React Native can draw, and throws otherwise. These forms work on both platforms: hex,
  `rgb(1 2 3)`, `rgb(1 2 3 / 0.5)`, `hsl(210 50% 50%)`, `hsla(210 50% 50% / 0.5)`, and the same with commas.
  A percentage in `rgb()` or as the alpha, a unit such as `210deg`, and an alpha in `hsl()` do not.
- A color or font token with a value only CSS has, such as `var(--host-text)`, throws when it is used, and so
  does a token the theme does not have. Of a font list the first family is used, which the app has to load;
  `system-ui`, `serif` and `ui-monospace` stand for the platform's own.
- A column that is too full overflows, as on the web, but a screen does not scroll by itself: put it in a
  `ScrollView`. The overlays have one. What is in a row shrinks to fit.
- React Native has no live regions on iOS, so when an element with `accessibilityRole="alert"` appears, its
  label or its text is announced. Text that a component inside it renders is not found; give such an alert an
  `accessibilityLabel`. The label of an overlay is announced when it opens.
- `Table` gives its columns equal widths. `Link` opens its address with `Linking`, so it has to be a full one.

### What Was Run

In the container, with React Native 0.88.2 and React 19.3.1: the type checks, the build, and a Vitest suite
on React Native's own JavaScript with the native side replaced (`vitest-native`, set to iOS). The suite
covers each primitive, the theme, the overlays, and one component that is also tested on the web.

The [coffee shop in React Native](https://github.com/oojacoboo/intentflow/blob/main/examples/coffee-shop-native/README.md)
uses the overlays, `OverlayHost`, the theme and `Link`, and `Card`, `Text`, `YStack`, `Button` and `Spinner` in its fallbacks.
Its tests run them the same way, and Metro bundles it for iOS and Android.

The coffee shop's sheet ran in the iPhone simulator on December 26, 2026, and its modal ran there the day before, with an
earlier version. This entry has not run on a device, in an emulator, or on Android. The keyboard, VoiceOver and TalkBack
are therefore untested, and so are layout, fonts and the safe area outside that simulator: what this page says about them
comes from React Native's source and from tests of what is handed to the native side.

### Known Gaps

- Without `insets`, overlays stay clear of the notch and the home indicator with React Native's `SafeAreaView`.
  It works on iOS only, so on an Android app that draws edge to edge the last button of a sheet can be under
  the navigation bar, and the Close button of a fullscreen overlay under the status bar. It is also deprecated:
  React Native logs a warning the first time an overlay opens, and will remove it. The peer range therefore
  ends before 0.90; 0.89.1 still has it.
- On iOS a modal or a sheet moves above the keyboard. A field low in a long one may still be out of sight until
  the user scrolls. On Android nothing is adjusted beyond what the system does, which may be nothing in an app
  that draws edge to edge.
- iOS does not present a modal while another is going away, so an overlay that opens just after another one
  closed may not appear, and two that close together may not both go. In an `OverlayHost`, one that replaces
  the only open one in the same render takes over its modal, which avoids this.
- An overlay that a Flow component draws itself still starts over when an overlay below it closes.
- An overlay is named by `accessibilityLabel` only, not by its first heading. `FlowHost` passes the title.
- A label on an overlay, `Stack`, `Card`, `List` or `Table` does not turn it into one element for a screen
  reader, so VoiceOver does not read it there. Table cells are read without their headers.
- A sheet comes from the bottom on every screen size, and cannot be dragged away.
