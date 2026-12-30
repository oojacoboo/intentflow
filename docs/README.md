# IntentFlow Documentation

IntentFlow opens your application's own screens when someone asks for them in words. An **intent** is one thing
people can ask for, such as `order.place`, and its **Flow** is the way to get it done: the steps a person goes through,
each with its screen, until the end. A matcher or an agent finds the intent that a message asks for. The page, or whatever client the user has, opens its Flow, asks your API for the
data and runs its state machine, and your React component renders it. Your API decides what is allowed.

To see it work, run the [coffee shop example](../examples/coffee-shop/README.md) on your computer. There is also a
[React Native app](../examples/coffee-shop-native/README.md) of it. To build with IntentFlow, start with
[Getting Started](getting-started.md), which goes from an empty folder to a Flow in your own app.

## From a Message to a Screen

```text
"Two lattes, please"
        │
        ▼
matcher          finds the intent order.place, reads the drink and the quantity
        │
        │  the client looks up the Flow of that intent
        ▼
hydrator         makes the props: name, price, and the payment methods from your API
        │
        ▼
state machine    starts in "reviewing"
        │
        ▼
your component   renders the Flow; the user presses Place Order
        │
        │  CONFIRM
        ▼
state machine    accepts it, or refuses it
        │
        ▼
handler          asks your API for the order, answers SUCCESS or FAILURE
        │
        ▼
your component   shows the result
```

All of this happens in the client: a web page, an app, or the card that an MCP host shows. The client holds the open
Flows, and only your hydrators and handlers leave it, with calls to your API. The matcher can be a list of keywords or a
language model; it only chooses, and the client checks its choice. An [agent](guides/agents.md) in its place is a
language model that takes several steps: it answers questions, uses your own tools, and works in the Flows that are
open. A web page needs one endpoint of yours to reach a model, because the key may not be in the page. An agent that
somebody already has, such as Claude Code, can use the same Flows [through MCP](guides/mcp-integration.md).

## Concepts

- [Intents](concepts/intents.md): what people ask for, and how it is found in a message
- [Flows](concepts/flows.md): what a definition holds, and the life of a Flow
- [State and Events](concepts/state-and-events.md): where a Flow lives, and what happens to a click
- [Registry](concepts/registry.md): the list of what can be opened, and by whom
- [Rendering](concepts/rendering.md): components, display modes, themes and platforms

## Guides

- [Building Flows](guides/building-flows.md): a complete Flow, step by step
- [Your API](guides/your-api.md): what it has to check, because a Flow protects nothing
- [AI Orchestration](guides/ai-orchestration.md): matching with a model, with embeddings, or both
- [Agents](guides/agents.md): a model that takes several steps, and what it may do
- [MCP Integration](guides/mcp-integration.md): your Flows as tools and components for an MCP host
- [Testing](guides/testing.md): Flows, components and your API
- [React Native and Native Apps](guides/react-native-and-native-apps.md): what works outside a browser
- [Deployment](guides/deployment.md): the page, your API, the endpoint for the model, and what it costs

## Targets

Where a Flow can open, and what it takes to ship there:

- [Where Your Flows Can Run](targets/README.md): the targets side by side, and what is the same in all of them
- [Web Apps](targets/web-apps.md): your own page, with keywords, a model or only a button
- [MCP Hosts](targets/mcp-hosts.md): Claude, ChatGPT, Gemini, Grok and others, and how to be listed in them
- [Siri and App Intents](targets/siri-and-app-intents.md): a phrase that opens your iPhone app on a Flow
- [Android](targets/android.md): Gemini and AppFunctions, and a link into your app

## Protocol

For writing an endpoint of your own, or for reading what goes over the wire:

- [Overview](protocol/overview.md): what travels and what stays, a Flow as data, and questions
- [Transport](protocol/transport.md): one request to the endpoint, and its stream
- [Errors](protocol/errors.md): the codes and what to do about them

## Reference

- [Packages](reference/packages.md): what each package has in it
- [Deferred](reference/deferred.md): what this version leaves out
- [Philosophy](philosophy.md): why it is built this way

## Words Used Here

| Word | Meaning |
| --- | --- |
| **Intent** | One thing people can ask for, described by example requests and keywords |
| **Flow** | What a person goes through to get an intent done: its input, its data, its steps as the states of a machine, and the component that draws them |
| **Step** | A state of a Flow in which the user has something to do, such as choosing an item or confirming. The framework knows states: a step has no title and no number of its own |
| **intentId** | The name of an intent, and so of its Flow, such as `order.place` |
| **Matcher** | What makes one choice for each message, by keywords or a model: an intent, something to do in an open Flow, a question or a reply |
| **Agent** | What takes a matcher's place to answer in several steps, with a language model and tools |
| **Entities** | What a caller asked for, such as `{ drink: 'latte' }`. Never trusted as data |
| **Props** | What the component shows. Made by your hydrator, never by a model |
| **Hydrator** | The function that turns entities into props |
| **Instance** | One Flow that was opened, with an `instanceId` and a state of its own |
| **Client** | What holds the open Flows and runs them: a page, an app, a view in an MCP host, or your MCP server while it answers one call |
| **Snapshot** | Everything a component needs to render an instance, as plain data. A new one is made each time it changes |
| **Revision** | The number of a snapshot. What a model does with consequences counts only for the revision that the user saw |
| **Client event** | What a user can do in a Flow, such as `CONFIRM`. Only the declared ones are taken |
| **Internal event** | What only a handler can raise, such as `SUCCESS` |
| **Handler** | Your code that runs after the state machine has accepted an event, and calls your API |
| **Endpoint** | The one route of yours that asks a model for a page or an app. It stores nothing |

## Status

This documentation describes v0.1.0, which is not on npm yet, and whose API can still change.
