# Where Your Flows Can Run

A target is a place where somebody asks for something and your Flow opens: your own web app, a chat host such as Claude
or ChatGPT, or the assistant of a phone. You define a Flow once, with its steps, its data and its calls to your API. What
differs from one target to the next is who hears the request, who draws the steps, and what you ship.

| Target | Who hears the request | Who draws the steps | What you add | What you ship |
|---|---|---|---|---|
| [Web Apps](web-apps.md) | Your page: keywords, a model behind one route of yours, or a button | Your React components, in your page | The conversation, or only a button | Static files, beside your API |
| [MCP Hosts](mcp-hosts.md): Claude, ChatGPT, Gemini, Grok and others | The host's own model | The same components as cards, where the host has MCP Apps, and text elsewhere | An MCP server, a bundled page and a sign-in | A server at a public `https` address, and a listing with each vendor |
| [Siri and App Intents](siri-and-app-intents.md) | Siri, by a phrase with your app's name | Your components, in your React Native app | An App Intent in Swift, and what hands its request to JavaScript | A build for the App Store |
| [Android](android.md): Gemini and AppFunctions | Gemini, which calls a function of your app | Your components, in your React Native app | An AppFunction in Kotlin, and a link into your app | A release on Google Play, inside Google's preview |

## What Is the Same Everywhere

- **The definition of the Flow**: what can be read from a request, what its screens show, and a state machine with a state
  for each [step](../concepts/flows.md#steps).
- **The registration**: how people ask for it, the hydrator that reads your API, and the handlers that call it. The coffee
  shop has one file for this, [`flows/registry.ts`](../../examples/coffee-shop/flows/registry.ts), and its web page, its MCP
  server and its React Native app all import it.
- **Where the Flow lives.** The client holds it: the page, the card or the app. No server of IntentFlow keeps a Flow, on any
  target.
- **Who decides.** Your API does. A Flow decides what is offered, and protects nothing. [Your API](../guides/your-api.md)
  takes the same requests from every target and checks each one.
- **Who places the order.** A person. Words, a model or a request from a phone's assistant can open a Flow and change it.
  The step that has consequences waits for somebody who has the Flow in front of them, unless you
  [allow more](../guides/agents.md#who-may-press-what).

## What Differs

- **The components.** A web page and a card in an MCP host draw the same React components. A React Native app can use them
  too when they are built from the primitives of `@intentflow/ui`. The coffee shop draws its own design in HTML, so its app
  has a second set.
- **Who finds the intent.** In your page it is your matcher or your agent. In an MCP host it is the host's model, which you
  do not choose or pay for. Siri and Gemini hand your app a request that already names the function, so nothing has to be
  found: the app calls [`invoke`](../concepts/intents.md#opening-a-flow-without-a-message).
- **How much room a step has.** A page or an app can show a Flow inline, in a sheet or over the whole screen. A card in a
  chat is small, and the vendors ask you to keep it so. [MCP Hosts](mcp-hosts.md#designing-for-a-card) says what they ask.
- **Who lets you in.** A web app is yours to ship. Every other target has a vendor in front of it, with a review, a
  preview or both.

IntentFlow is built for web apps and MCP hosts. For the two phone targets it has no code of its own: their pages say what
you write, and where IntentFlow takes over. React Native, which they use, is experimental.

## An App in Swift or Kotlin Alone

A client runs the state machines of the Flows, and those run in JavaScript. An app without React Native can take the
phone targets with [React Native in one screen, or a web view](../guides/react-native-and-native-apps.md).
