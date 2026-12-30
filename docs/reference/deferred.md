# Deferred

What version 0.1 leaves out, and why. The original design described most of it, so you may be looking for it.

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
| Code for Siri and for Gemini on Android: App Intents and AppFunctions | They are Swift and Kotlin in your own app, compiled in, and both systems still change | Write the intent or the function yourself, and open the Flow with `invoke`: [Siri and App Intents](../targets/siri-and-app-intents.md), [Android](../targets/android.md) |

Timers and actors inside a Flow's machine (`after`, `invoke`) are not on this list, because they are refused on
purpose: no machine runs between two events. Work belongs in an event handler.

The packages are not on npm yet.
