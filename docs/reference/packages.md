# Packages

Five packages, all version 0.1.0, ES modules only, with their own types. They use your copies of `xstate`
(5.33 or later), `zod` (4.5 or later) and `react` (19), as peer dependencies, and need Node 22.12 or later where they run in
Node. `make test-packages` runs the packed packages twice: with current versions on Node 26, and with the lowest
version of each peer on Node 22.12. React Native is not among them.

| Package | Runs | What it is for |
|---|---|---|
| [`@intentflow/core`](#intentflowcore) | Anywhere | Flow definitions, and the runtime that holds and runs Flows |
| [`@intentflow/react`](#intentflowreact) | The client | The hooks your components read, and the way to an endpoint for a model |
| [`@intentflow/ui`](#intentflowui) | The client | Primitives, a theme and the Flow container; optional |
| [`@intentflow/server`](#intentflowserver) | Your server, when a model answers on your page | The endpoint that asks the model |
| [`@intentflow/mcp`](#intentflowmcp) | Your server, and a page inside an MCP host | The same Flows as MCP tools |

They are not on npm yet. [Getting Started](../getting-started.md#1-install-the-packages) shows how to pack
them from the repo.

`core` depends on nothing but its peers. `react` and `server` depend on `core` and on AG-UI, and not on each
other. `ui` knows nothing of Flows. `mcp` builds on `core`, and its view on `react`. Each takes any
version of the others that is compatible with its own, such as `^0.1.0`, so your app gets one copy of `core`.

The TypeScript source is published with each package, and the comments in it say more than one line can.

## @intentflow/core

[README](../../packages/core/README.md). Three entries: `@intentflow/core` for definitions,
[`@intentflow/core/runtime`](#intentflowcoreruntime) for the client and all that runs Flows, and
[`@intentflow/core/a2ui`](#intentflowcorea2ui) for a host that renders A2UI. The first does not load the other two, so a
module that only defines a Flow stays small.

### Defining a Flow

| Name | What it is |
|---|---|
| `defineFlow` | Defines a Flow; throws a `FlowDefinitionError` when the definition cannot work |
| `FlowDefinition` | What `defineFlow` returns: `intentId`, entities, props schema, events, machine, permissions |
| `FlowConfig` | What `defineFlow` takes |
| `FlowMeta` | Title, description, category, display mode, whether the Flow can be closed, and when it collapses (`collapseOn`) |
| `CollapseOn` | `same-flow`, `any-flow`, `never`: which newer Flow makes this one [collapse](../concepts/flows.md#when-a-flow-collapses) |
| `FlowAbout` | The `about` of a definition: which [record of your API](../../packages/core/README.md#records-of-your-api) the Flow is about, so that it shows it as it is now |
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
| `FlowInternalEvent` | The events only a handler raises |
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
| `ChildMeta` | On another state: the Flow that opens as a child |

### Running a Machine

| Name | What it is |
|---|---|
| `startMachine` | Starts the machine with the hydrated props |
| `applyEvent` | Applies one event; one that is not accepted changes nothing |
| `acceptedEvents` | The client events the machine can take now |
| `canAccept` | Whether the machine takes this event now, guards included |
| `matchesState` | Whether a state value matches another, nested states included |
| `stateMeta` | The follow-up of a finished machine, or the child an active state asks for |
| `restoreMachine` | Reads back a machine that was kept as JSON |
| `restoreFromSnapshot` | Rebuilds the machine from a snapshot |
| `MachineState` | Where an instance's machine stands, as plain JSON |
| `StateValue` | A state's name, or an object for nested states |
| `ResolvedStateMeta`, `ChildFlow` | What `stateMeta` returns, and the child in it |

### Checking Input

| Name | What it is |
|---|---|
| `parseClientEvent` | Turns what a component sent into an event the machine may see |
| `ClientEventResult` | What it returns: the event, or the code and the issues |
| `parseHandlerResult` | Checks what a handler returned |
| `HandlerResultCheck` | What it returns: the event and props, or the reason |
| `applyPatch` | Merges changed props into the current ones and validates the whole |
| `PatchResult` | What it returns: the props, or the issues |
| `assertPropsSchema` | Throws unless a schema is an object that survives JSON |
| `dropNullOptionals` | Drops a `null` where a field is optional and not nullable |
| `toToolInputSchema` | JSON Schema for a model's tool or an MCP input |
| `toPayloadSchema` | The same for the payload of an event, without the title that is for the user. Undefined for an event that is sent by its name alone |
| `takesPayload` | Whether an event has fields: not with `null`, and not with an empty object |
| `JsonObjectSchema` | A JSON Schema with an object at its root |
| `toIssues`, `SchemaIssue` | Zod's issues in a form that is safe to send |

### Permissions

| Name | What it is |
|---|---|
| `Session` | The user, as your application knows them: `userId`, `roles`, `scopes`, `features` |
| `FlowPermissions` | To whom a Flow is offered: `auth`, `roles`, `scopes`, `features`. [It protects nothing](../guides/your-api.md) |
| `checkPermissions`, `PermissionCheck` | Compares the two, and what comes out |
| `parsePermissions` | Copies permissions, and throws for a rule that does not exist |

### Snapshots and Questions

The [protocol pages](../protocol/overview.md) describe these.

| Name | What it is |
|---|---|
| `FlowSnapshot`, `flowSnapshotSchema` | Everything that is needed to show one open Flow |
| `RecordReference` | One record of your API, such as `{ record: 'order', id: '1001' }`: the `about` of a snapshot, and what `refresh` takes |
| `SNAPSHOT_VERSION` | The `v` of every snapshot |
| `ClarifyPayload`, `clarifyPayloadSchema` | A question to the user |
| `ClarifyOption` | One of its choices |
| `FlowErrorPayload`, `flowErrorPayloadSchema` | An error as plain JSON |
| `RecoveryAction` | What the user can do about an error |
| `FollowUp` | A Flow that can be offered next |
| `DisplayMode`, `DISPLAY_MODES` | `inline`, `modal`, `fullscreen`, `sheet` |
| `DismissReason`, `DismissRequestReason` | Why a Flow ended, and why your page asks for it |
| `toolName`, `createToolNameMap` | `order.place` as `order_place`, and the way back |

### Errors

The [error reference](../protocol/errors.md) lists the codes.

| Name | What it is |
|---|---|
| `FlowError`, `FlowErrorOptions` | An expected failure, with a message a user may read |
| `FlowDefinitionError` | A mistake in a definition, thrown while the application loads |
| `ERROR_CODES`, `ErrorCode`, `ErrorCategory` | Every code, and the kinds they fall into |
| `errorStatus` | The HTTP status of a code |

### @intentflow/core/runtime

What holds Flows and runs them. It uses no DOM API and nothing from Node.

#### An Intent and Its Flow

| Name | What it is |
|---|---|
| `defineIntent` | Says how users ask for an intent: examples, keywords, limitations, and how well a request has to fit (`minimumConfidence`, `whenUnmatched`) |
| `IntentConfig`, `IntentDefinition` | What it takes, and what it returns |
| `WhenUnmatched` | `ask` or `proceed`, when part of a request has no place |
| `defineHydrator` | Produces the props, from your API |
| `HydrateInput`, `HydratorDefinition` | What `hydrate` receives, with the words that had no place (`unmatched`), and what `defineHydrator` returns |
| `HydrationError`, `HydrationErrorOptions` | A Flow that cannot open for a reason the user can be told |
| `defineEventHandlers` | What calls your API for an event of the user, or for the end of a child Flow |
| `EventHandlers`, `EventHandler`, `HandlersDefinition` | The handlers by event, one of them, and what `defineEventHandlers` returns |
| `HandlerInput`, `HandlerResult` | What a handler receives, and what it may return |
| `HandledInstance` | The open Flow that a handler runs for |
| `ChildDoneEvent` | What a parent receives when its child ends |
| `RegisteredHandler` | A handler as the runtime calls it |

#### Registry

| Name | What it is |
|---|---|
| `createRegistry`, `RegistryConfig` | Collects the Flows; throws when they do not fit together |
| `RecordReader` | How your API is asked for one record, in the `readers` of a registry. A Flow about a record needs one |
| `FlowRegistry` | The result; it cannot change afterwards |
| `FlowRegistration` | A Flow with its intent, hydrator and handlers, as you register it |
| `RegisteredFlow` | The same as the registry keeps it |
| `FlowFilter`, `ToolFilter` | Which Flows to list: by category, session or active Flow |
| `ToolDefinition` | A Flow as a model sees it |
| `SearchResult` | A hit of `registry.search` |
| `CapabilityManifest` | What the application can do, as JSON |

#### Client

| Name | What it is |
|---|---|
| `createFlowClient`, `FlowClientOptions` | Holds the conversation and its Flows, and runs them |
| `FlowClient` | Its methods: `prompt`, `stop`, `invoke`, `send`, `dismiss`, `refresh`, `clear`, `getState`, `getRecords`, `subscribe` |
| `FlowClientState` | Flows, messages, tool calls, `status`, `isAnswering`, clarification, errors, pending |
| `ChatMessage` | An entry of the conversation |
| `ToolCall` | A tool that the matcher or the agent used: its input, status and result |
| `FlowClientEvent`, `InvokeOptions` | What `send` and `invoke` take |
| `awaitsParent` | Whether a child Flow has ended, and stays only until its parent [has taken the end](../concepts/state-and-events.md#child-flows) |
| `FlowStorage` | Where the conversation can [outlast a reload](../concepts/state-and-events.md#after-a-reload): `sessionStorage`, `AsyncStorage`, or your own |

#### Engine

What the client is built on: Flows without a conversation. `@intentflow/mcp` uses it. You need it for a program of your
own that runs Flows in another way.

| Name | What it is |
|---|---|
| `createFlowEngine`, `FlowEngineOptions` | Holds open Flows in memory, and checks and runs what is asked of them |
| `FlowEngine` | Its methods: `check`, `open`, `send`, `dismiss`, `getSnapshots`, `getRecords`, `subscribe` |
| `OpenRequest`, `SendRequest` | What `open` and `send` take, and `check` |
| `ErrorInfo` | What was being done when `onError` was called, such as `send`, or `read` for a record |
| `FlowRecord` | An open Flow as plain JSON, for whoever keeps it or passes it on |
| `createRunner`, `FlowRunner` | Runs the hydrators, handlers and readers of a registry. Another runner can call them in another process, as the view of an MCP host does |
| `HydrateRequest`, `HandleRequest`, `ReadRequest`, `Hydrated` | What a runner gets, and the props it answers with. One without `read` asks for no record again |
| `runHydrator`, `runHandler`, `RunLimits` | Run one of them within a time, with errors that a user may read |
| `isClearRefusal` | Whether what a handler threw says that nothing was done. A lost connection does not |
| `withTimeLimit`, `TimeLimitOptions`, `assertDelay` | Runs any work within a time, and the check of such a number |
| `untilAborted` | Waits for some work until a signal ends the waiting |

#### Matching

| Name | What it is |
|---|---|
| `keywordMatcher` | Matches by keywords and examples, without a model |
| `embeddingMatcher`, `EmbeddingMatcherOptions`, `Embed` | Matches by similarity to the examples; `Embed` turns texts into vectors |
| `hybridMatcher`, `HybridMatcherOptions` | Asks a slow matcher only when the fast one is not sure |
| `IntentMatcher` | The interface of a matcher, which finds the intent that a message asks for |
| `MatchInput`, `MatchResult` | What it gets, and what it may answer |
| `IntentCandidate` | An intent with a confidence, entities, and what they do not hold (`unmatched`) |
| `ActiveFlow`, `ActiveFlowEvent` | The Flow the user is likely talking about, and an event it accepts. `refusalOf` tells whether it would refuse an event with these values |
| `ConversationMessage` | An earlier message |

#### Agent

[Agents](../guides/agents.md) explains these.

| Name | What it is |
|---|---|
| `FlowAgent` | The interface of an agent in the client: answers a message in as many steps as it takes |
| `AgentTurn` | What it gets for one message: the text, the earlier messages, the number of the conversation, the Flows, the tools, `write` and `runTool` |
| `AgentTool` | A tool that acts on the user's Flows |
| `AgentToolResult`, `AgentToolError` | What such a tool answers, with what to tell the user about it (`notice`), and why it refused |
| `FlowDescription`, `FlowEventDescription` | A Flow and one of its events in the form a model reads |
| `ConsequentialEvents` | When words may send an event with consequences: `shown`, `never` or `always` |
| `hasConsequences`, `ConsequencesInput`, `FlowReader` | Whether an event, or closing a Flow, can run a handler that may change something |
| `openingHasConsequences` | Whether opening a Flow can, because its first state starts a child Flow |
| `Decision` | What `onDecision` receives: a request, the limit that applied and the outcome. See [When a Request Does Not Fit](../guides/ai-orchestration.md#when-a-request-does-not-fit) |
| `Reading` | How well a request fits: `confidence` and `unmatched` |

#### For Tools of Your Own

For a matcher on a model, or a program that gives the Flows to a model in another way. The packages `server` and `mcp` are
built with these.

| Name | What it is |
|---|---|
| `withReading`, `takeReading`, `READING_FIELDS` | Adds the two fields of a `Reading` to the input schema of a tool, takes them out of the input, and their names |
| `leftOver` | A sentence for the model about what went on without a place |
| `withReplaces`, `takeReplaces`, `REPLACES_OVER_MCP` | The same for the field `replaces`, and its description for a model in an MCP host |
| `clarificationSchema`, `readClarification` | The input schema of a tool that asks the user, and the question from such an input |
| `oneOfTools` | The names of tools as a schema |
| `recordOf` | A value as an object, and an empty one when it is none |
| `askToOpen`, `askToDo`, `AnswerFlow` | The questions "Do you want to open Place Order?" and "Do you want to do this in Place Order?", and a Flow that an answer opens |
| `notPossibleNow` | "That is not possible in Place Order as it is now, so I have not changed anything.", for an event that the open Flow would refuse |
| `eventLabel` | The words of a button for an event: `ADD_TO_ORDER` is "Add to Order" |
| `createWording`, `Wording` | What to call the fields of an input in a question to the user, from its JSON Schema |
| `inputDoesNotFit` | What a model reads when its input does not fit a tool |
| `withoutDemands` | The input schema of a tool without what makes a field required, for a model that may leave some out |
| `CLARIFY_TOOL`, `DISMISS_TOOL`, `EVENT_TOOL_PREFIX` | Names of the tools beside those of the Flows |
| `shorten`, `MAXIMUM_SCREEN` | Cuts a text for a model and says so in it, and how much of a Flow a model reads |

### @intentflow/core/a2ui

Publishes Flows to a host that renders [A2UI](https://a2ui.org) v1.0 and has your components registered.

| Name | What it is |
|---|---|
| `flowsToA2uiCatalog`, `A2uiCatalog`, `A2uiComponentSchema` | The registry as an A2UI catalog, with one component for each Flow |
| `a2uiComponentName` | `order.place` as `OrderPlace` |
| `flowSnapshotToA2ui`, `A2uiActivityContent` | A snapshot as a surface |
| `A2uiMessage`, `CreateSurfaceMessage`, `DeleteSurfaceMessage` | The messages in it |
| `a2uiActionToEvent` | What the user pressed in a surface, for `send` of your client |
| `A2UI_ACTIVITY_TYPE`, `A2UI_ACTION_NAME` | The activity type, and the name of the action |

## @intentflow/react

[README](../../packages/react/README.md). Two entries. It uses no DOM API and does not import `react-dom`.

### Client and Agent

| Name | What it is |
|---|---|
| `createFlowClient`, `FlowClientOptions`, `FlowClient`, `FlowClientState`, `ChatMessage`, `ToolCall`, `FlowClientEvent`, `InvokeOptions` | The [client](#client) of `@intentflow/core/runtime`, passed on so that a page needs one import |
| `agUiAgent`, `AgUiAgentOptions` | An agent for the client that asks an endpoint over AG-UI, such as `createAgentHandler`, and carries out what it calls |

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
| `useIntentFlow`, `IntentFlow` | The whole client: the conversation, its Flows, and what the user can do |
| `useFlowProps` | The props from the hydrator |
| `useFlowState`, `FlowState` | State, context, tags, accepted events, `pending`, and `matches`, `can`, `hasTag` |
| `useFlowDispatch` | Sends an event; resolves to `true` when it was applied |
| `useFlowError` | The Flow's last error |
| `useFlow`, `FlowInstance` | The instance, `dismiss` and the follow-up |
| `useRenderContext`, `RenderContext` | Platform, display mode, and whether the page is live and not static HTML |
| `useCollapsedFlows` | Which Flows of a conversation [are collapsed](../concepts/rendering.md#collapsing-older-flows), by a newer one of the same intent or about the same record, and `toggle` for a press on the line of one. `onToggle` and `onForget` let you [keep what the user chose](../concepts/rendering.md#keeping-the-users-choice) |

### @intentflow/react/testing

| Name | What it is |
|---|---|
| `FlowTestProvider`, `FlowTestProviderProps` | Renders a component as one Flow that runs in memory |
| `createTestClient`, `TestFlowOptions`, `TestFlowClient` | The client behind it, for a test that reads or drives it. A `session` signs a user in |
| `TestHandlers`, `TestHandler`, `TestHandlerResult` | Handlers in place of the ones that call your API |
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

## @intentflow/server

[README](../../packages/server/README.md). Two entries. It uses nothing from Node, and holds no Flow.

| Name | What it is |
|---|---|
| `createAgentHandler`, `AgentHandlerOptions` | The [endpoint](../guides/deployment.md#the-endpoint): takes a `Request`, returns a `Response` |
| `CorsOptions` | Which other origins may call it |
| `ModelAgent` | What answers one step of a message: `aiSdkAgent`, or [one of your own](../guides/agents.md#an-agent-on-another-sdk) |
| `ModelStep`, `StepMessage` | What it gets for a step, and a message in it |
| `agentInstructions` | What IntentFlow tells a model about Flows, for the start of your own instructions |

### @intentflow/server/ai-sdk

Needs the AI SDK (`ai`, version 7).

| Name | What it is |
|---|---|
| `aiSdkAgent`, `AiSdkAgentOptions` | The `ModelAgent` on the AI SDK, with your own tools beside the Flows |
| `ToolAsker` | What a `tools` function gets: the `session` of the request |
| `AiSdkAgentSettings` | The AI SDK's call settings that it passes on |
| `llmMatcher`, `LlmMatcherOptions` | Asks a language model what a message means, [behind a route of yours](../guides/ai-orchestration.md#a-model-behind-a-route) |
| `aiSdkEmbed` | The `embed` function on an AI SDK embedding model |

## @intentflow/mcp

[README](../../packages/mcp/README.md). Two entries: `@intentflow/mcp` for the server, `@intentflow/mcp/view`
for the page inside the host.

| Name | What it is |
|---|---|
| `createMcpServer`, `McpServerOptions` | Offers the Flows of a registry as MCP tools. `describeFlow` gives the question before an event with consequences words of your own. `describeForModel` and `instructions` are [what the model reads](../guides/mcp-integration.md#your-own-words) of a Flow and of your application. `describeForModel` also names what it has to tell the user, and its second argument, `{ presentation }`, says whether they see a card |
| `FlowMcpServerFactory` | What it returns: makes the server of one connection or request |
| `McpCaller` | What `resolveSession` and a function for `registry` receive: `authInfo` and `request` |
| `FlowViewResource` | The page, and what it asks of the host |

### @intentflow/mcp/view

| Name | What it is |
|---|---|
| `mountFlowView`, `FlowViewOptions` | Shows the Flow that a tool opened, and runs it. With a `strip`, [older cards](../guides/mcp-integration.md#older-cards) collapse, and `ended` says what became of a finished one that was closed. `describeForModel` words what the card reports to the model, with `{ presentation: 'card' }` as its second argument |
| `FlowViewStripProps` | What the `strip` gets: `snapshot`, `isCollapsed`, `onToggle` |
| `FlowView` | What it returns: `unmount` |
