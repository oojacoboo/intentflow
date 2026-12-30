# Coffee Shop in React Native

Friendly Face, the [coffee shop example](../coffee-shop/README.md), a second time: as a small React Native app for Expo
Go. It is the same shop with the same four Flows, drawn with React Native in place of HTML.

The Flows live in the app. It opens them, keeps them and works out what each press does, and it asks the shop's API for what
only the shop knows: to place an order, to look one up and to cancel one. A model, when there is one, is asked over the
shop's `/agent`, and what it calls runs in the app too.

It has run in the iPhone simulator with keywords, and never on a device.
[What Was Not Run on a Device](#what-was-not-run-on-a-device) says what that leaves open.

## Run It

You need [Docker and `make`](../../README.md#try-it-here), and a Mac with Xcode for the iPhone simulator. Metro, which bundles
the app, runs in a container, so there is no Node to install.

The app opens in Expo Go, which has to be in the simulator first. Expo's own command line would put it there, but from a
container it cannot. Start a simulator, then install Expo Go for SDK 58 in it from [expo.dev/go](https://expo.dev/go), which
has a build for the iOS simulator.

Then, from the root of the repo:

```sh
make init           # once: builds the image, installs the dependencies and asks how to use the shop
make start          # the shop's API and its /agent, on port 4101
make start-native   # Metro, on port 4104; prints the address to open in Expo Go
```

`make start-native` waits until Metro answers, then prints the address for Expo Go, and the command that has a booted
simulator open it:

```sh
xcrun simctl openurl booted exp://127.0.0.1:4104
```

Metro bundles the app when it is first opened, so that takes longer than the next time. What you change in the source shows
in the app at once. `make tail-log service=native` follows Metro's log, and `make stop` stops Metro with the rest.

Two warnings in that log are expected and do no harm. "Failed to download the latest version of React Native DevTools" comes
from Expo, which looks for that debugger at each start, and the container has no `curl` to fetch it with. "Unable to resolve
manifest assets" says that fonts might not work, but Metro serves them.

What answers, a message as well as a suggestion that you tap, is what you chose in `make configure`: a model, Claude Code, or
keywords, which need no account. What you do inside a Flow never asks a model.

The app asks the server's `/health` for that choice once, when it starts, and waits two seconds at most. Keywords are matched
in the app itself. It uses them too when the server does not answer, and no line on the screen says who answers, so start the
app again when the server came up after it.

### What the App Keeps

The conversation and its Flows are kept on the device, with AsyncStorage, and so is what you opened or collapsed by hand. A
restart finds the order as it was. When a payment was under way, the order says so, and a second press asks with the same key,
so that nobody pays twice.

**New Chat** at the top [clears it](#a-new-chat). It is also gone when you delete Expo Go, and the app starts empty after `make clean`.
Expo Go files what an app keeps under an id, which Expo's command line makes for a project without an Expo account and keeps
in its settings. Those are in a volume of Docker, `expo-home`, so the id stays the same when Metro gets a new container.
`make clean` removes the volume, and the next `make start-native` makes a new id. The old conversation is then still on the
device, but the app does not find it.

### A New Chat

**New Chat** leaves the conversation for a new one, without a question first, as [on the web page](../coffee-shop/README.md#a-new-chat).
The messages, the Flows, an open sheet, what was opened by hand and the text in the field are gone, on the screen and on the
device. The app then looks as at its first start, with the suggestions in view and the keyboard away, and a restart
finds the same.

The shop keeps its orders: "Where is my order?" finds the one from before. An answer that is being written is stopped, and an
order that is being placed is placed all the same, and is found once its payment has gone through. What the device was still
writing, or the server still answers, does not bring the old conversation back. A model hears nothing of it.

While there is nothing to leave, the button is dashed and does nothing.

### Another Address for the Server

The app finds the shop at `http://localhost:4101`, which the iPhone simulator reaches on the Mac it runs on. Set
`EXPO_PUBLIC_SHOP_URL` in `.env` for another address, without a path, and run `make start-native` again. `METRO_PORT` and
`AGENT_PORT` in `.env` change the two ports.

- **An Android emulator** has a `localhost` of its own. Point its two ports to your computer, and the addresses above work
  there too: `adb reverse tcp:4101 tcp:4101` and `adb reverse tcp:4104 tcp:4104`.
- **A phone on your network** cannot reach either one. The containers listen on your computer only, and the shop's server
  refuses a request that was not made to `localhost`, since it signs everybody in as the same customer.

## What Is in It

| Folder or file | What |
| --- | --- |
| `index.ts` | Where the app starts, with `random-values.ts` before all else |
| `screen/` | The one screen: the shop's sign, the conversation, the suggestions and the field to write in |
| `screen/connection.ts` | The client that runs the Flows, with a model or keywords, and the setting with the server's address |
| `screen/new-chat-button.tsx` | The button that leaves the conversation for a new one |
| `screen/conversation.tsx` | The feed: what was said, each Flow in it, and the strip of one that is collapsed |
| `screen/collapse-choices.ts` | Keeps what was opened or collapsed by hand on the device |
| `screen/kept-asides.ts` | Keeps what stands between the messages there too, such as the answer you pressed |
| `screen/device-storage.ts` | How the two read and write AsyncStorage |
| `screen/overlay.tsx` | `FlowContainer` of `@intentflow/ui` as the shop's modal and sheet |
| `screen/fallbacks.tsx` | What is drawn for a Flow that failed, is loading, or has no component here |
| `flows/` | A component for each Flow the shop can open, and `index.ts`, which registers them |
| `components/` | The parts of the shop's design: cards, buttons, order lines, marks |
| `components/design.ts` | The colors, sizes and fonts that all of it uses |
| `metro.config.js` | How Metro finds the packages of this repo: their source with `make start-native`, what they publish with `make build` |

From the web example it takes what is not HTML: the definitions of the Flows, the client of the shop's API, the menu and the
prices, and how a suggestion, a strip or an answer is worded. The components are its own.

A newer order collapses the one before it to a strip, and "make it large" moves the open order to the end. Both stay mounted,
so what was chosen in them is kept.

**Track Order** collapses the order that it is about. A cancelled order says so on its card and its strip, and after "cancel
my order" the tracker comes to the end of the feed once the question has closed, as on the web page.

The design is the one of the web page, [printed and written over by hand](../coffee-shop/README.md#the-design). Its colors
and the strokes of its marks are copies, which a test compares with those of the web page. The fonts come from npm and are
part of the bundle. The shop's logo stands at the top of the screen and beside the title of each card in the feed. A sheet or
a modal has Close in that place, and no logo.

The modal and the sheet, `OverlayHost`, `ThemeProvider`, the links under the greeting and what stands in for a Flow that
cannot be shown come from `@intentflow/ui`. The rest is React Native's own `View`, `Text` and `Pressable`, because the shop's
look needs more than a primitive draws.

## What It Does Not Have

- The inspector of the web page, the line under its prompt box that says what answers, and the suggestions that need a
  model.
- A build for the App Store or Google Play. It is made for Expo Go, so it uses only native code that Expo Go contains.
- A sign-in. The server signs everybody in as Alex, as on the web.
- A dark look. The shop has none on the web either.

## What Is Tested

```sh
make test package=coffee-shop-native    # the app in Node, against the shop's real server
make build                              # builds the packages, then Metro bundles the app for iOS and for Android
```

The tests run React Native's own JavaScript in Node, with stand-ins for what is native: `expo/fetch`, `expo-crypto`, the safe
area, the storage and the drawings. The Flows run in the app, and the shop's real API answers in the same process. A prompt
opens the order, sizes, extras and quantities change, the menu adds an item from its sheet, a card is declined, an order is
paid, tracked, kept and cancelled, and a request fails and is tried again. A second order collapses the first, a payment that
is declined behind a strip is read out, and the app starts again with what it kept. **New Chat** is pressed with an order open,
tracked and being placed, behind a sheet and a modal, during an answer and while the storage is slow, and nothing of the old
conversation comes back. A scripted model answers over the shop's
`/agent`. The tests also check what a screen reader is told. `index.ts`, which installs the random values before all else, is
not run.

The tests run in Node, which has functions that a phone does not have. One test reads the source of the app and fails for a
call of `toSorted`, `Array.fromAsync` or `crypto.randomUUID`.

The bundle is made from an empty cache, with the packages as they are published. It fails when something in it needs
`react-dom` or a module of Node, or has Zod or RxJS in it twice.

### What Was Not Run on a Device

This version ran in the iPhone simulator on December 26 and 27, 2026, in Expo Go and with keywords. The Flows ran on Hermes,
the engine of the app. This was done there:

- **An order in words.** "A latte with honey" opened the order with the extra. "Make it large" changed it with the extras
  open, and the sheet added a second item.
- **A payment.** The order was placed with a card, and the receipt named the card. A new order turned the receipt into a
  strip.
- **A question.** A message with something the shop does not sell got a question, and the pressed answer changed the order.
- **The tracker.** **Track Order** opened it for the placed order, and the order above it became the strip that says
  "Was Placed", in view below the masthead.
- **A cancellation.** **Cancel Order** on the tracker, with its modal, left "Cancelled" and the sentence about the money in
  view, and the strip of the order said "Was Cancelled". A cancellation in words ended with the cancelled tracker as the last
  entry.
- **What is kept.** Expo Go was closed and opened again, also with a new container for Metro. The conversation and the open
  order came back from AsyncStorage.
- **New Chat.** With a conversation that AsyncStorage had kept, the button left the start with its suggestions, and stood
  dashed afterwards. "Where Is My Order?" in the new chat opened the tracker of an order that was placed before it. Expo Go
  was closed and opened again, and the start was still there. Expo Go's own round button floats over the right end of
  **New Chat** until you drag it away.

This was not tried with this version:

- **New Chat in larger text.** How it stands below the name then was measured in a browser with the app's fonts, not in the
  app.
- **A cancelled order's card, opened from its strip.** Only the tests did.
- **A declined card.** An earlier version, whose Flows ran on the server, did that in the simulator on December 25, 2026.
- **A payment that was interrupted.** Only the tests bring one back from the storage.
- **A model.** Its answer streams through the `fetch` of Expo, and a redirect has to come back unfollowed.
- **The tracker after a pause.** It asks again when iOS says that the app is in front.

No version was tried with the keyboard on the screen, VoiceOver, the largest text, Reduce Motion or a rotated screen, on
Android, or on a real phone.
