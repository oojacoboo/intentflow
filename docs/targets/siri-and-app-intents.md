# Siri and App Intents

On an iPhone, somebody says a phrase with your app's name to Siri, an App Intent of your app runs, and the app opens on
the Flow. The App Intent is Swift that you write and ship in your own app. IntentFlow has no code for Siri: its part
starts when your JavaScript has the request.

| Part | Whose it is | Where |
|---|---|---|
| The intent, its phrases, its parameter and the values behind it | Yours | Swift, compiled into the app |
| Handing the request to JavaScript, once | Yours | Expo's package, or a link |
| Opening the Flow with data from your API, and taking the person through its steps | IntentFlow | `client.invoke`, in the app |
| The press that places the order | The person's | Your component |
| Whether the order is allowed | Your API's | As for every client |

What this page says about Apple's and Expo's software comes from their documentation as read on December 30, 2026, with
iOS 27.3 current. It changes with every release of iOS.

## What You Need

- **A React Native app with your Flows.** [React Native and Native Apps](../guides/react-native-and-native-apps.md#a-react-native-app)
  has the setup. It is experimental.
- **A build with native code of your own.** Expo Go cannot hold an App Intent, so the
  [coffee shop's app](../../examples/coffee-shop-native/README.md), which is made for Expo Go, cannot show this as it is.
- **A Mac with Xcode**, and in the end a build for the App Store.

## What Siri Understands

| Way | What somebody can say | Who gets it |
|---|---|---|
| App Shortcuts | A phrase that you compiled into the app, with the app's name and at most one parameter | Everybody, from iOS 16 |
| App schemas | Their own words, for the kinds of action that Apple has defined, such as mail, messages, calendar and photos. None is for ordering or shopping | Siri AI, for apps that fit one of those domains |
| Tool intents, `@AppIntent(.tool)` | Their own words, for an action of your own | A Developer Preview in iOS 27.3: builds run from Xcode and internal TestFlight testers. The system ignores it in an App Store build |

**App Shortcuts are the way for an app that takes orders.** Apple's pages leave one thing open: whether a phrase of an
App Shortcut always reaches a store app on an iPhone that has Siri AI switched on. Only a test on a device settles it.

Two things in Apple's pages on tool intents matter even if you only try them:

- Adding any tool intent to an app makes its App Shortcuts unavailable to Siri.
- Apple names placing an order and paying for it as an action that a person should start, and not as a tool. An intent
  that only opens the order is the right shape, and it is what a Flow needs anyway.

## Phrases

Apple's [rules for App Shortcuts](https://developer.apple.com/design/human-interface-guidelines/app-shortcuts):

- **Every phrase contains the app's name**, written as `\(.applicationName)`.
- **A phrase holds at most one parameter**, and its values are known ahead of time. Siri cannot take free text from the
  first sentence.
- **An app has at most 10 App Shortcuts and 1,000 phrases.** A phrase with a parameter counts once for each value.
- **Phrases are compiled.** A new phrase or a new intent is a new build of the app, and each language needs its own.
  Only the values of a parameter can change while the app runs.
- **A phrase with a parameter works once the app has run** and told the system the values. Declare one without a
  parameter too, which works from the installation on.

For the coffee shop, `Order \(\.$item) from \(.applicationName)` takes "Order a latte from Friendly Face". "A large latte"
is a size and a drink, and so two parameters. Either make one value of each pair, such as Large Latte, or take the
drink alone and leave the size to the order's screen. `order.place` takes both, because the size is optional in its
entities.

## The Intent

In an Expo app, Expo's own package [`expo-app-intents`](https://docs.expo.dev/versions/v58.0.0/sdk/app-intents/) carries
the request from Swift to JavaScript. It is in alpha, with breaking changes to expect, needs iOS 16.4 and a native
build, and is not in Expo Go. Its `init` command makes a folder for the Swift files and can write examples, one of them
a restaurant that takes an order:

```sh
npx expo install expo-app-intents
npx expo-app-intents init --examples restaurant
npx expo prebuild -p ios
npx expo run:ios
```

This `OrderItemIntent.swift` follows that example. It opens the app and hands over the name of the request and the item:

```swift
import AppIntents
internal import ExpoAppIntents

struct OrderItemIntent: AppIntent {
  static let title: LocalizedStringResource = "Start an Order"
  static let openAppWhenRun: Bool = true

  @Parameter(title: "Item", requestValueDialog: "What would you like?")
  var item: MenuItemEntity

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    await AppIntentDispatcher.shared.dispatch(
      name: "orderItem",
      params: ["itemId": .string(item.id)]
    )
    return .result(dialog: "Take a look, then place it.")
  }
}
```

`MenuItemEntity` and its query are the `DishEntity` and `DishQuery` of Expo's example under another name. The query
reads a catalog that your JavaScript publishes, so the menu comes from your API and not from the build. `openAppWhenRun`
is what Expo's example sets. By Apple's reference, `supportedModes` takes its place from iOS 26 on, so check which one
your lowest version of iOS needs. With Siri AI, the system may not show or speak the dialog.

## From the Request to the Flow

The app calls `invoke`, which
[opens a Flow without a message](../concepts/intents.md#opening-a-flow-without-a-message): no matcher and no model takes
part. Permissions and entities are checked, the hydrator reads your API, and the Flow opens at its first step. This is
`app-intents.ts`:

```ts [app-intents.ts]
import type { FlowClient } from '@intentflow/core/runtime'

/** What the Swift intent handed over */
interface Invocation {
  id: string
  name: string
  params?: Record<string, unknown>
}

const handled = new Set<string>()

/** Opens the Flow that a request from Siri names. It never sends an event */
export async function openFromSiri(client: FlowClient, { id, name, params }: Invocation) {
  if (handled.has(id)) return
  handled.add(id)
  if (name === 'orderItem' && typeof params?.itemId === 'string') {
    await client.invoke('order.place', { lines: [{ item: params.itemId }] })
  }
}
```

A component of the app publishes the menu and takes the requests, here in `siri-requests.tsx`:

```tsx ignore [siri-requests.tsx]
import * as AppIntents from 'expo-app-intents'
import { useEffect } from 'react'
import { openFromSiri } from './app-intents'
import { client } from './client'
import { menu } from './menu'

export function SiriRequests() {
  useEffect(() => {
    // The values that somebody can say for the parameter
    void AppIntents.setEntityCatalogAsync(
      'menuItem',
      menu.map(({ id, name }) => ({ id, title: name })),
    )
  }, [])

  AppIntents.useAppIntents(async (pendingIntents) => {
    for (const invocation of pendingIntents) {
      await openFromSiri(client, invocation)
      await AppIntents.removePendingInvocationAsync(invocation.id)
    }
  })
  return null
}
```

- **Expo delivers a request at least once.** It waits in a queue of the app until you remove it, also over a start of
  the app. If the app stops between the two lines of the loop, the same request comes again and the order would open a
  second time, so keep the handled ids in the app's storage when that matters.
- **`invoke` may be called as soon as the client exists.** With a `storage` it waits until the kept conversation has
  been read. The coffee shop's app makes its client inside a component, after it has reached the shop. An app that takes
  requests from the system should make it in a module, so that a request finds it.
- **A failure does not throw.** `invoke` resolves either way, and what went wrong is in `errors['']` of the client's
  state: a missing sign-in, or an item that is not on the menu. Your conversation shows it already. Unlike a message,
  a request with something missing does not lead to a question.

## Open, Never Confirm

`invoke` and `send` count as the person's own act, so nothing holds them back. That is right for a button and wrong
for code that runs because Siri heard something.

- **Open the Flow and stop there.** Never follow `invoke` with `send(instanceId, { type: 'CONFIRM' })`. The order would
  be placed with nobody looking at it.
- **Ask `openingHasConsequences` first** for a Flow whose first state starts a child Flow. A matcher and an agent are
  held back there, and `invoke` is not.
- **Be careful with `prompt`.** An App Shortcut never hands over a sentence, but other intents can. For the client, a
  Flow counts as [seen](../guides/agents.md#who-may-press-what) once it is open in the app, whether or not the app is on
  the screen. A spoken "confirm" that reaches `prompt` could place an order that is open and that nobody is looking at.
  Give such text to a client that was made with `consequentialEvents: 'never'`.

Your API still decides. These rules are about what the app offers, and not about what is allowed.

## Without Expo's Package

The Swift file goes into the app's target, and the intent opens the app with a universal link. React Native's
[`Linking`](https://reactnative.dev/docs/linking) gives it to JavaScript: `Linking.getInitialURL()` when the link
started the app, and the `url` event when the app was running. Both need the native setup that React Native's page
describes. [Android](android.md#the-link-into-javascript) has a function that opens a Flow from the parts of a link,
and it is the same here.

## An App Written in Swift

The intent is the same. The Flow still needs JavaScript, so the screen it opens is
[React Native in one screen of the app, or a web view](../guides/react-native-and-native-apps.md#react-native-inside-a-swift-or-kotlin-app).

## What Siri Cannot Show

A Flow cannot be drawn inside Siri. What Siri shows of an intent is a snippet, which is a SwiftUI view, and each button
on it runs another Swift intent. A Flow's state machine runs in the app's JavaScript. If you want a snippet, write it in
Swift for a short answer, and open the app for everything that has steps.

An App Shortcut also puts the intent into Spotlight and the Shortcuts app, and people can give it to the Action button.

## Shipping

- **Each new phrase or intent is a new build** and a new review. Apple's
  [guideline 2.5.11](https://developer.apple.com/app-store/review/guidelines/) asks that an app take only intents it can
  handle itself, with phrases that have to do with the app.
- **Physical goods are paid for outside in-app purchase**, by guideline 3.1.3(e): with Apple Pay or a card, as your API
  already does it.
- **Test on a real iPhone.** Apple's own order is the Shortcuts app, then Spotlight, then Siri with the phrases as people
  will say them. Try it once with Siri AI switched on and once without.
