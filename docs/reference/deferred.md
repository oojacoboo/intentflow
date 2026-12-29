# Deferred and Untested

What version 0.1 leaves out, why, and what nobody has tried yet. The original design described most of the first
list, so you may be looking for it.

## Not Built

| Left out | Why | Instead |
|---|---|---|
| News from your API without being asked | How your API tells a page that something has changed is up to the API | Hear of it in your own way, and [call `client.refresh`](../concepts/state-and-events.md#news-from-outside) with the record that changed, or give the Flow a `REFRESH` event, as `order.track` has |
| Protobuf encoding of the endpoint | AG-UI defines it, but server-sent events are enough, and can be read in the browser's tools | Server-sent events, whatever the `Accept` header asks for |
| One Flow in two tabs or on two devices | A Flow is in one client | What must be found again elsewhere is in your API: a second device opens a Flow about the order, such as `order.track` |
| Migrations of props and state | Converting old props is not enough when the state machine has changed too | Only a client with a `storage` has old Flows. One whose state is gone is left out and reported to `onError`. When props change their shape, [give the Flow another `version`](../concepts/state-and-events.md#after-a-reload), and the kept ones are left out too |
| Changing a registry while it is used | Everything that reads it can rely on it | Make another client with another registry, for example after a sign-in |
| Finding Flows by scanning folders | It needs a file system, which browsers do not have, and types do not survive it | Import each Flow and list it, in two places |
| A2A, the protocol between agents | The original design named it beside MCP and HTTP, without saying what a Flow would be there | An agent can open Flows through [MCP](../guides/mcp-integration.md) |
| Pictures and files in a message | No matcher takes them, and an entity is JSON. `prompt` takes text | Upload the file through your own application, and give the Flow its id |
| Labels, descriptions and icons of categories | A category is a name that groups Flows. How it looks belongs to the application | Map the names of `getCategories()` to your own labels and icons, and list the Flows of one with `getFlows({ category })` |
| Metrics | What to count, and where to send it, is the application's | `onDecision` receives [how each request was judged](../guides/ai-orchestration.md#tuning-it), with its confidence and what had no place. `onError` receives every fault. Each client has its own, so send them to your log if you want to see them together |
| Render `priority` | The design never said what a client should do with it | Choose the `displayMode`: an overlay takes the user's attention, an inline Flow does not |
| Platform actions: biometrics, camera, location, share, haptics | They belong to the application, and each platform asks for permission in its own way | Call the platform in your component, then send an event with the result. Your API must not trust that a check was made on the device |
| AG-UI interrupts, which demand an answer | A Flow is what asks the user here, and they can answer it or do something else | A Flow in a waiting state, or a [child Flow](../concepts/state-and-events.md#child-flows) |
| Closing or moving a card in an MCP host from outside | A host draws one view for each call, and MCP Apps has no way to reach an earlier one | A card [closes or collapses itself](../guides/mcp-integration.md#older-cards), when the host lets the cards of one app hear each other |
| An agent that starts by itself, after a click or at a time | A run of the agent answers what a user wrote. A click goes to the Flow and costs no model call | The agent reads the Flows as they are with the next message. For a next step, give the Flow a [follow-up](../concepts/state-and-events.md#follow-ups) |
| A running shop on [intentflow.ing](https://intentflow.ing) | The website has the home page and the documentation, and no API and no model | Run [the example](../../examples/coffee-shop/README.md) on your computer, with `make init` and `make start` |
| Codex as what answers in the example's web page | It has no documented option that takes away all its own tools, such as the one that edits files | Codex can use the shop [through MCP](../../examples/coffee-shop/README.md#connect-your-agent) |
| Tools that ask for approval (`needsApproval`) in `aiSdkAgent` | A Flow is what asks the user here | Make a Flow of what needs a yes |
| XState 6 | It was still in beta when this was written | XState 5, from 5.33 |
| Clients in Swift and Kotlin | One would need the state machines of the Flows, and not only a screen for each state. XState runs in JavaScript | [React Native, or a web view](../guides/react-native-and-native-apps.md) |

Timers and actors inside a Flow's machine (`after`, `invoke`) are not on this list, because they are refused on
purpose: no machine runs between two events. Work belongs in an event handler.

## Built, and Never Tried

| What | What was done instead |
|---|---|
| Matching with a live model (`llmMatcher`) | Mock models and prepared provider responses. No request has gone to a provider |
| The agent loop with a live model (`aiSdkAgent`) | Mock models, and a scripted one in the example's browser tests. How well a real model works with the tools and the instructions is not known |
| The example with an Anthropic or OpenAI key | The key goes to a local server that stands in for the provider |
| Claude Code with a real sign-in, answering in the example's web page | A stand-in program that prints the output Anthropic documents. The real one was asked for its version and its `--help`; nobody has signed in, and it has answered nothing |
| Claude Code and Codex as MCP hosts of the example | Claude Code 2.1.358 and Codex 0.180.0 accept the commands that `make start` prints, an address for the first and a stdio command for the second. On December 28, 2026, Claude Code opened and changed orders of the shop with a real model, and nobody has placed one through it. The authors have not seen Codex use the shop with a real model |
| Claude Desktop as an MCP host of the example | The command of the entry that `make start` prints was run by hand, with only `HOME` and the `PATH` of the entry, and answered with its tools. On December 27, 2026, the app showed an order as a card, and its buttons worked. On December 28, 2026, a press on **Place Order** was refused there: the app had started the command twice, and the press went to the other process than the one that made the card, which signed with a secret of its own. All MCP processes of the example now share one. On December 29, 2026, the press was taken there, although the app had started the command twice again. The tracker opened from the placed order, **Cancel Order** showed the question in the tracker's place, the tracker came back as cancelled, and a card heard of what another card did. Not seen there yet: whether the app can ask its user a question, a payment that is declined, and that the question [stays until the tracker has heard](../concepts/state-and-events.md#child-flows) of the answer, which is newer |
| The ChatGPT desktop app, Cursor, Visual Studio Code, Antigravity, Gemini CLI, Windsurf (Devin Desktop), Zed, Cline and goose as MCP hosts of the example | Nothing. [What to type or paste](../../examples/coffee-shop/README.md#connect-your-agent) follows the documentation of each, read on December 27, 2026 |
| MCP Apps in a real host, such as Claude or ChatGPT, past the order that was placed, tracked and cancelled in Claude Desktop | The official MCP SDK as the client, and the view in Chromium, Firefox and WebKit inside a small host page of our own |
| [Older cards](../guides/mcp-integration.md#older-cards) that close or collapse, in a real host | The views in one browser, in a small host page of our own. No host promises that its cards hear each other |
| [How much a model writes](../guides/mcp-integration.md#what-the-model-says) beside a card in the Claude desktop app, or in any host that draws the cards | Tests of the text it gets, and a measurement on December 28, 2026, with Claude Code as the host and a switch that made the server treat it as one with cards: 8 to 12 words under an open Flow. The Claude desktop app was tried the same day with earlier words and kept to one line. Later that day, with the words of today, the model wrote one line to the customer there: "Check the size and payment, then place your order above." More than these few lines was not seen |
| [A card that is drawn again](../guides/mcp-integration.md#when-a-host-draws-a-card-again), and the view state of a real host | The same small host page |
| Safari on a Mac or a phone, and Firefox on a phone | The browser tests run in Chromium, Firefox and WebKit, Safari's engine, on Linux, also in the size of a phone |
| React Native on a device, and on Android | The [app](../../examples/coffee-shop-native/README.md) ran in the iPhone simulator on December 26, 2026, with keywords. It also runs in Node, on React Native's own JavaScript and against the shop's real API, and Metro bundles it. [React Native and Native Apps](../guides/react-native-and-native-apps.md#what-was-tested) has the details |
| The runtime, the keyword matcher and the texts of IntentFlow on Hermes, past that one run | In the simulator an order was opened, changed and placed in words, and a question was answered. The rest runs in Node and in browsers, and the source is checked for functions that Hermes lacks |
| A screen reader | The roles, names, focus and live regions, in tests. Nobody has listened to a Flow |
| An AG-UI agent that is not ours, behind `agUiAgent` | Our own endpoint, and scripted streams |
| Runtimes other than Node, for the endpoint and the MCP server | They use nothing from Node, but Bun, Deno, edge workers and Next.js were not run |

The packages are not on npm yet.

If you try one of these, an [issue](https://github.com/oojacoboo/intentflow/issues) with what you found is
welcome, whether it worked or not.
