# Deferred and Untested

What version 0.1 leaves out, why, and what nobody has tried yet. The original design described most of the first
list, so you may be looking for it.

## Not Built

| Left out | Why | Instead |
|---|---|---|
| WebSocket transport, and push from the server between runs | AG-UI's bindings are HTTP, and every action is a short request, so nothing has to stay open | Send a `sync` on a timer, or give the Flow a `REFRESH` event, as `order.track` has |
| Protobuf encoding | AG-UI defines it, but server-sent events are enough for snapshots of this size, and can be read in the browser's tools | Server-sent events, whatever the `Accept` header asks for |
| Version negotiation | A snapshot has a version (`v`), and a client refuses one it does not know. Nothing has needed more yet | Release servers that older clients can still read: add optional props, do not rename them |
| Migrations of props and state | Converting old props is not enough when the state machine has changed too | Instances whose state is gone are hidden and reported to `onError`. Keep old states while instances live |
| Registry change events, reloading at runtime | The registry cannot change after it is created, so every process offers the same Flows | Restart the process |
| Finding Flows by scanning folders | It needs a file system, which edge workers and browsers do not have, and types do not survive it | Import each Flow and list it, in two places |
| A2A, the protocol between agents | The original design named it beside MCP and HTTP, without saying what a Flow would be there | An agent can open Flows through [MCP](../guides/mcp-integration.md), or speak AG-UI to the [endpoint](../protocol/transport.md) |
| Pictures and files in a message | No matcher takes them, and an entity is JSON. The parts of a message that are not text are [dropped](../protocol/messages.md#prompts) | Upload the file through your own application, and give the Flow its id |
| Labels, descriptions and icons of categories | A category is a name that groups Flows. How it looks belongs to the application | Map the names of `getCategories()` to your own labels and icons, and list the Flows of one with `getFlows({ category })` |
| Metrics | The original design counted and timed matches and events. What to count, and where to send it, is the application's | `onError` receives every fault of your code. The outputs of `flows.prompt` have the choice of the matcher with its confidence (`selection`), and the start and end of each step (`step`) |
| Render `priority` | The design never said what a client should do with it | Choose the `displayMode`: an overlay takes the user's attention, an inline Flow does not |
| Platform actions: biometrics, camera, location, share, haptics | They belong to the application, and each platform asks for permission in its own way | Call the platform in your component, then send an event with the result. The server must not trust that a check was made on the device |
| AG-UI interrupts, which demand an answer | While one is open, the client can send nothing else in that thread, not even a prompt | A Flow in a waiting state, or a [child Flow](../concepts/state-and-events.md#child-flows). The user can answer it or do something else |
| An agent that starts by itself, after a click or at a time | A run of the agent answers what a user wrote. A click goes to the Flow and costs no model call | The agent reads the Flows as they are with the next message. For a next step, give the Flow a [follow-up](../concepts/state-and-events.md#follow-ups) |
| A running shop on [intentflow.ing](https://intentflow.ing) | The website has the home page and the documentation, and nothing that needs a server or a model | Run [the example](../../examples/coffee-shop/README.md) on your computer, with `make init` and `make start` |
| Codex as what answers in the example's web page | It has no documented option that takes away all its own tools, such as the one that edits files | Codex can use the shop [through MCP](../../examples/coffee-shop/README.md#connect-your-agent) |
| Tools that ask for approval (`needsApproval`) in `aiSdkAgent` | A Flow is what asks the user here | Make a Flow of what needs a yes |
| XState 6 | It was still in beta when this was written | XState 5, from 5.33 |
| Store adapters for databases | Only the interface and the memory store exist | Implement [five methods](../guides/deployment.md#the-store) |
| Clients in Swift and Kotlin | The React client came first | The [protocol](../protocol/overview.md) is written for whoever builds one |

Timers and actors inside a Flow's machine (`after`, `invoke`) are not on this list, because they are refused on
purpose: no machine runs between two events. Work belongs in an event handler.

## Built, and Never Tried

| What | What was done instead |
|---|---|
| Matching with a live model (`llmMatcher`) | Mock models and stubbed provider responses. No request has gone to a provider |
| The agent loop with a live model (`aiSdkAgent`) | Mock models, and a scripted one in the example's browser tests. How well a real model works with the tools and the instructions is not known |
| The example with an Anthropic or OpenAI key | The key goes to a local server that stands in for the provider |
| Claude Code with a Claude subscription, in the example's web page | A stand-in program that prints the output Anthropic documents. The real one was asked for its version and its `--help`; nobody has signed in, and it has answered nothing |
| Claude Code and Codex as MCP hosts of the example | Claude Code 2.1.358 and Codex 0.180.0 accept the commands that `make start` prints, an address for the first and a stdio command for the second. Neither has used the shop |
| Claude Desktop as an MCP host of the example | Nothing. The entry that `make start` prints follows the documentation |
| MCP Apps in a real host, such as Claude or ChatGPT | The official MCP SDK as the client, and the view in Chromium, Firefox and WebKit inside a small host page of our own |
| Safari on a Mac or a phone, and Firefox on a phone | The browser tests run in Chromium, Firefox and WebKit, Safari's engine, on Linux, also in the size of a phone |
| React Native on a device or in a simulator | See [React Native and Native Apps](../guides/react-native-and-native-apps.md) for what the native entry was tested with |
| More than one server process | One process. Tests run two Flow servers in it that share a store, and one that takes over where the other stopped |
| Runtimes other than Node | The server uses nothing from Node, but Bun, Deno, edge workers and Next.js were not run |

The packages are not on npm yet.

If you try one of these, an [issue](https://github.com/oojacoboo/intentflow/issues) with what you found is
welcome, whether it worked or not.
