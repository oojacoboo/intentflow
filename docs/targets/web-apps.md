# Web Apps

A web app is the target that IntentFlow is built for first. The Flows run in your page, your own React components draw
their steps, and your API decides what is allowed. This page says what you write, what you ship, and what to check before
people use it. [Getting Started](../getting-started.md) builds such an app from an empty folder.

| You write | What it is | More |
|---|---|---|
| An API that decides | What you have, with the checks every client needs | [Your API](../guides/your-api.md) |
| The definition of each Flow | Its entities, its props, and a state machine with a state for each step | [Flows](../concepts/flows.md), [Building Flows](../guides/building-flows.md#1-the-definition) |
| Its registration | How people ask for it, the hydrator and the handlers | [Building Flows](../guides/building-flows.md#2-the-registration) |
| A component for each Flow | Ordinary React, which draws the screen of each step | [Building Flows](../guides/building-flows.md#3-the-component) |
| The client and the provider | What holds the open Flows, and what renders them | [Rendering](../concepts/rendering.md#the-provider-and-the-host) |
| A conversation, or only a button | IntentFlow has no chat component: the messages and the input are yours | [Rendering](../concepts/rendering.md#the-conversation) |

## The Packages

`@intentflow/core` and `@intentflow/react` are enough. `@intentflow/ui` is optional: it has a container for modals and
sheets, primitives and a theme, and your own design system can take its place. `@intentflow/server` comes in only when a
model answers. The packages are not on npm yet, and [Getting Started](../getting-started.md#1-install-the-packages) packs
them from the repo.

## Three Ways to Ask

| Way | What it needs | What it can do |
|---|---|---|
| A button or a link, which calls `invoke` | Nothing | Opens the one Flow it stands for, with the entities you give it |
| Keywords, with `keywordMatcher()` | Nothing. It runs in the page and costs nothing | Finds the intent in a message by your examples and keywords. Good for a few Flows with clear words |
| A language model, as a matcher or as an [agent](../guides/agents.md) | One route of your server, which holds the key | Free wording. As an agent, also questions back and several steps in one answer |

They can be mixed, and the Flows do not know which one opened them. A page does not need a conversation at all. This
`main.tsx` has a button and no text box:

<!-- sample setup
import type { FlowRegistry } from '@intentflow/core/runtime'
declare const registry: FlowRegistry
declare function PlaceOrder(): null
-->

```tsx [main.tsx]
import { createClientRegistry, createFlowClient, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { createRoot } from 'react-dom/client'

// Keeps the open Flows over a reload of the page
const client = createFlowClient({ registry, storage: sessionStorage })
const components = createClientRegistry({ 'order.place': PlaceOrder })

createRoot(document.querySelector('#root')!).render(
  <IntentFlowProvider client={client} registry={components}>
    <button onClick={() => void client.invoke('order.place', { lines: [{ item: 'latte' }] })}>
      Order a Latte
    </button>
    <FlowHost />
  </IntentFlowProvider>,
)
```

With `matcher: keywordMatcher()` and a text box, people can ask in their own words.
[Choosing a Matcher](../concepts/intents.md#choosing-a-matcher) compares the matchers, and
[Getting Started](../getting-started.md#7-add-a-model) adds a model.

## Flows With Several Steps

A page has room for a Flow of any length. An inline Flow stands in the conversation, and a Flow that needs the user's
whole attention opens as a modal, a sheet or over the full screen, by its
[display mode](../concepts/rendering.md#display-modes). Each step can call your API, and can refuse to be left until its
input is right. With a `storage`, a reload brings the Flow back at the step it was in.
[After a Reload](../concepts/state-and-events.md#after-a-reload) says what happens to a press whose answer never came.

## What You Ship

| Part | What it is | Needed |
|---|---|---|
| [The page](../guides/deployment.md#the-page) | Static files, with the Flows in them. Serve them from anywhere | Always |
| [Your API](../guides/your-api.md) | What you have | Always |
| [The endpoint](../guides/deployment.md#the-endpoint) | One route of your server that asks a model. It stores nothing | When a model answers |

Nothing of IntentFlow is stored on a server, so there are no sessions to share and nothing to clean up.

- **Anyone can read what is in the bundle**: definitions, example requests, hydrators, handlers, and the texts in them.
  No secret belongs there.
- **An open tab runs the version it loaded.** Your API has to go on taking what an older page sends.
- **The size.** A page with one Flow, its component, `FlowHost` and `agUiAgent` comes to about 200 kB with gzip,
  with React, XState, Zod and the AG-UI client in it.

## With a Model

The endpoint is `createAgentHandler` of `@intentflow/server`, and the page reaches it with `agUiAgent`. What it adds to a
deployment:

- **`resolveSession` is what keeps strangers from using your model.** IntentFlow counts no requests and no tokens, so
  [the limit and the cost](../guides/deployment.md#cost) are yours to watch.
- **The provider's key stays on the server.**
- **The proxy in front of it must stream**, and let an answer take its time.
  [Serving It](../guides/deployment.md#serving-it) has the settings.
- **A page on another origin needs `cors`**, as [Another Origin](../guides/deployment.md#another-origin) shows.

## Before People Use It

- Send requests to your API without the page, as `curl` can: another customer's order, a wrong total, the same key twice.
- Send `onError` of the client and of the endpoint to your error tracking.
- [Clear the client](../concepts/state-and-events.md#starting-over) when somebody signs out. Its `storage` holds what
  their Flows showed.
- Test the Flows, the components and the page as [Testing](../guides/testing.md) shows.

[Deployment](../guides/deployment.md#before-you-go-live) has the full list.
