# IntentFlow

A TypeScript framework that finds the intent a user's message asks for and opens the Flow that answers it, a
screen of the application's own. This file is for coding agents working in this repo. The [README](README.md)
says what the framework is, and [docs/](docs/README.md) how it works.

## Layout

| Path | What |
|---|---|
| `packages/core` | Flow definitions, the pure machine functions, protocol types and schemas, errors |
| `packages/server` | Registry, matchers, the agent turn and its toolbox (`src/agent`), Flow server, store interface, AG-UI endpoint; `./ai-sdk` and `./a2ui` |
| `packages/react` | Flow client, provider, host and hooks; `./testing` |
| `packages/ui` | Primitives, theme and `FlowContainer`: `src/web` and `src/native`, with shared types |
| `packages/mcp` | MCP server for the Flows, and `./view` for the page inside a host |
| `examples/coffee-shop` | The example app, its MCP server and the Playwright suite. It runs on a developer's computer only and is not on intentflow.ing. `components` is the shop's own design, in plain React and CSS, `setup` has the questions of `make configure`, `server/agent.ts` what answers, `server/program` the bridge to Claude Code |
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
| `make build` | Everything into `dist` |
| `make pack` | Builds the packages and packs them into `dist/*.tgz`, to install them in another app |
| `make test-packages` | Packs the packages, installs them in a new project and tests that, twice: with the versions of the workspace, and with the lowest peers and Node that the packages' `package.json` allow |
| `make start`, `make stop` | The example the way `.env` says: the server on 4101 (agent endpoint) and 4102 (MCP), and in browser mode its web page on 4100. Prints how to use it |
| `make start-site`, `make build-site` | The website on port 4103, and the whole site into `site/dist` |
| `make test-site` | Playwright on `site/dist`: the home page and the docs |

For a command without a recipe: `inf/bin/run pnpm --filter @intentflow/core exec <command>`. If you need it
often, add a recipe. The scripts belong in `inf/bin`. `RUN_SERVICE=<service> inf/bin/run ...` runs it in another service
of the compose file; `setup` is the one with the volumes of a signed-in program.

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
- `server` imports `core`. AG-UI only in `src/agui.ts`, the AI SDK only in `src/ai-sdk/`. No `node:` imports,
  because it is meant for other runtimes too. `src/agent` knows no SDK: it makes the tools, holds the agent to the rules and
  passes on what it writes. `aiSdkAgent` is one `FlowAgent` among others.
- Whatever starts a program (`node:child_process`) stays in the example.
- `react` imports `core`, never `server` (tests may). AG-UI only in `src/agui-client.ts`. No DOM API and no
  `react-dom`, because it has to load in React Native.
- `ui` imports only React, and React Native in `src/native`. It knows nothing of Flows.
- `mcp` imports `core`, `server` and the MCP SDK; only `src/view` imports `react`.
- Packages import each other by name. The export condition `@intentflow/source` leads to `src`, so types, tests
  and dev servers need no build.
- What a package exports is what its `src/index.ts` (and the file of each other entry) lists. Update
  `docs/reference/packages.md` with it.

## Rules of the Framework

- The server owns the state. A client sends declared events and gets whole snapshots back. Every action is its
  own run.
- Definitions are pure: guards, `assign` and the context factory use only the context and the event. Work is
  done in event handlers.
- Props, context, output and payloads are JSON.
- Whatever comes from a client or a model is untrusted. Parse it, check who asks, and answer for somebody else's
  instance as if it did not exist.
- A model may not send an event with consequences unless the user has seen the Flow as it is. What they have seen is
  what their client says, with the revisions it sends; without them, nothing was seen. `src/consequences.ts` in `server`
  decides what has consequences, opening a Flow included, for the agent and for MCP, and says yes in doubt. Never loosen this in a
  prompt, a description or a client: it is enforced in the toolbox and in the tools of `mcp`.
- A client sends the revision that the user was looking at with every event, dismissal and prompt. The server refuses
  an action on a Flow that something else has changed since.
- What a tool of the application returns goes to the model's provider and to the browser.
- `FlowError` messages are read by users. Causes go to `onError`, never to the client unless `debug` is on.

## Conventions

- Full, precise names. Files in kebab case, `*.ts` extensions in relative imports.
- A one-line docblock where it says something the code does not. No comments that repeat the code.
- Tests sit beside the code: `*.test.ts(x)`, type tests `*.test-d.ts(x)` (compiled by `make check-types`), shared
  helpers `*.test.fixture.ts`.
- The big samples in the READMEs of `core`, `server`, `react` and `mcp` are copies of files in the package
  (`readme-example.test-d.ts(x)`, `src/readme/`, or `src/agent/own-agent-example.test-d.ts`). A test compares them, so
  change both.
- Model ids, prices and versions of vendors' programs are in `examples/coffee-shop/setup/models.ts` and `programs.ts`.
  Check them in the vendor's documentation when you change them, and change the docs that repeat them: the example's
  README, Agents and Deployment.
- Every `ts` and `tsx` block in the docs is type-checked against the source. `site/README.md` explains the
  comments that hide setup code, and `ts ignore`. The text has to say the name of a sample that is a file, because no
  page shows the one in the brackets.
- In docs and UI copy: plain sentences, headings and labels in Title Case, no em dashes. Say what was not
  tested.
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

1. Make `examples/coffee-shop/flows/<domain>/<action>/` with `definition.ts`, `server.ts`, `component.tsx` and
   `index.ts`. `flows/order/cancel` is the smallest, and `flows/menu/browse` needs no event handlers.
   `index.ts` exports the definition and the component, never `server.ts`, because the client bundles it.
   Handlers that only read get `readOnly: true` in `defineEventHandlers`. The component is put together from the
   shop's own parts in `examples/coffee-shop/components`, not from the primitives of `@intentflow/ui`.
2. Add the server part to `examples/coffee-shop/server/registry.ts`.
3. Add the definition and the component to `examples/coffee-shop/flows/index.ts`.
4. Test it: `server.test.ts` with `openCoffeeShop()` from `server/testing.ts`, `component.test.tsx` with
   `createTestClient`, and a prompt in `server/matching.test.ts`. Its `examples` are tested there by themselves.
5. Run `make check package=coffee-shop` and `make test-e2e`.
