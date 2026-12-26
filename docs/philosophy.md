---
description: Why IntentFlow lets an AI choose among screens that you built, and never make one up. The principles behind it, and what it is not.
---

# Philosophy

## The Problem

AI is arriving in applications whose architecture was not made for it.

**Chatbots are too loose.** They answer in text, sometimes with a widget the model made up on the spot, which
has no real connection to your business logic. Users don't trust them with a real transaction, and they are
right not to.

**Traditional apps are too rigid.** They send users through a navigation hierarchy that somebody else
designed. Every task starts with knowing where it lives in the menu.

Both treat AI as an add-on: a chatbot bolted onto an existing app, or an autocomplete sprinkled into its
forms.

## Intent-Driven Architecture

IntentFlow takes a third path. Users don't navigate to a screen, and the AI doesn't generate one. It chooses
from a set of experiences that you built.

The user says what they want in their own words. A matcher or an agent finds the **intent** they express, one of those
you registered, and the server opens the **Flow** that answers it. The Flow renders with real data, real business logic
and your real components:

```text
User:    "Two lattes and a croissant"
Matcher: this is order.place, with these items
Server:  looks up prices and payment methods, and starts the Flow
Client:  renders your order screen
```

The AI cannot invent a screen. It can only open the Flows you built and registered. That constraint is the
point: it makes an app that is driven by AI predictable, possible to audit, and fit for transactions.

## Principles

### Flows, Not Pages

Traditional apps are organized around routes and pages. IntentFlow is organized around intents and the Flows
that answer them: a screen opens because someone asked for it, not because they navigated to it.

A Flow for placing an order exists apart from any URL. It can open in the chat of a web app, in a sheet over
another Flow, or inside an MCP host. In each of them it is the same definition, with the same rules.

### Constrained AI

The model has a list of tools, one for each Flow that this user may open now. It can pick one and say what the
user asked for. When a Flow is open, it can also suggest one of the events which that Flow accepts, close it,
ask a question or answer in words. A matcher does one of these for each message. An [agent](guides/agents.md) does as
many as the request takes, and can use tools of your application in between.

It never writes what a screen shows. The user said "latte", so the model may say `latte`; the name, the price
and the payment methods come from your server. What the model chose goes through the same checks as a click:
is the Flow registered, may this user open it, do the entities fit the schema, does the state machine accept
the event.

An agent meets one more check, because it can go on without anybody looking. Unless you tell it otherwise, it cannot
send an event that may change something, such as the one that places an order, when the user did not have that very order in
front of them as they wrote.

This is not a limitation to work around. It is what lets you put a payment behind it.

### The Server Decides

State lives on the server. A client gets snapshots and asks for changes, and each Flow declares which changes
a client may ask for. A modified client can't skip the payment by sending `SUCCESS`, because that event is not
one a client may send.

The original idea of IntentFlow had the state machine running on both sides, with messages in both directions.
As built, there is one owner. That leaves nothing to reconcile after a reload or a lost connection, and no
client that has to be trusted. A client can still run the same machine to show a result early, but the
server's answer always replaces it.

### Standards Over Reinvention

IntentFlow uses the protocols that exist, and adds only what they don't cover:

- **[AG-UI](https://docs.ag-ui.com)** carries everything between the client and the server.
- **[MCP](https://modelcontextprotocol.io)** and [MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
  bring Flows into hosts such as Claude.
- **[Zod](https://zod.dev)** describes the data, and **[XState](https://stately.ai/docs)** the states.

[A2UI](https://github.com/a2ui-project/a2ui), which describes a screen as JSON that a host draws, was meant to
be a layer under every Flow. It is an optional adapter now. The components are your own code, so there is
nothing for a JSON description to add, except in a host that already speaks A2UI.

### One Definition, Several Places

A Flow is defined once. The same definition and the same React component run in a web app and in the view that
an MCP host shows. An MCP host without such a view gets the Flow as text, made from its state and its data.

This does not mean one component for every platform at any price. A component that needs to know where it is
can ask, and a client can register another component for the same Flow. [Rendering](concepts/rendering.md)
and [React Native and Native Apps](guides/react-native-and-native-apps.md) say what works where today.

## What IntentFlow Is Not

- **Not a transport.** AG-UI is. IntentFlow defines what an AG-UI activity holds for a Flow.
- **Not a design system.** You bring your own components. `@intentflow/ui` has a few primitives for those who
  want them, and nothing depends on it.
- **Not a model.** You bring your own, or none: matching by keywords needs no model at all.
- **Not a backend framework.** Your hydrators and handlers call the API, database or services you have.
- **Not a general agent framework.** It runs a model in a loop over your Flows and your own tools, to answer what a user
  wrote. It has no memory between conversations, no agents that call each other, and nothing that runs while no user
  asks. An agent you built elsewhere can [take the place](guides/agents.md#an-agent-on-another-sdk) of that loop.

What is left is the layer in between: the intents, the Flows with their schemas and state machines, and the registry
that connect what a user says to a screen you trust.
