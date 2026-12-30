# Android

On Android, Gemini can call a function of your app through AppFunctions, which Google also calls Android MCP. You write
that function in Kotlin. It returns the way to open your app, and IntentFlow opens the Flow there. IntentFlow has no code
for AppFunctions.

What this page says about Google's software comes from its documentation as read on December 30, 2026:

| What | Where it stands |
|---|---|
| The library, `androidx.appfunctions` | Version 1.0.0 since November 18, 2026, by its release notes |
| AppFunctions as a feature | An experimental preview that can still change, by Google's overview. On Android 16 and later |
| Gemini calling the functions of your app | Through the Connected Apps Platform, a developer preview that you apply for |
| App Actions and built-in intents | Deprecated. Google takes no new integrations |
| Google Assistant on phones | Withdrawn from September 2026. Gemini has its place |

## Two Ways Into Gemini

| Way | What somebody sees | What you write |
|---|---|---|
| Gemini opens your Android app, which this page is about | Your app, on the Flow | A function in Kotlin, and a link into the app |
| Gemini shows your Flow in the conversation | A card, where Gemini draws one | A remote MCP server, as for every [MCP host](mcp-hosts.md#gemini) |

Google recommends the remote server as the default, and AppFunctions for what needs the device: local data, hardware, or
an app without a server. A connected app has one of the two, and the choice cannot be changed afterwards.

ChatGPT or Claude on an Android phone is an MCP host as well. It needs no Android code, and it is what the film on the
home page shows on its Android phone.

## What Happens

| Step | Whose it is |
|---|---|
| Somebody asks Gemini for a latte from your shop | Google's |
| Gemini picks your function and fills its parameters, from the descriptions you wrote | Google's |
| The function returns a `PendingIntent` with a link into your app | Yours, in Kotlin |
| The app opens, and your JavaScript reads the link | Yours |
| `client.invoke` opens the Flow, with data from your API | IntentFlow's |
| The person goes through its steps and presses the button | The person's, and your API decides |

**One step is not documented.** Google's guidelines say that an agent can launch a `PendingIntent` that a function
returns. They do not say how Gemini presents it: at once, as a button, or not at all. Try it with a tester's account
before you rely on it.

## The Function

Google's [guide](https://developer.android.com/ai/appfunctions/add-appfunctions) has the setup: the library and its
compiler through KSP, `compileSdk` 37 and Android Gradle Plugin 9.1.0 or later, the entry for the service in the
manifest, and a file with instructions for the whole app. React Native 0.88 builds with versions that meet this.

A function for the coffee shop could look like this:

```kotlin
@RequiresApi(36)
@AppFunctionServiceEntryPoint(
    serviceName = "ShopAppFunctionService",
    appFunctionXmlFileName = "shop_app_function_service",
)
abstract class BaseShopAppFunctionService : AppFunctionService() {
    /**
     * Opens an order with one item of the menu in the Friendly Face app, for the customer to
     * check, pay and place there. It places nothing by itself.
     *
     * @param item The id of an item on the menu, such as latte, mocha or croissant.
     * @param size The size of a drink: small, medium or large. Null when none was named.
     * @return What opens the order in the app.
     */
    @AppFunctionDeclaration(isDescribedByKDoc = true)
    suspend fun startOrder(item: String, size: String?): PendingIntent {
        val link = Uri.Builder()
            .scheme("friendlyface")
            .authority("order.place")
            .appendQueryParameter("item", item)
        if (size != null) link.appendQueryParameter("size", size)

        val intent = Intent(Intent.ACTION_VIEW, link.build(), this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }
}
```

- **Gemini's model reads the comment.** The app gets values and not the sentence, so the descriptions decide what
  arrives.
- **The declaration is compiled in.** Your registry cannot offer its intents to Gemini while the app runs, so the names
  and the fields of a Flow are written twice, in TypeScript and in Kotlin, and have to be kept in step.
  [`toToolDefinitions`](../concepts/registry.md#flows-as-tools) gives the names, the texts and the JSON Schema of each
  Flow to write them from. IntentFlow has no generator for Kotlin.
- **Open the order, and do not place it.** Google's
  [guidelines](https://developer.android.com/ai/appfunctions/quality-guidelines) ask for safe tasks that destroy
  nothing, and for functions that neither need nor return financial details. A Flow leaves the press to the person
  anyway.
- **The intent names your activity and cannot be changed**, which is what Google asks of a `PendingIntent` that a
  function returns.

## The Link Into JavaScript

React Native's [`Linking`](https://reactnative.dev/docs/linking) gives the link to JavaScript:
`Linking.getInitialURL()` when it started the app, and the `url` event when the app was running. For the second, the
activity needs the launch mode `singleTask`. In an Expo app the scheme is `scheme` in the app config, and `expo-linking`
has `useLinkingURL()` for the link and `Linking.parse(url)` for its parts.

Once the app has the parameters of the link, it calls `invoke`, which
[opens a Flow without a message](../concepts/intents.md#opening-a-flow-without-a-message). This is `open-from-link.ts`:

```ts [open-from-link.ts]
import type { FlowClient } from '@intentflow/core/runtime'

/** Opens the order that a link asks for, from its parameters. It never sends an event */
export async function openOrder(
  client: FlowClient,
  { item, size, quantity }: Record<string, string | undefined>,
) {
  if (!item) return
  await client.invoke('order.place', {
    lines: [
      {
        item,
        ...(size ? { size } : {}),
        // A link carries text, and the entities of the Flow ask for a number
        ...(quantity ? { quantity: Number(quantity) } : {}),
      },
    ],
  })
}
```

- **Anything on the phone can open a link**: another app, a website, a message. So a link may open a Flow, and must
  never confirm one. Never follow `invoke` with `send`, and for a Flow whose first state starts a child Flow, ask
  `openingHasConsequences` first. [Siri and App Intents](siri-and-app-intents.md#open-never-confirm) has the rules, and
  they hold here.
- **Open only the intents that you list.** Do not pass a name from the link on to `invoke`.
- **Entities are not converted.** A quantity of `"2"` as text is refused, so turn it into a number first.
- **A failure does not throw.** It is in `errors['']` of the client's state, which your conversation shows. To tell
  Gemini instead, check the values in Kotlin and throw `AppFunctionInvalidArgumentException` with a sentence.
- **The same link twice opens the order twice**, unless the hydrator of the Flow gives an
  [`instanceKey`](../concepts/state-and-events.md#more-than-one-flow-at-a-time).

A function with one text parameter for the whole request could hand it to `client.prompt` in place of `invoke`. The
words are then read twice, by Gemini and by your matcher, and the rules for
[`prompt`](siri-and-app-intents.md#open-never-confirm) apply.

## In an Expo App

Expo generates the `android` folder, so the Kotlin goes into a local Expo module, and the changes to Gradle and to the
manifest into a config plugin. Expo Go holds no native code of your own, so this takes a development build, and the
[coffee shop's app](../../examples/coffee-shop-native/README.md) cannot show it as it is. Expo's own `expo-app-intents`
is for Apple's systems only.

Community packages for AppFunctions in Expo exist, such as `expo-app-functions`. Their own READMEs call them
experimental, so read what each one has verified before you build on it.

## An App Written in Kotlin

AppFunctions work there as in any Android app. The Flow still needs JavaScript, so the screen that the function opens
is [React Native in one screen of the app, or a web view](../guides/react-native-and-native-apps.md#react-native-inside-a-swift-or-kotlin-app).

## Shipping

Google's [guide to connected apps](https://developer.android.com/ai/appfunctions/create-manage-connected-apps) has the
steps:

1. Apply for the preview. In November 2026 Google wrote that it admits selected apps, in the categories it supports.
2. Create a connected app of the type Android MCP in the Google Connected Console, and link it to your app on Google
   Play.
3. Fill in the icon, the description, at least three capabilities and three example requests, and the addresses of your
   privacy policy and your terms.
4. Upload the bundle to a testing track, and name the testers in both places. They need `@gmail.com` accounts, and only
   the build that you submitted works for them.
5. Release to production. Google reviews the connected app together with the release.

A new or changed function is a new bundle and a new release. The category and the type of connection cannot be changed.

## Testing

From the cheapest to the most:

1. **The link alone**, which tests everything that IntentFlow does:

   ```sh
   adb shell am start -a android.intent.action.VIEW -d "friendlyface://order.place?item=latte"
   ```

2. **The function**, on a device or an emulator. This lists what Android has indexed, and `execute-app-function` of the
   same command runs one. Google's post of July 2026 asks for Android 17 for these commands:

   ```sh
   adb shell cmd app_function list-app-functions --package com.example.friendlyface
   ```

3. **Gemini itself.** It needs the preview, the Gemini app on a phone with a tester's account, and the submitted build.

## Other Ways to Open a Flow

A launcher shortcut, a notification and an App Link all lead to a link, and so to the same function in JavaScript.
Computer Control, Google's preview in which an assistant operates the screens of an app, has nothing to integrate.
