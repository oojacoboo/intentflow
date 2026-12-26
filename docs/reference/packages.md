# Packages

Five packages, all version 0.1.0, ES modules only, with their own types. They use your copies of `xstate`
(5.33 or later), `zod` (4.5 or later) and `react` (19), as peer dependencies, and need Node 22.12 or later where they run in
Node. `make test-packages` runs the packed packages twice: with current versions on Node 26, and with the lowest
version of each peer on Node 22.12. React Native is not among them.

| Package | Runs | What it is for |
|---|---|---|
| [`@intentflow/core`](#intentflowcore) | Anywhere | Flow definitions and the protocol's types |
| [`@intentflow/server`](#intentflowserver) | Your server | Intents, matching or an agent, hydration, handlers, the AG-UI endpoint |
| [`@intentflow/react`](#intentflowreact) | The client | The live Flows, and the hooks your components read |
| [`@intentflow/ui`](#intentflowui) | The client | Primitives, a theme and the Flow container; optional |
| [`@intentflow/mcp`](#intentflowmcp) | Your server, and a page inside an MCP host | The same Flows as MCP tools |

They are not on npm yet. [Getting Started](../getting-started.md#1-install-the-packages) shows how to pack
them from the repo.

`core` depends on nothing but its peers. `server` and `react` depend on `core` and on AG-UI, and not on each
other. `ui` knows nothing of Flows. `mcp` builds on `server`, and its view on `react`. Each takes any
version of the others that is compatible with its own, such as `^0.1.0`, so your app gets one copy of `core`.

The TypeScript source is published with each package, and the comments in it say more than one line can.

## @intentflow/core

[README](../../packages/core/README.md). One entry, `@intentflow/core`.

### Defining a Flow

| Name | What it is |
|---|---|
| `defineFlow` | Defines a Flow; throws a `FlowDefinitionError` when the definition cannot work |
| `FlowDefinition` | What `defineFlow` returns: `intentId`, entities, props schema, events, machine, permissions |
| `FlowConfig` | What `defineFlow` takes |
| `FlowMeta` | Title, description, category, display mode, and whether the Flow can be closed |
| `EventSchemas` | A payload schema for each event type; `null` for an event without a payload |
| `EmptySchema` | The entities of a Flow that declares none |
| `ObjectSchema` | A Zod 4 `z.object(...)`, classic or mini |

### Types From a Definition

| Name | What it is |
|---|---|
| `EventUnion` | The events of a schema map, to type a machine with |
| `FlowProps`, `FlowPropsInput` | What the component receives, and what a hydrator may return |
| `FlowEntities`, `FlowEntitiesInput` | The parsed entities, and what a caller may pass |
| `FlowEvent`, `FlowEventInput` | A client event as handlers see it, and as a component sends it |
| `FlowInternalEvent` | The events only the server raises |
| `FlowContext` | The machine's context |
| `FlowStateValue` | Every state value the machine can match |
| `BareEvent` | The names of the events that need no payload |
| `UntypedEvent` | An event of a Flow whose events the compiler does not know |
| `Dispatch` | The function that sends a client event |

### State Meta

| Name | What it is |
|---|---|
| `FlowStateMeta` | The `meta` type for `setup({ types })` |
| `FollowUpMeta` | On a final state: the Flow to suggest next |
| `ChildMeta` | On another state: the Flow the server runs as a child |

### Running a Machine

| Name | What it is |
|---|---|
| `startMachine` | Starts the machine with the hydrated props |
| `applyEvent` | Applies one event; one that is not accepted changes nothing |
| `acceptedEvents` | The client events the machine can take now |
| `canAccept` | Whether the machine takes this event now, guards included |
| `matchesState` | Whether a state value matches another, nested states included |
| `stateMeta` | The follow-up of a finished machine, or the child an active state asks for |
| `restoreMachine` | Reads back a stored machine |
| `restoreFromSnapshot` | Rebuilds the machine from what a client knows, to predict with |
| `MachineState` | Where an instance's machine stands, as plain JSON |
| `StateValue` | A state's name, or an object for nested states |
| `ResolvedStateMeta`, `ChildFlow` | What `stateMeta` returns, and the child in it |

### Checking Input

| Name | What it is |
|---|---|
| `parseClientEvent` | Turns what a client sent into an event the machine may see |
| `ClientEventResult` | What it returns: the event, or the code and the issues |
| `parseHandlerResult` | Checks what a handler returned |
| `HandlerResultCheck` | What it returns: the event and props, or the reason |
| `applyPatch` | Merges changed props into the current ones and validates the whole |
| `PatchResult` | What it returns: the props, or the issues |
| `assertPropsSchema` | Throws unless a schema is an object that survives JSON |
| `dropNullOptionals` | Drops a `null` where a field is optional and not nullable |
| `toToolInputSchema` | JSON Schema for a model's tool or an MCP input |
| `JsonObjectSchema` | A JSON Schema with an object at its root |
| `toIssues`, `SchemaIssue` | Zod's issues in a form that is safe to send |

### Permissions

| Name | What it is |
|---|---|
| `Session` | The caller, as your server resolved it |
| `FlowPermissions` | Who may use a Flow: `auth`, `roles`, `scopes`, `features` |
| `checkPermissions`, `PermissionCheck` | Compares the two, and what comes out |
| `parsePermissions` | Copies permissions, and throws for a rule that does not exist |

### Protocol

The [protocol pages](../protocol/overview.md) describe these messages.

| Name | What it is |
|---|---|
| `FlowSnapshot`, `flowSnapshotSchema` | Everything a client needs to render one instance |
| `ClientMessage`, `clientMessageSchema` | What a client puts into a run: an event, a dismissal, an invocation, a sync |
| `SeenInstance` | What the user had before them when they acted: `expectedRevision` and `pendingEventIds` of an event or a dismissal |
| `FlowErrorPayload`, `flowErrorPayloadSchema` | An error as it is sent |
| `ClarifyPayload`, `clarifyPayloadSchema` | A question to the user |
| `ClarifyOption` | One of its choices |
| `FollowUp` | A Flow the client can offer next |
| `RecoveryAction` | What the user can do about an error |
| `DisplayMode`, `DISPLAY_MODES` | `inline`, `modal`, `fullscreen`, `sheet` |
| `DismissReason`, `DismissRequestReason` | Why an instance ended, and why a client asks for it |
| `FLOW_ACTIVITY_TYPE` | The AG-UI activity type of a snapshot |
| `FLOW_ERROR_EVENT`, `CLARIFY_EVENT` | The AG-UI custom events of an error and a question |
| `CLIENT_MESSAGE_KEY` | The key in `forwardedProps` that holds the client message |
| `SHOWN_REVISIONS_KEY`, `shownRevisionsSchema` | The key that holds, with a prompt, the revision of each Flow on the screen, and its schema |
| `PENDING_EVENT_IDS_KEY`, `pendingEventIdsSchema` | The key that holds, with a prompt, the user's acts that had no answer yet, and its schema |
| `SNAPSHOT_VERSION` | The `v` of every snapshot |
| `toolName`, `createToolNameMap` | `order.place` as `order_place`, and the way back |

### Errors

The [error reference](../protocol/errors.md) lists the codes.

| Name | What it is |
|---|---|
| `FlowError`, `FlowErrorOptions` | An expected failure, with a message a user may read |
| `FlowDefinitionError` | A mistake in a definition, thrown while the application loads |
| `ERROR_CODES`, `ErrorCode`, `ErrorCategory` | Every code, and the kinds they fall into |
| `errorStatus` | The HTTP status of a code |

## @intentflow/server

[README](../../packages/server/README.md). Three entries. It uses nothing from Node.

### An Intent and Its Flow

| Name | What it is |
|---|---|
| `defineIntent` | Says how users ask for an intent: examples, keywords, limitations |
| `IntentConfig`, `IntentDefinition` | What it takes, and what it returns |
| `defineHydrator` | Produces the props from your own data |
| `HydrateInput`, `HydratorDefinition` | What `hydrate` receives, and what `defineHydrator` returns |
| `HydrationError`, `HydrationErrorOptions` | A Flow that cannot open for a reason the user can be told |
| `defineEventHandlers` | Server work for the client events and the ends of child Flows |
| `EventHandlers`, `EventHandler`, `HandlersDefinition` | The handlers by event, one of them, and what `defineEventHandlers` returns |
| `HandlerInput`, `HandlerResult` | What a handler receives, and what it may return |
| `HandledInstance` | The instance a handler runs for |
| `ChildDoneEvent` | What a parent receives when its child ends |
| `RegisteredHandler` | A handler as the Flow server calls it |

### Registry

| Name | What it is |
|---|---|
| `createRegistry`, `RegistryConfig` | Collects the Flows; throws when they do not fit together |
| `FlowRegistry` | The result; it cannot change afterwards |
| `FlowRegistration` | A Flow with its intent, hydrator and handlers, as you register it |
| `RegisteredFlow` | The same as the registry keeps it |
| `FlowFilter`, `ToolFilter` | Which Flows to list: by category, session or active Flow |
| `ToolDefinition` | A Flow as a model sees it |
| `SearchResult` | A hit of `registry.search` |
| `CapabilityManifest` | What the application can do, as JSON |

### Flow Server

| Name | What it is |
|---|---|
| `createFlowServer`, `FlowServerOptions` | Runs the Flows of a registry for clients that are not trusted |
| `FlowServer` | Its methods: `prompt`, `invoke`, `send`, `dismiss`, `sync`, `get`, `watch` |
| `PromptInput`, `InvokeInput`, `SendInput`, `DismissInput`, `SyncInput`, `GetInput` | What each of them takes |
| `WatchInput`, `WatchedOutput` | What `watch` takes, and what it yields: each change of a Flow that this process makes in a thread, whoever asked for it |
| `FlowOutput`, `StepName` | What they answer with, and the steps in it: `match`, `think`, `hydrate`, `handle` |
| `ErrorInfo` | What was being done when `onError` was called |

### Store

| Name | What it is |
|---|---|
| `InstanceStore` | Where instances live between requests; implement it for your database |
| `InstanceRecord` | One stored instance, as plain JSON |
| `ProcessedEvent` | A client event in the record's `processedEvents`: which revisions it led to, and its error if it failed |
| `createMemoryStore` | Keeps them in the process |

### Matching

| Name | What it is |
|---|---|
| `keywordMatcher` | Matches by keywords and examples, without a model |
| `embeddingMatcher`, `EmbeddingMatcherOptions`, `Embed` | Matches by similarity to the examples; `Embed` turns texts into vectors |
| `hybridMatcher`, `HybridMatcherOptions` | Asks a slow matcher only when the fast one is not sure |
| `IntentMatcher` | The interface of a matcher, which finds the intent that a message asks for |
| `MatchInput`, `MatchResult` | What it gets, and what it may answer |
| `IntentCandidate` | An intent with a confidence and entities |
| `ActiveFlow`, `ActiveFlowEvent` | The Flow the user is likely talking about, and an event it accepts |
| `ConversationMessage` | An earlier turn |

### Agent

[Agents](../guides/agents.md) explains these.

| Name | What it is |
|---|---|
| `FlowAgent` | The interface of an agent: answers a message in as many steps as it takes |
| `AgentTurn` | What it gets for one message: the text, the Flows, the tools, the settings that the server applies, and `write` |
| `AgentTool` | A tool that acts on the user's Flows |
| `AgentToolResult`, `AgentToolError` | What such a tool answers, and why it refused |
| `FlowDescription`, `FlowEventDescription` | A Flow and one of its events in the form a model reads |
| `ConsequentialEvents` | When the agent may send an event with consequences: `shown`, `never` or `always` |
| `hasConsequences`, `ConsequencesInput` | Whether an event, or closing a Flow, can run a handler that may change something |
| `openingHasConsequences` | Whether opening a Flow can, because its first state starts a child Flow |
| `createWording`, `Wording` | What to call the fields of an input in a question to the user, from its JSON Schema |

### AG-UI

| Name | What it is |
|---|---|
| `createAgentHandler`, `AgentHandlerOptions` | The endpoint: takes a `Request`, returns a `Response` |
| `CorsOptions` | Which other origins may call it |
| `createLocalAgent`, `LocalAgentOptions` | An AG-UI agent in the same process, for tests, or for a page that runs its Flow server itself |
| `runAgent` | One run as an async iterable of events, for other transports |
| `AgUiEvent` | One of those events |

### @intentflow/server/ai-sdk

Needs the AI SDK (`ai`, version 7).

| Name | What it is |
|---|---|
| `aiSdkAgent`, `AiSdkAgentOptions` | An agent that runs a language model in a loop, with your own tools beside the Flows |
| `ToolAsker` | What a `tools` function gets: the `session` and the `threadId` of the message |
| `AiSdkAgentSettings` | The AI SDK's call settings that it passes on |
| `llmMatcher`, `LlmMatcherOptions` | Asks a language model what a message means |
| `aiSdkEmbed` | The `embed` function on an AI SDK embedding model |

### @intentflow/server/a2ui

Publishes Flows to a host that renders [A2UI](https://a2ui.org) v1.0 and has your components registered.

| Name | What it is |
|---|---|
| `flowsToA2uiCatalog`, `A2uiCatalog`, `A2uiComponentSchema` | The registry as an A2UI catalog, with one component for each Flow |
| `a2uiComponentName` | `order.place` as `OrderPlace` |
| `flowSnapshotToA2ui`, `A2uiActivityContent` | An instance as a surface |
| `A2uiMessage`, `CreateSurfaceMessage`, `DeleteSurfaceMessage` | The messages in it |
| `a2uiActionToClientMessage` | A component's action as a client message |
| `A2UI_ACTIVITY_TYPE`, `A2UI_ACTION_NAME` | The activity type, and the name of the action |

## @intentflow/react

[README](../../packages/react/README.md). Two entries. It uses no DOM API and does not import `react-dom`.

### Client

| Name | What it is |
|---|---|
| `createAgUiClient`, `AgUiClientOptions`, `AgUiClient` | A client for an AG-UI endpoint or agent |
| `createFlowClient`, `FlowClientOptions`, `ConnectedFlowClient` | A client over a transport of your own |
| `FlowClient` | Holds the live Flows and sends what the user does; `stop` ends an answer |
| `FlowClientState` | Flows, messages, tool calls, `status`, `isAnswering`, clarification, errors, pending |
| `ChatMessage` | An entry of the transcript |
| `ToolCall` | A tool that the server's matcher or agent used: its input, status and result |
| `FlowClientEvent`, `InvokeOptions` | What `send` and `invoke` take |
| `FlowTransport`, `TransportRequest`, `TransportOutput` | The function under a client, what it is asked, and what it passes on |

### Rendering

| Name | What it is |
|---|---|
| `createClientRegistry`, `ClientRegistry` | Which component renders the Flow of which intent |
| `FlowComponent` | Such a component; it takes no props |
| `IntentFlowProvider`, `IntentFlowProviderProps` | Gives the client and the registry to everything inside |
| `FlowHost`, `FlowHostProps` | Renders the live Flows |
| `FlowHostContainerProps` | What it gives the component that presents a Flow |
| `FlowRenderer`, `FlowRendererProps` | Renders one instance |
| `FlowProvider`, `FlowProviderProps` | Gives the hooks one instance, around markup of your own |
| `FlowErrorBoundary`, `FlowErrorBoundaryProps` | Keeps a component that throws from taking the page with it |
| `FlowErrorFallback`, `FlowErrorFallbackProps` | What is shown then |
| `UnknownFlowFallback` | What is shown for a Flow without a component |
| `FlowFallbacks` | Your own versions of these |
| `FlowPlatform` | `web`, `native` or `mcp` |

### Hooks

| Name | What it is |
|---|---|
| `useIntentFlow`, `IntentFlow` | The whole client: transcript, live Flows, and what the user can ask for |
| `useFlowProps` | The props the server hydrated |
| `useFlowState`, `FlowState` | State, context, tags, accepted events, `pending`, and `matches`, `can`, `hasTag` |
| `useFlowDispatch` | Sends an event; resolves to `true` when it was applied |
| `useFlowError` | The Flow's last error |
| `useFlow`, `FlowInstance` | The instance, `dismiss` and the follow-up |
| `useRenderContext`, `RenderContext` | Platform, display mode, and whether handlers run |

### @intentflow/react/testing

| Name | What it is |
|---|---|
| `FlowTestProvider`, `FlowTestProviderProps` | Renders a component as one Flow that runs in memory |
| `createTestClient`, `TestFlowOptions`, `TestFlowClient` | The client behind it, for a test that reads or drives it |
| `TestHandlers`, `TestHandler`, `TestHandlerResult` | Handlers in place of the server's |
| `TestFlowState` | A state to start in |

## @intentflow/ui

[README](../../packages/ui/README.md). One entry, `@intentflow/ui`, with one build for the web and an
experimental one for React Native, which export the same names. A bundler picks the build by the package's export
conditions. [React Native and Native Apps](../guides/react-native-and-native-apps.md) says what works there.

### Components

| Name | What it is |
|---|---|
| `Stack`, `XStack`, `YStack`, `StackProps` | A column or a row of children |
| `Text`, `TextProps`, `TextVariant` | Text: `body`, `heading`, `label`, `caption`, `bold` |
| `Button`, `ButtonProps`, `ButtonVariant` | An action: `primary`, `secondary`, `destructive`, `ghost` |
| `Card`, `CardProps`, `CardVariant` | A bordered group: `default`, `subtle`, `highlight`, `success`, `error` |
| `Input`, `InputProps` | A text field with its label and error message |
| `List`, `ListProps` | A list from `items` |
| `Table`, `TableProps`, `TableColumn` | Rows and columns with header cells |
| `Link`, `LinkProps` | A link to a URL |
| `Separator`, `SeparatorProps` | A line between groups |
| `Spinner`, `SpinnerProps` | Progress |
| `FlowContainer`, `FlowContainerProps`, `DisplayMode` | Presents a Flow inline, or as a modal, sheet or fullscreen; for `FlowHost`. [Your Own Look](../../packages/ui/README.md#your-own-look) lists its class names |
| `CloseButtonProps` | What `FlowContainer` gives your own Close button, its prop `closeButton` |
| `OverlayHost`, `OverlayHostProps`, `SafeAreaInsets` | Goes around `FlowHost` in React Native, so that overlays keep their state; does nothing on the web |

### Theme

| Name | What it is |
|---|---|
| `createTheme` | The default theme with tokens replaced or added |
| `defaultTheme` | The tokens used without a `ThemeProvider` |
| `ThemeProvider`, `ThemeProviderProps` | Applies a theme to what is inside it |
| `Theme`, `ThemeOf` | Any theme, and the type of the one `createTheme` returns |
| `Register`, `RegisteredTheme` | Where you register your theme's type, and the type in use |
| `Token`, `Scale` | A token's name such as `$primary`, and the five scales |

### Style and Accessibility

| Name | What it is |
|---|---|
| `StyleProps`, `TextStyleProps` | The style props every primitive takes, and those for text |
| `Color`, `Space`, `Length` | What a color, a distance and a percentage may be |
| `AccessibilityProps`, `AccessibilityRole` | Label, role, hint and `testID` |
| `Platform`, `PlatformInfo` | `Platform.OS`: `web`, `ios` or `android` |

## @intentflow/mcp

[README](../../packages/mcp/README.md). Two entries: `@intentflow/mcp` for the server, `@intentflow/mcp/view`
for the page inside the host.

| Name | What it is |
|---|---|
| `createMcpServer`, `McpServerOptions` | Serves a Flow server's Flows as MCP tools |
| `FlowMcpServerFactory` | What it returns: makes the server of one connection or request |
| `McpCaller` | What `resolveSession` and `resolveThread` receive: `authInfo` and `request` |
| `FlowViewResource` | The page, and what it asks of the host |

### @intentflow/mcp/view

| Name | What it is |
|---|---|
| `mountFlowView`, `FlowViewOptions` | Shows the Flow that a tool opened |
| `FlowView` | What it returns: `unmount` |
