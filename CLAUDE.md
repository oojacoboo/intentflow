# IntentFlow

A TypeScript framework that finds the intent a user's message asks for and opens the Flow that gets it done: the
steps a person goes through, on screens of the application's own. The Flow runs in the client and calls the application's API. This file is for coding agents working in this repo. The [README](README.md)
says what the framework is, and [docs/](docs/README.md) how it works.

## Layout

| Path | What |
|---|---|
| `packages/core` | Flow definitions, the pure machine functions, snapshots and their schemas, errors. `./runtime` (`src/runtime`) holds and runs Flows: registry, engine, client, storage, matchers (`matching`), the agent turn and its toolbox (`agent`). `./a2ui` |
| `packages/server` | The AG-UI endpoint for a model, which stores nothing; `./ai-sdk` with `aiSdkAgent`, `llmMatcher` and `aiSdkEmbed` |
| `packages/react` | Provider, host and hooks, and `agUiAgent`, which asks an endpoint; `./testing` |
| `packages/ui` | Primitives, theme and `FlowContainer`: `src/web` and `src/native`, with shared types |
| `packages/mcp` | MCP server for the Flows, which keeps none, and `./view` for the page inside a host, which holds and runs them |
| `examples/coffee-shop` | The example app, its MCP server and the Playwright suite. It runs on a developer's computer only and is not on intentflow.ing. `shop` is the shop itself and the client of its API, `server/api.ts` that API with its rules, `flows/registry.ts` the Flows, `components` the shop's own design in plain React and CSS, `setup` the questions of `make configure`, `server/agent.ts` what answers, `server/program` the bridge to Claude Code |
| `examples/coffee-shop-native` | The same shop as a React Native app for Expo Go, against the same API. It imports the registry of the Flows and draws its own components |
| `docs` | The documentation, as plain Markdown |
| `site` | The VitePress website, and the checks behind `make check-docs` |
| `inf` | Dockerfile, compose file and the scripts behind the Makefile |

## Commands

**Docker only.** Never run `node`, `npm`, `pnpm`, `npx`, `tsc` or a package install on the host. Dependencies live
in container volumes, and the empty `node_modules` folders on the host are their mount points. Use the Makefile
(`make help` lists everything):

