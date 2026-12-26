# Coffee Shop

<img src="web/icon.svg" alt="" width="64" height="64">

Friendly Face is a coffee shop that takes orders in a chat. The customer writes what they want, and the shop answers with
working screens. It knows four intents, and each has its Flow: `menu.browse` opens a menu, `order.place` an order
with payment, `order.track` a tracker, and `order.cancel` a confirmation.

The shop itself is [an API](#its-api): what things cost, who ordered what, and whether an order can still be cancelled. The
Flows run in whatever the customer has in front of them, and ask that API like any other client: the web page here,
[a React Native app](../coffee-shop-native/README.md), and an MCP server for an agent of your own.

From the root of the repo:

```sh
make init    # once: builds the image, installs the dependencies and asks how you want to use the shop
make start   # starts it, and prints what to do next
```

It needs Docker (Engine 25 and Compose 2.24, or later) and `make`, and no account anywhere. The shop runs on your own computer and nowhere else:
[intentflow.ing](https://intentflow.ing) has the home page and the documentation only. After an update of the repo, `make configure` and
`make start` install the dependencies first when those have changed.

## Its API

`server/api.ts` puts it in front of `shop/`, which has the rules. Everything a customer is told about prices, payments and
orders comes from here.

| Request | Answer |
| ------- | ------ |
| `GET /api/customer` | The customer, their ways to pay, and what they usually have |
| `POST /api/orders`, with the header `Idempotency-Key` and `{ lines, paymentMethodId, total }` | 201 with the order. The same order again for the same key |
| `GET /api/orders/latest`, `GET /api/orders/:id` | One of the customer's own orders, or 404 |
| `POST /api/orders/:id/cancellation` | The order, cancelled. The same again when it already was |

A refusal is `{ code, message }`, with a message for the customer: 402 `declined` when the card was declined, 409
`total_changed` when the total is not what the shop works out, with the `lines` at the prices of now, 409
`not_cancellable`, 422 `invalid_order`, 404 `not_found`, 403 `unknown_customer` and 400 `invalid_request`.

Two rules make it safe to call from a page that anybody can change, and over a connection that breaks:

- **The shop works out the total itself** and compares. A page with old prices is refused, shows the new ones, and the
  customer presses again.
- **One key pays once.** The Flow gives the order its key. When an answer is lost, or the page is loaded again while the
  order is being placed, the next press has the same key and gets the same order.

Everybody is Alex. The header `X-Demo-User: sam` makes a request as a second customer, who sees none of Alex's orders. A
real application would read a cookie or a token in `server/session.ts` instead. The server answers only this computer,
because nobody signs in here and a message can cost you money.

`shop/client.ts` is the typed client that the page, the app and the MCP server all use.

### What Runs Where

| Port | What | What it holds |
| ---- | ---- | ------------- |
| 4100 | The web page. Vite passes `/api`, `/agent` and `/health` on to 4101 | Nothing. The conversation and its Flows are in the browser tab |
| 4101 | `/api`, the shop. `/agent`, the way to a model, when there is one. `/program-tools`, for Claude Code. `/health`, which says who answers | The orders, in memory |
| 4102 | `/mcp`, for an MCP host. It is a client of 4101 | Nothing. A Flow is in the card that shows it |
| 4103, 4104 | The website of `make start-site`, and Metro for the native app | |

Restarting the server forgets the orders. Nothing else is lost by it, because nothing else is there. 4101 and 4102 are two
ports of one process. `make start` sets these variables of the two programs, all but the last two:

| Variable        | Default                 | Meaning                                                      |
| --------------- | ----------------------- | ------------------------------------------------------------ |
| `PORT`          | `4100`, `4101`          | Port of the web page, or of the shop's API                   |
| `MCP_PORT`      | `4102`                  | Port of the MCP endpoint                                     |
| `AGENT_URL`     | `http://127.0.0.1:4101` | Where the web server finds the shop                          |
| `MCP_VIEW_FILE` | `dist/view/index.html`  | The page that MCP hosts get                                  |
| `SHOP_URL`      | `http://server:4101`    | Where the stdio command of the MCP server finds the shop     |

They are ports inside the containers. The ones on your computer are in `.env`; see `.env.dist`.

## The Questions

`make init` ends with one or two questions, or three when Claude Code is still signed in, and `make configure` asks
them again whenever you want another answer:

1. **Where do you want to use the example?**
   - **In My Own Agent, Through MCP.** `make start` starts the MCP server without the web page, and prints how to connect
     Claude Code, Codex, Claude Desktop or another agent. That agent's model does the work, and the second question is not asked.
     See [Connect Your Agent](#connect-your-agent).
   - **In the Browser.** `make start` starts the shop as a web page, and the MCP server beside it.
2. **What should answer in the browser?**
   - **Claude, With an API Key** or **OpenAI, With an API Key.** You paste the key, which is not shown while you do, and
     choose a model from a list with prices, or type the id of another one. The provider bills you for each message.
   - **Claude Code, With My Claude Subscription.** Experimental, for your own use on this computer.
     [Its section](#claude-code) says what that means.
   - **No Model, Keywords Only.** Needs nothing. The page matches keywords by itself. It understands orders and little else.
3. **Sign Claude Code out?** Only when it is still signed in from before and you chose something else now.

The answers go into `.env`, which Git ignores and which only you can read. Each question starts at the answer you gave
before, and a key that is stored stays when you leave its question empty. So pressing Enter through all of them changes
nothing, with one exception: at the third question, Enter means yes and signs Claude Code out. Ctrl+C at a question keeps
everything as it was. A key stays in the file when you change to another answer, and is not used then;
delete its line to be rid of it. Run `make start` after a change.

Where nobody can answer, as in a pipeline, the questions are skipped with one line, and the shop runs in the browser on
keywords.

## What `make start` Prints

In the browser, two addresses and what answers there:

```text
Coffee shop:  http://localhost:4100
Answered by:  keywords, no model (`make configure` connects one)
MCP server:   http://localhost:4102/mcp
```

For your own agent, the address and [the commands that connect it](#connect-your-agent).

`make tail-log` follows the logs and `make stop` stops it.

## Things to Try

- "Two small cappuccinos, please", then "make it large", then "confirm".
- "A cappuccino with honey". **Extras** on the order opens the rest: honey, sugar and two syrups cost nothing, oat milk and an
  extra shot do.
- "A large latte, two croissants and a frappe". There is no frappe, so the shop asks before it opens anything. Press an
  answer, or say it in your own words.
- "Add a mocha" or "take off the croissants" while the order is open, and "cancel my order" after it.
- **Add Item** opens the menu as a child Flow over the order. **Choose** an item, set its size, extras and quantity, and the
  button with the price adds it to the order. More of the same counts up the line it has, up to 10.
- "Show me the menu" opens the same Flow by itself, where the button orders the item instead. So does
  "order it" in the chat.
- Pay with the Mastercard. It is always declined, so you can see a payment fail and try another way.
- Place an order, then order something else. The receipt becomes [a strip](#the-feed); press it to open it again.
- **Track Order**, then **Cancel Order** within ninety seconds; after that it is ready for pickup.
- Load the page again in the middle of an order. The conversation and the order are still there.
- With a model, "Order my usual, but large". It should look up what Alex usually has, and open that as an order; so far
  only a scripted model did.
- While a model is answering, use the buttons in an open Flow. They count at once. **Stop** ends the answer, and a
  message you send before it is finished waits in the field until then, where you can still change it.
- **Under the Hood** lists what you did and what came of it: the state of the Flow before and after, how a message was
  judged, the tools a model called, and each request with its answer. Choosing a size says "No request".

No money is involved.

## What Answers

`make configure` writes these to `.env`, which is the only place they are read from. A key that is exported
in your shell is not used. You can edit the file yourself as well; `.env.dist` lists everything it can hold.

`INTENTFLOW_USE` is `browser` (the default) or `mcp`, the answer to the first question.

| `INTENTFLOW_AGENT` | What answers on the web page                         | Needs                               |
| ------------------ | ---------------------------------------------------- | ----------------------------------- |
| `keywords`         | Keywords, matched in the page without a model. The default | Nothing                       |
| `anthropic`        | A Claude model                                       | `ANTHROPIC_API_KEY`                 |
| `openai`           | A GPT model                                          | `OPENAI_API_KEY`                    |
| `claude-code`      | Claude Code, with your own subscription. Experimental | A sign-in, which `make configure` starts |

`INTENTFLOW_MODEL` names the model. Without it, `anthropic` takes `claude-opus-5-6` and `openai` takes `gpt-6.2-sol`.
These are the models that `make configure` lists, with their prices for a million tokens in and out in December 2026, for
prompts under 100,000 tokens:

| [Anthropic](https://platform.claude.com/docs/en/about-claude/models/overview) | Price | [OpenAI](https://developers.openai.com/api/docs/models) | Price |
| ------------------- | ------------- | --------------- | ------------- |
| `claude-opus-5-6`   | $4 and $20    | `gpt-6.3-astra` | $8 and $40    |
| `claude-sonnet-5-6` | $2 and $10    | `gpt-6.2-sol`   | $2 and $10    |
| `claude-haiku-5-5`  | $0.10 and $0.50 | `gpt-6.1-terra` | $1 and $5   |
|                     |               | `gpt-6-luna`    | $0.10 and $0.50 |

One message can take up to 8 calls of the model. Claude Opus 5.6 needs an account with [30 days of data
retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements);
another model does without. Some Claude plans include API credits, which have to be [claimed
first](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers).

A key is used only when `INTENTFLOW_AGENT` names its provider, and stays on the server. That is what `/agent` is for: a page
cannot call a model without giving its key away. The endpoint passes the conversation on and remembers nothing. When the
model calls a tool of the page, such as the one that opens an order, the page does it and asks again with the result.

The page asks `/health` who answers, and a line under the prompt box says it. When the server does not answer that, the page
takes keywords. With keywords there is no `/agent`: it answers 404.

When the provider refuses a request, the chat says why: a key it does not accept, a model it does not have for your key,
or its own reason, such as an account without credit. `make tail-log` has the whole error.

With a model, an [agent](../../docs/guides/agents.md) answers: `modelAgent` in `server/agent.ts`, which is `aiSdkAgent`
of `@intentflow/server/ai-sdk`. It has the tools that the page sends: one for each Flow, one to send an event to an open
Flow, and one to ask the customer. `find_usual_order` in `server/usual-order.ts` is the shop's own, and reads what the
customer usually has. A model cannot place an order that the customer has not seen as it is. What it has to know about the
shop is in `server/shop-rules.ts`.

The tests use a script in place of the model, and a local server in place of the provider. No request to
Anthropic or OpenAI has been made by this project yet.

### Claude Code

**Experimental, for your own use, on this computer only.** The server runs the `claude` program with your own subscription,
once for each step of an answer. The program gets the tools of the page from `/program-tools`. When it calls one, it is
stopped, the page does what was asked, and the program starts anew with the result. So a message that opens an order starts
it twice.

Do not put this in front of other people. Anthropic's
[terms](https://code.claude.com/docs/en/legal-and-compliance) do not permit an application to offer a Claude sign-in or to
send its users' requests through a subscription; an app for others needs an API key. The page is Anthropic's and can
change, so read it yourself.

`make configure` installs Claude Code 2.1.358 into a Docker volume of this project and hands the terminal to its own
sign-in: it prints an address, you sign in there in your browser, and paste the code it gives you. The sign-in stays in a
second volume. This project's code never reads it, and the Claude Code you may have on this computer is not touched.
When you run `make configure` again and choose something else, it asks whether to sign Claude Code out. Yes, which is
what Enter means there, runs `claude auth logout`, shows what it prints, and empties that second volume; the program stays
installed. When the program does not confirm the sign-out, `make configure` says so, as the sign-in may then still be
valid at Anthropic. When the program is gone and its files are not, it asks whether to delete those.
`make clean` deletes both volumes, with everything else of the project.

- It can use the tools of the page and `find_usual_order`, and nothing else: no shell, no files, no web, none of your own MCP
  servers. The flags for that are in `server/program/claude-code.ts`, with the pages that document them.
  The program lists its tools before it answers, and the server stops it when there is another one.
- Your message is handed to it as data and never reaches a shell. It starts in an empty folder, without the
  keys in your `.env`.
- Each run gets a token for `/program-tools` that opens the tools of that one request. It is worth nothing once the run has
  ended.
- Like any model on the page, it cannot place an order that you have not seen as it is.
- It has two minutes for a step, and two of them run at once at most. When you press **Stop** or close the page, it
  ends.

What was tried: the bridge, with a program that prints the output Anthropic documents and calls the tools
(`server/program/claude-stub.ts`). What was not: the real Claude Code. Its flags were read in the
documentation and in `claude --help` of version 2.1.358, but it has never been signed in or out, or asked
anything here.

Codex cannot answer on the web page. It has no documented option that takes away all of its own tools, such as
the one that edits files. It can use the shop as an MCP host, where you decide what it may do.

## Connect Your Agent

The same Flows are tools for an MCP host: `menu_browse`, `order_place`, `order_track` and `order_cancel`. A host with MCP
Apps shows the components of the shop in the conversation. The host's own model does the work, so none of the settings
above matter here.

`make start` prints what is below, with the ports and the paths of your computer. The shop has to be running for all of
them. When it is not, a tool answers "The shop is not running. Start it with `make start`."

**Claude Code**, in the folder you want it for:

```sh
claude mcp add --transport http coffee-shop http://localhost:4102/mcp
```

**Codex:**

```sh
codex mcp add coffee-shop -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

This is the stdio command, because Codex 0.180.0 has MCP 2026-07-28 switched off, and without it an agent that uses the
address cannot ask you to confirm an order.

**Claude Desktop** starts the server itself, because it calls the connectors you give it an address for from Anthropic's
servers, and those cannot reach your computer. Run `make build` once, for the page that shows the Flows. Then open
Settings, Developer, Edit Config, add this, and restart it:

```json
{
  "mcpServers": {
    "coffee-shop": {
      "command": "/path/to/intentflow/inf/bin/run",
      "args": ["pnpm", "--silent", "--filter", "@intentflow/coffee-shop", "run", "mcp:stdio"],
      "env": { "PATH": "/usr/local/bin:/usr/bin:/bin" }
    }
  }
}
```

The `PATH` needs the folder of your `docker` command, because a desktop app does not have the one of your terminal.
`make start` prints the right one.

**Any other agent** on this computer takes the address `http://localhost:4102/mcp` (streamable HTTP), or the command above
(stdio). The server answers only this computer, so a host that connects from the internet cannot reach it.

| Tried | Not tried |
| ----- | --------- |
| Claude Code 2.1.358 and Codex 0.180.0 accept the command that is theirs | Either of them using the shop |
| The official MCP SDK as a client, over HTTP and stdio | The Claude Desktop entry |
| The components, in a small host page in `e2e/mcp-host/` | The components in a real host |

### What to Ask

Ask for "a large latte from the coffee shop". What happens next depends on the host:

| The host has                  | The user sees                 | Who places the order                                         |
| ----------------------------- | ----------------------------- | ------------------------------------------------------------ |
| MCP Apps                      | The order in a card, with the components of the web page | The user, with the button in it |
| Form elicitation              | A question with the whole order, when the model is to place it | The model, after the user agreed |
| Neither                       | What the model says of it     | Nobody: the server refuses, and the model says so            |

Over HTTP, the question needs a host on MCP 2026-07-28. An older one can ask it over stdio.

The Flow runs in the card. Choosing a size asks nobody, and only the order itself goes through the host to the MCP server and
on to the shop. When the model changes an order, the host shows a new card for it. The older one then says "There is a newer
one below.", and a card with another order collapses to its strip, as far as the cards can hear of each other. They can
where the host gives them one origin. Whether a card still shows its receipt when the host draws it again depends on the
host too: on a place to keep things, or else on the next press, which finds the same order.

- Everybody is Alex here too. Over HTTP the header `X-Demo-User: sam` makes a request as Sam.
- It is the shop of the web page, over HTTP and over stdio, so Alex can track an order there that was made here.
- `find_usual_order` is a tool here too. It is registered beside the Flows, in `mcp/server.ts`.
- The view is built when `make start` starts the container. After a change to a component, run
  `make stop` and `make start`. A change to the server restarts it by itself.
- What is an overlay on the web stands below the Flow that opened it here, because a page inside a conversation has no room
  above it. `mcp/view/shop-flow.tsx` does that.

## The Extras

What goes into a drink is in `shop/menu.ts`, with its price: honey, sugar, vanilla syrup and caramel syrup are free, oat milk
is $0.75 and an extra shot $1.00. Each goes in once. They go into drinks, so a croissant with honey is refused, with a
sentence that says so.

`components/extra-options.tsx` draws them in both places. In the menu they are always open, below the sizes. On the order each
drink has a bar with what is in it, and one is open at a time. The receipt, the tracker and the strip write them out: "with
honey and oat milk".

"A cappuccino with cinnamon" is a different matter: the shop has none. The words that found no place in the request keep the
order from opening, whoever answers, and the customer gets a question instead.

## The Feed

A conversation grows at its end, and a Flow is part of it. `web/conversation.tsx` draws it:

- **Words move a Flow.** "Make it large" changes the open order and moves it to the end, where the customer is looking. Its old
  place is empty. A press changes it where it is.
- **It is the same component before and after**, because `instanceId` is its React key. An open list of extras stays open.
- **A second order collapses the first** to a strip that says what is in it, or that it was placed. The strip opens it again,
  and what the customer opened by hand stays open, also after the page is loaded again.
- **A question is a message with answers below it.** They go once one is pressed, and its label stays as what the customer
  said, also after the page is loaded again, for as long as the Flow that it opened is there. Nothing closes before that.

What collapses is a setting of each Flow, and `useCollapsedFlows` of `@intentflow/react` applies it. The page decides only
where the customer's own choice is kept, `sessionStorage` here.

| Flow | `collapseOn` | Why |
| ---- | ------------ | --- |
| Place Order | Not set, so another order collapses it | The newest order is the one the customer works on |
| Track Order | `never` | It shows something that is still going on. There is one for each order |
| Menu | Not set | There is only ever one, and asking again moves it to the end |
| Cancel Order | Not set | On the page it is a dialog, and not in the feed |

`flows/shared/summary.ts` has what a strip says. The native app and the MCP page use it too.

## How It Is Laid Out

| Folder                   | What                                                                       |
| ------------------------ | -------------------------------------------------------------------------- |
| `shop/`                  | The shop itself: menu, prices, customers, orders, and `client.ts` for its API. Knows nothing of Flows |
| `flows/<domain>/<action>/` | One Flow each                                                            |
| `flows/registry.ts`      | The Flows over a connection to the API, for the page, the app, MCP and tests |
| `components/`            | The parts of the shop's design: cards, buttons, order lines, marks, each with its CSS |
| `server/api.ts`          | The API                                                                     |
| `server/agent.ts`        | Who answers: the choice from `.env`, and the agent with a model              |
| `server/program/`        | The bridge to Claude Code                                                   |
| `server/`                | The server: the API, `/agent`, and the demo sign-in                          |
| `setup/`                 | The questions of `make configure`, and what `make start` prints             |
| `web/`                   | The chat, and the inspector under `web/inspector/`                          |
| `mcp/`                   | The MCP server over HTTP and stdio, and its page under `mcp/view/`          |
| `e2e/`                   | Playwright, on keywords, with a scripted model and in an MCP host           |

A Flow is four files:

- `definition.ts`: the intent's input, the props, the events, who may use it, and the state machine.
- `registration.ts`: when it opens, what it is filled with, and what its events do. It gets the API as a
  parameter, so it runs in the page and in the MCP server alike.
- `component.tsx`: what the customer sees in each state, put together from `components/`.
- `index.ts`: the definition and the component.

## The Design

This is the point of the example: a Flow opens a component that you designed. The model, or the keyword matcher,
chooses which one opens. It has no say in what that looks like.

The shop looks like a paper cup, which carries two voices:

- **What the shop offers is printed**, in one blue ink and the heavy weights of Libre Franklin: titles, buttons, sizes,
  ways to pay.
- **What the customer chose is written over it by hand**, in black marker: the quantity, the name, the total, a ring round
  the size, a check mark in the box. The font is Covered By Your Grace, and the marks are SVG paths in
  `components/marks.tsx`. A red pen is for what went wrong, and for cancelling.

The handwriting is text like any other, and the marks are decoration: each state they show is in the markup as well, for a
screen reader.

All of it is React and plain CSS in `components/`:

- `tokens.css` has the inks, the two fonts and the one corner. The rest of the CSS uses those and has no colors of its own.
- `styles.css` collects the style sheets for the two pages that show Flows, `web/` and `mcp/view/`.
- `fonts.ts` registers the fonts. They come from npm and are served with the page, so nothing is loaded from another
  address. The MCP page carries them inside itself, because a host blocks a font it would have to load.
- `button.tsx` keeps keyboard focus while its action runs, and ignores the second half of a double press.
- `item-choice.tsx` is one item with its size, extras and quantity still open, and `order-line.tsx` the same item in an order.
- `extra-options.tsx` has the extras of a drink, and `flow-strip.tsx` what is left of a collapsed Flow.
- `overlay.css` gives the modal and the sheet their look, and fits a card into them.
- `close-button.tsx` closes them, and a card below another one on the MCP page.

One thing comes from `@intentflow/ui`: `FlowContainer`, which opens the modal and the sheet, with their focus and their
Escape key. The shop gives it `CloseButton` in `web/app.tsx`, and `overlay.css` styles it by the class names that
[its README](../../packages/ui/README.md#your-own-look) documents. Nothing of the kit's own look is left to see.

To give the shop another look, start with `tokens.css`. The shop's logo is `ShopMark` in `marks.tsx`, and
`web/icon.svg` is its simpler face for the tab of a browser.

## Adding a Flow

1. Make `flows/<domain>/<action>/` with the four files above; `flows/order/cancel` is the smallest, and
   `flows/menu/browse` asks the API for nothing.
2. Add the registration to `flows/registry.ts`.
3. Add the definition and the component to `flows/index.ts`. Make a component for React Native in
   [`examples/coffee-shop-native/flows`](../coffee-shop-native/flows/), and add it and the definition to the `index.ts` there.
4. Add a prompt for it to `server/matching.test.ts`.

## Tests

```sh
make test package=coffee-shop   # The API, Flows, components, the feed, matching, agents, setup
make test-e2e                   # The app in a browser, on keywords and with a scripted model, and in an MCP host
make test-e2e browser=all       # In Chromium, Firefox and WebKit, which is Safari's engine
```

The end-to-end suite starts its own servers, so it can run beside `make start`. It leaves pictures of
the main screens in `examples/coffee-shop/test-results/screenshots`, which Git ignores; those of Firefox and WebKit are in a folder
`screenshots` below `test-results/firefox` and `test-results/webkit`.
