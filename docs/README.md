# IntentFlow Documentation

IntentFlow opens your application's own screens when someone asks for them in words. An **intent** is one thing
people can ask for, such as `order.place`, and its **Flow** is the screen that answers it. A matcher or an agent finds
the intent that a message asks for, your server opens its Flow, fills it with data and runs its state machine, and
your React component renders it.

To see it work, run the [coffee shop example](../examples/coffee-shop/README.md) on your computer. To build with it, start with [Getting
Started](getting-started.md), which goes from an empty folder to a Flow in your own app.

## From a Message to a Screen

```text
"Two lattes, please"
        │
        ▼
matcher          finds the intent order.place, reads the drink and the quantity
        │
        │  the server looks up the Flow of that intent
        ▼
hydrator         makes the props: name, price, payment methods
        │
        ▼
state machine    starts in "reviewing"
        │
        │  snapshot over AG-UI
        ▼
your component   renders the Flow; the user presses Place Order
        │
        │  CONFIRM, as a new request
        ▼
state machine    accepts it, or refuses it
        │
        ▼
handler          takes the payment, answers SUCCESS or FAILURE
        │
        │  the next snapshot
        ▼
your component   shows the result
```

Everything but your component happens on the server. The matcher can be a language model or a list of
keywords; it only chooses, and the server checks its choice. An [agent](guides/agents.md) in its place is a language
model that takes several steps: it answers questions, uses your own tools, and works in the Flows that are open. An agent
that somebody already has, such as Claude Code, can use the same Flows [through MCP](guides/mcp-integration.md).

## Concepts

- [Intents](concepts/intents.md): what people ask for, and how it is found in a message
- [Flows](concepts/flows.md): what a definition holds, and the life of a Flow
- [State and Events](concepts/state-and-events.md): who owns the state, and what happens to a click
- [Registry](concepts/registry.md): the list of what can be opened, and by whom
- [Rendering](concepts/rendering.md): components, display modes, themes and platforms

## Guides

- [Building Flows](guides/building-flows.md): a complete Flow, step by step
- [AI Orchestration](guides/ai-orchestration.md): matching with a model, with embeddings, or both
- [Agents](guides/agents.md): a model that takes several steps, and what it may do
- [MCP Integration](guides/mcp-integration.md): your Flows as tools and components for an MCP host
- [Testing](guides/testing.md): Flows, components and the server
- [React Native and Native Apps](guides/react-native-and-native-apps.md): what works outside a browser
- [Deployment](guides/deployment.md): sessions, storage, keys and costs, and running the server

## Protocol

For writing a client or a server of your own, or for reading what goes over the wire:

- [Overview](protocol/overview.md): the design in short
- [Messages](protocol/messages.md): every message with its fields
- [Transport](protocol/transport.md): requests, streams and connections that break off
- [Errors](protocol/errors.md): the codes and what to do about them

## Reference

- [Packages](reference/packages.md): what each package has in it
- [Deferred](reference/deferred.md): what this version leaves out
- [Philosophy](philosophy.md): why it is built this way

## Words Used Here

| Word | Meaning |
| --- | --- |
| **Intent** | One thing people can ask for, described by example requests and keywords |
| **Flow** | The screen that answers an intent: its input, its data, its states and its component |
| **intentId** | The name of an intent, and so of its Flow, such as `order.place` |
| **Matcher** | What makes one choice for each message, by keywords or a model: an intent, something to do in an open Flow, a question or a reply |
| **Agent** | What takes a matcher's place to answer in several steps, with a language model and tools |
| **Entities** | What a caller asked for, such as `{ drink: 'latte' }`. Never trusted as data |
| **Props** | What the component shows. Always made by your server |
| **Hydrator** | The function that turns entities into props |
| **Instance** | One Flow that was opened, with an `instanceId` and a state of its own |
| **Snapshot** | Everything a client needs to render an instance, sent each time it changes |
| **Revision** | The number of a snapshot. A client sends it back with a click, so that the click counts for what the user saw |
| **Client event** | What a user can do in a Flow, such as `CONFIRM`. A client may send only the declared ones |
| **Internal event** | What only the server can raise, such as `SUCCESS` |
| **Handler** | Your code that runs after the state machine has accepted an event |
| **Thread** | One conversation. Instances belong to a thread and to the signed-in user |

## Status

This documentation describes v0.1.0, which is built and tested but not on npm yet, and whose API can still
change. Not tried so far: a matcher or an agent with a live model, a Claude subscription through Claude Code, a real MCP
host such as Claude or ChatGPT, Safari itself, React Native on a device, more than one server process, and runtimes
other than Node. [Deferred and Untested](reference/deferred.md#built-and-never-tried) says what was done
instead.