| Recipe | What |
|---|---|
| `make init` | Once: builds the image, installs the dependencies and runs `make configure` |
| `make configure` | Asks how to use the example and writes `.env`. Without a terminal, or with `CI` set, it skips the questions |
| `make check` | Types, lint and unit tests. Add `package=server` for one package |
| `make test-filter filter=<path text>` | Some unit tests; `name=<text>` narrows by test name |
| `make format package=<name>` | Lint fixes and formatting |
| `make test-e2e` | Playwright in Chromium; `spec=<path text>` for one file, `browser=firefox`, `webkit` or `all` for other engines. Starts its own servers |
| `make check-docs` | Samples, links and commands in the docs; `document=<path text>` for some of them |
| `make build` | Everything into `dist`; for the React Native app that is Metro's bundle for iOS and Android |
| `make pack` | Builds the packages and packs them into `dist/*.tgz`, to install them in another app |
| `make test-packages` | Packs the packages, installs them in a new project and tests that, twice: with the versions of the workspace, and with the lowest peers and Node that the packages' `package.json` allow |
| `make start`, `make stop` | The example the way `.env` says: the server on 4101 (the shop's API and the endpoint for a model) and 4102 (MCP), and in browser mode its web page on 4100. Prints how to use it |
| `make start-native` | Metro on 4104 for the React Native app, and how to open it in Expo Go. The API comes from `make start` |
| `make start-site`, `make build-site` | The website on port 4103, and the whole site into `site/dist` |
| `make test-site` | Playwright on `site/dist`: the home page and the docs |

For a command without a recipe: `inf/bin/run pnpm --filter @intentflow/core exec <command>`. If you need it
often, add a recipe. The scripts belong in `inf/bin`. `RUN_SERVICE=<service> inf/bin/run ...` runs it in another service
of the compose file; `setup` is the one with the volumes of a signed-in program.

The React Native app is an Expo project: its command line runs in the container only, with telemetry and requests to Expo's
servers off (`EXPO_NO_TELEMETRY`, `EXPO_OFFLINE`). A library of its own native code has to be part of Expo Go, in the version
that `node_modules/expo/bundledNativeModules.json` names. Expo Go files what the app keeps under an id from the settings of
that command line, which are in the volume `expo-home` of the service `native`: without it the app starts empty.

Never call a model provider, sign in to a vendor's program or use a key you find in `.env` or on the host. Tests use the
AI SDK's mock models, `server/scripted-model.ts`, local stand-ins for the providers and `server/program/claude-stub.ts`.

Versions of dependencies are in the catalog of `pnpm-workspace.yaml`; a `package.json` says `catalog:`. After a
change to either, run `make install-vendors`.

Before you finish: `make check`, `make check-docs` when a public API, a README or a doc changed, and
`make test-e2e` when the example or something it renders changed, with `browser=all` when CSS, focus or an overlay
did. After a change in `docs`, run `make build-site` too: it alone finds what VitePress refuses, such as double braces
in inline code. Neither reads this file.

## Package Boundaries

- `core` imports only `zod` and `xstate`. Never `@ag-ui/*`, React or Node.
- XState's runtime is called only in `packages/core/src/machine.ts`. Everything else uses its functions.
- The root entry of `core` never imports from `src/runtime`, so a module that only defines a Flow stays small.
  `src/runtime` takes what the root entry exports from `src/index.ts`.
- `src/runtime/agent` knows no SDK: it makes the tools, holds the agent to the rules and passes on what it writes.
  `agUiAgent` is one `FlowAgent` among others.
- `core`, `react` and what the example shares with its native app run on Hermes, which has no `Array.prototype.toSorted`
  and no `Array.fromAsync`. React Native has no `crypto.randomUUID` either.
- `server` imports `core`. AG-UI only in `src/agui.ts`, the AI SDK only in `src/ai-sdk/`. No `node:` imports,
  because it is meant for other runtimes too. `aiSdkAgent` is one `ModelAgent` among others: it answers one step, and
  leaves the calls of the page's tools to the page.
- Whatever starts a program (`node:child_process`) stays in the example.
- `react` imports `core`, never `server` (tests may). AG-UI only in `src/agui-agent.ts`. No DOM API and no
  `react-dom`, because it has to load in React Native.
- `ui` imports only React, and React Native in `src/native`. It knows nothing of Flows.
- `mcp` imports `core` and the MCP SDK, never `server`; only `src/view` imports `react`.
- Packages import each other by name. The export condition `@intentflow/source` leads to `src`, so types, tests
  and dev servers need no build.
- What a package exports is what its `src/index.ts` (and the file of each other entry) lists. Update
  `docs/reference/packages.md` with it.

## Rules of the Framework

- The client holds the Flow, and the application's API decides. No server process keeps a Flow between two requests.
- An event without a handler makes no request and is applied before `send` returns. One with a handler calls the API, with an
  idempotency key that stays the same until an answer came.
- Definitions are pure: guards, `assign` and the context factory use only the context and the event. Work is
  done in event handlers.
- Props, context, output and payloads are JSON.
- Permissions, guards and schemas in a client protect nothing: they decide what is offered. Never write a doc or a comment that
  says otherwise. What the endpoint and the MCP server get from a client or a model is untrusted, so parse it.
- A model or a matcher may not send an event with consequences unless the user has seen the Flow as it is. What they have seen
  is the revision at the moment they sent their message. `src/runtime/consequences.ts` in `core`
  decides what has consequences, opening a Flow included, for the page and for MCP, and says yes in doubt. Never loosen this in a
  prompt or a description: it is enforced in the client's toolbox and in the tools of `mcp`.
- The gate for `unmatched` and `confidence` is one piece of code, `src/runtime/gate.ts`. What a person does carries no reading.
- An event of a model or a matcher has the revision that it was judged by. The engine refuses it when the Flow has changed since.
- In an MCP host the feed belongs to the host. A card changes only itself, and no doc may promise that cards hear each other.
- What a tool of the application returns goes to the model's provider and to the browser.
- `FlowError` messages are read by users. Causes go to `onError`, never into a payload.

## Conventions

- Full, precise names. Files in kebab case, `*.ts` extensions in relative imports.
- A one-line docblock where it says something the code does not. No comments that repeat the code.
- Tests sit beside the code: `*.test.ts(x)`, type tests `*.test-d.ts(x)` (compiled by `make check-types`), shared
  helpers `*.test.fixture.ts`.
- The big samples in the READMEs of `core`, `server`, `react` and `mcp` are copies of files in the package
  (`src/readme-*`, `src/readme/`, `src/*-example.test-d.ts`, or `src/runtime/agent/own-agent-example.test-d.ts` in `core`). A
  test compares them, so change both.
- Model ids, prices and versions of vendors' programs are in `examples/coffee-shop/setup/models.ts` and `programs.ts`.
  Check them in the vendor's documentation when you change them, and change what repeats them.
  `git grep -nE 'claude-|gpt-|<old version>' -- '*.md' .env.dist` finds it.
- Every `ts` and `tsx` block in the docs is type-checked against the source. `site/README.md` explains the
  comments that hide setup code, and `ts ignore`. The text has to say the name of a sample that is a file, because no
  page shows the one in the brackets.
- In docs and UI copy: plain sentences, headings and labels in Title Case, no em dashes. Say what exists and what the
  code does. Never report what was or was not tested, tried or run: no "What Was Tested" sections, no "nobody has
  tried".
- Never look up an external API from memory. The installed versions are recent; read the package in the
  container.

## Releasing

Nothing has been released yet, so the steps with npm are untried. Publishing is up to the owner of the
`@intentflow` scope on npm: never do it without being asked.

1. Give all five packages the same new `version` and release them together. They depend on each other with
   `workspace:^`, which becomes a range from that version, so an application that updates one of them still gets a
   single `core`. The names of the packed files in `docs` have the version too.
2. In the README of each package, remove the paragraph that starts with "The packages are not on npm yet", so that the
   `npm install` below it stands alone. npm shows the README that was packed with a version until the next version, so
   this cannot wait until after the release.
3. Run `make check`, `make check-docs`, `make test-packages`, `make build-site`, `make test-site` and
   `make test-e2e browser=all`.
4. Commit, push to `main` and wait for CI. The READMEs link to files on `main`, so open those links once: `grep -rn
   "blob/main" packages/*/README.md` finds them. Then tag the commit `v<version>` and push the tag.
5. From that commit, run `make pack`, then publish the files of `dist` in this order, as each needs the ones before it: `core`,
   `server`, `react`, `ui`, `mcp`. In the container, with a token for npm:
   `npm publish dist/intentflow-core-<version>.tgz --access public`.

After the first release, replace what the docs say until then. `grep -rnE "on npm|\.tgz" --include='*.md'` finds
it: the README, `docs/README.md`, Getting Started, Building Flows, MCP Integration, Packages, Deferred and
`site/index.md`. When the website is online, remove the note about it from the README and link
to the documentation there.

## Adding a Flow to the Example

1. Make `examples/coffee-shop/flows/<domain>/<action>/` with `definition.ts`, `registration.ts`, `component.tsx` and
   `index.ts`. `flows/order/cancel` is the smallest, and `flows/menu/browse` needs no event handlers.
   `registration.ts` has the intent, the hydrator and the handlers, as a function of the shop's API client.
   `index.ts` exports the definition and the component, never `registration.ts`, because the view in an MCP host bundles it.
   When it shows an order, say so with `about: { record: 'order', id }` in the definition, with the order in the prop
   `order`. The Flows about one order then stay up to date with each other.
   Handlers that only read get `readOnly: true` in `defineEventHandlers`. The component is put together from the
   shop's own parts in `examples/coffee-shop/components`, not from the primitives of `@intentflow/ui`.
2. When it needs something new of the API, add it to `server/api.ts` with its checks, and to `shop/client.ts`.
3. Add the registration to `examples/coffee-shop/flows/registry.ts`, and the definition and the component to
   `examples/coffee-shop/flows/index.ts`. Make a component for React Native in
   `examples/coffee-shop-native/flows`, and add it to the `index.ts` there. A test in its
   `screen/app.test.tsx` fails for a Flow without one.
4. Test it: `registration.test.ts` with `openCoffeeShop()` from `server/testing.ts`, `component.test.tsx` with
   `createTestClient`, and a prompt in `server/matching.test.ts`. Its `examples` are tested there by themselves.
5. Run `make check package=coffee-shop`, `make check package=coffee-shop-native` and `make test-e2e`.
