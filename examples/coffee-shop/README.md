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

Restarting the server forgets the orders. Nothing else is lost by it, because nothing else is there. The numbers of the orders
then start somewhere else, so that a card from before is not taken for a new order. 4101 and 4102 are two
ports of one process. `make start` sets these variables of the two programs, all but the last three:

| Variable        | Default                 | Meaning                                                      |
| --------------- | ----------------------- | ------------------------------------------------------------ |
| `PORT`          | `4100`, `4101`          | Port of the web page, or of the shop's API                   |
| `MCP_PORT`      | `4102`                  | Port of the MCP endpoint                                     |
| `AGENT_URL`     | `http://127.0.0.1:4101` | Where the web server finds the shop                          |
| `MCP_VIEW_FILE` | `dist/view/index.html`  | The page that MCP hosts get                                  |
| `SHOP_URL`      | `http://server:4101`    | Where the stdio command of the MCP server finds the shop     |
| `MCP_SECRET`    | What `.env.mcp` holds   | What the MCP server signs its cards with, at least 32 bytes  |

They are ports inside the containers. The ones on your computer are in `.env`; see `.env.dist`. Do not put `MCP_SECRET` there:
only the server of `make start` reads that file, so it and the stdio command would refuse each other's cards.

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

In the browser, two addresses, what answers there, and where to read how an agent of yours is connected:

```text
Coffee shop:  http://localhost:4100
Answered by:  keywords, no model (`make configure` connects one)
MCP server:   http://localhost:4102/mcp

To order from an agent, such as Claude, ChatGPT, Codex or Cursor, add the MCP server to it by hand. How to do that is in
examples/coffee-shop/README.md, under "Connect Your Agent".
claude.ai and chatgpt.com cannot reach it, because they call from the internet.
```

For your own agent, the address and [the commands that connect it](#connect-your-agent).

`make tail-log` follows the logs and `make stop` stops it.

## Things to Try

- "Two small cappuccinos, please", then "make it large", then "confirm".
- "A cappuccino with honey". **Extras** on the order opens the rest: honey, sugar and two syrups cost nothing, oat milk and an
  extra shot do.
- "A large latte, two croissants and a frappe". There is no frappe, so the shop asks before it opens anything. Press an
  answer, or say it in your own words.
- "Add a mocha" or "take off the croissants" while the order is open.
- "Cancel my order" once it is placed. After the yes, the tracker of the order says so, and so does [its strip](#the-feed).
- **Add Item** opens the menu as a child Flow over the order. **Choose** an item, set its size, extras and quantity, and the
  button with the price adds it to the order. More of the same counts up the line it has, up to 10.
- "Show me the menu" opens the same Flow by itself, where the button orders the item instead. So does
  "order it" in the chat.
- Pay with the Mastercard. It is always declined, so you can see a payment fail and try another way.
- Place an order, then order something else. The receipt becomes [a strip](#the-feed); press it to open it again.
- **Track Order**, which turns the receipt into a strip, then **Cancel Order** within ninety seconds; after that it is ready
  for pickup.
- Load the page again in the middle of an order. The conversation and the order are still there.
- **New Chat** at the top [starts over](#a-new-chat). Then ask "Where is my order?": the shop still has it.
- With a model, "Order my usual, but large". It should look up what Alex usually has, and open that as an order; so far
  only a scripted model did.
- While a model is answering, use the buttons in an open Flow. They count at once. **Stop** ends the answer, and a
  message you send before it is finished waits in the field until then, where you can still change it.
- **Under the Hood** lists what you did and what came of it: the state of the Flow before and after, how a message was
  judged, the tools a model called, and each request with its answer. Choosing a size says "No request". What the page asks for by
  itself after a reload, to show each order as it is now, is not listed.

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
and starts it as rarely as it can. The program gets the tools of the page from `/program-tools`. When it calls one, it is
stopped, the page does what was asked, and asks again with the result. When a Flow is in front of you then, because the call
opened it or sent it an event that it took, that is the whole answer. So a message that opens an order starts the program
once. After any other result, such as a call that was refused, the program starts anew and says what happened.

This saves a start, and it costs two things. There is no closing sentence under the Flow, and a message that asks for two
things gets the first one only. "Order my usual and show me the menu" opens the order, and you ask for the menu again. "Make
it large and add honey" can change the size alone, as those are two events of the order. Its instructions ask it to say
before the call what is left to do. A model with an API key has neither limit.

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
- It has two minutes for a step, and two of them run at once at most. When you press **Stop** or
  **New Chat**, or close the page, it ends. The program keeps no session, so the next chat starts with nothing of this one.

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

You add the shop to each agent by hand, in one of two ways:

- **The address**, `http://localhost:4102/mcp` (streamable HTTP).
- **The command**, which the agent starts by itself (stdio):

  ```sh
  /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
  ```

Both reach the shop that `make start` runs, so it has to be running. When it is not, a tool answers "The shop is not
running. Start it with `make start`." The parts below use the way that lets the agent do the most. With the command, the
shop learns whether the agent shows cards and can ask you something. With the address it learns that only from an agent on
MCP 2026-07-28, and takes any other for one that shows cards and cannot ask.

- `/path/to/intentflow` stands for your copy of the repo. If you chose **In My Own Agent, Through MCP** in `make configure`,
  `make start` prints the main entries with your paths and ports filled in.
- A desktop app does not always have the `PATH` of your terminal, so its entry has one. It needs the folder of your `docker`
  command: `dirname "$(command -v docker)"` prints it.
- The command is a Bash script. A Windows app cannot start it by itself, and nobody has tried the shop on Windows.
- An entry goes into what is already in the file, beside the other servers.

What follows is from the documentation of each agent, read on December 27, 2026.
[What Each Agent Can Do](#what-each-agent-can-do) has all of it in one table, and what was tried.

**Claude Code**, in the folder you want it for:

```sh
claude mcp add --transport http coffee-shop http://localhost:4102/mcp
```

With `--scope user` before the name it is there in every folder. Asking you over the address takes MCP 2026-07-28, which
Claude Code has from version 2.1.323 on. In its extension for Visual Studio Code, questions work from 2.1.346 on. It shows no
cards, so the order comes as text. ([Documentation](https://code.claude.com/docs/en/mcp))

**Claude Desktop** takes the command, in its configuration file. Do not use **Add custom connector** for it: Claude calls
those from Anthropic's servers, also when you add one in the desktop app. Open **Settings**, **Developer**, **Edit Config**,
add this, and restart the app:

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

The button opens `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS,
`~/.config/Claude/claude_desktop_config.json` on Linux and `%APPDATA%\Claude\claude_desktop_config.json` on Windows. Local
sessions in the app's **Code** tab [get the shop from this file](https://code.claude.com/docs/en/desktop) too.

- **It shows cards, and their buttons work.** On December 27, 2026, it showed an order as a card, and its buttons worked. The shop
  needs no "app tool" for that, which its documentation keeps for remote servers: a tool that the page in the card offers to
  Claude.
- **It starts the command twice, and a press in a card can go to the other process** than the one that made the card. On December 28,
  2026, **Place Order** was refused for that reason. So all MCP processes of the shop sign with one secret. The first one makes it
  and keeps it in `.env.mcp` in the root of the repo, which Git ignores and only you can read. When you delete that file, the next
  process makes another secret, and the cards that are open in a conversation are of no use any more: ask for the order again.
  On December 29, 2026, the app had started the command twice again, and the press was taken.
- **Whether it can ask you a question is not found in its documentation**, which speaks of remote servers only. Without a
  question, the order comes back as a card, and you press the button there.
- **Claude is told to write one short line under a card**, to you as a customer: what to do next, or what came of it. When something
  is otherwise than you asked, such as another way to pay than the one you named, it is to say that instead. On December 28, 2026,
  it kept to one line in this app, with earlier words that let it speak of a "card". Later that day, with the words of today,
  it wrote "Check the size and payment, then place your order above."
  [What the Model Says](../../docs/guides/mcp-integration.md#what-the-model-says) has the rest.
- **The words are the shop's to change.** `flows/shared/for-model.ts` says what an order holds and what is otherwise than asked, with
  fewer words beside a card, and `instructions` in `mcp/server.ts` that this is a demo shop. After a change, run `make build`, because the page of the card has the
  first one too. Then quit the app, open it again and start a new chat.

([Local servers](https://modelcontextprotocol.io/docs/develop/connect-local-servers),
[MCP Apps](https://claude.com/docs/connectors/building/mcp-apps/getting-started),
[app tools](https://claude.com/docs/connectors/building/mcp-apps/app-tools),
[questions](https://claude.com/docs/connectors/building/elicitation))

**Codex**, on the command line:

```sh
codex mcp add coffee-shop --env PATH=/usr/local/bin:/usr/bin:/bin -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

It is the command because Codex 0.180.0 has MCP 2026-07-28 switched off. The entry goes to `~/.codex/config.toml`, which the
IDE extension and the ChatGPT desktop app read as well. The `PATH` is for these two, which do not always have that of a
terminal: its first folder is the one of `docker`. That Codex can put a question of an MCP server to you is in the
reference of its settings, as `mcp_elicitations`. ([Documentation](https://learn.chatgpt.com/docs/extend/mcp),
[settings](https://learn.chatgpt.com/docs/config-file/config-reference))

**The ChatGPT desktop app** has a form for it too: **Settings**, **MCP servers**, **Add server**, **STDIO**, then **Restart**.
In the IDE extension it is in the gear menu. In both, add the variable `PATH`. In `~/.codex/config.toml` it looks like this:

```toml
[mcp_servers.coffee-shop]
command = "/path/to/intentflow/inf/bin/run"
args = ["pnpm", "--silent", "--filter", "@intentflow/coffee-shop", "run", "mcp:stdio"]
env = { PATH = "/usr/local/bin:/usr/bin:/bin" }
```

Expect cards in the app: OpenAI's page about them names where it hosts those of a server that is configured this way, and says
no more. For the command line and the extension, cards were not found in its documentation. In the app, **Approve for me** is
the default, and a second model then approves calls of tools in your place. Choose **Ask for approval** to see each one. Whether that model also answers the shop's question about an order was not found.
([Cards](https://developers.openai.com/plugins/build/chatgpt-ui#widget-origins),
[approvals](https://learn.chatgpt.com/docs/sandboxing/auto-review))

**Cursor**, whose documentation now calls it Grok Build. Put this into `~/.cursor/mcp.json`, or into `.cursor/mcp.json` in a
project, and restart it:

```json
{
  "mcpServers": {
    "coffee-shop": {
      "type": "stdio",
      "command": "/path/to/intentflow/inf/bin/run",
      "args": ["pnpm", "--silent", "--filter", "@intentflow/coffee-shop", "run", "mcp:stdio"],
      "env": { "PATH": "/usr/local/bin:/usr/bin:/bin" }
    }
  }
}
```

It shows cards and asks questions. For which version of MCP was not found in its documentation, so this is the command.
Its cloud agents do not read the file and cannot reach the shop. ([Documentation](https://cursor.com/docs/mcp))

**Visual Studio Code with GitHub Copilot.** Put this into `~/.copilot/mcp-config.json`, which Copilot CLI reads too:

```json
{
  "mcpServers": {
    "coffee-shop": {
      "type": "stdio",
      "command": "/path/to/intentflow/inf/bin/run",
      "args": ["pnpm", "--silent", "--filter", "@intentflow/coffee-shop", "run", "mcp:stdio"],
      "env": { "PATH": "/usr/local/bin:/usr/bin:/bin" },
      "tools": ["*"]
    }
  }
}
```

Or run **Chat: Open Customizations** from the Command Palette, and choose **MCP Servers**, **Add Server**,
**Command (stdio)** and **Copilot Global**. Then select **Copilot** as the session's target. Files named
`.vscode/mcp.json` belong to the older Local harness, which goes away in February 2027.

Cards are experimental, and on unless `chat.mcp.apps.enabled` is off. In Autopilot every question is cancelled, so an order
cannot be placed in words there. ([Configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration),
[what it supports](https://code.visualstudio.com/api/extension-guides/ai/mcp))

**Antigravity**, Google's agent, as an app, a command line and an IDE. One command adds the shop to all three, in
`~/.gemini/config/mcp_config.json`:

```sh
agy mcp add -e PATH=/usr/local/bin:/usr/bin:/bin coffee-shop -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

Without `agy`, the entry of Claude Desktop works in that file as it is. The app shows cards; the command line and the IDE give
the model the text. Whether any of them can ask you a question is not found in its documentation.
([Servers](https://antigravity.google/docs/mcp/), [cards](https://antigravity.google/docs/mcp-apps/))

**Gemini CLI.** Since June 18, 2026 it is for Gemini Code Assist Standard and Enterprise only, and Google sends everybody else
to Antigravity:

```sh
gemini mcp add --scope user coffee-shop /path/to/intentflow/inf/bin/run pnpm -- --silent --filter @intentflow/coffee-shop run mcp:stdio
```

The second `--` has to stand there, before the first option of `pnpm`. The entry goes to `~/.gemini/settings.json`. It
connects only in a folder that you trust, which `gemini trust` does. Its source tells a server neither of cards nor of
questions. ([Documentation](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md))

**Windsurf**, which is Devin Desktop now. Put the entry of Claude Desktop into `~/.config/devin/mcp_config.json`
(`%APPDATA%\devin\mcp_config.json` on Windows), or, with Devin CLI, which shares the file:

```sh
devin mcp add -s user coffee-shop -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

Neither cards nor questions were found in its documentation.
([Desktop](https://docs.devin.ai/desktop/devin-local/customizations),
[configuration](https://docs.devin.ai/cli/extensibility/mcp/configuration))

**Zed.** Run `zed: open settings file` and add:

```json
{
  "context_servers": {
    "coffee-shop": {
      "command": "/path/to/intentflow/inf/bin/run",
      "args": ["pnpm", "--silent", "--filter", "@intentflow/coffee-shop", "run", "mcp:stdio"],
      "env": { "PATH": "/usr/local/bin:/usr/bin:/bin" }
    }
  }
}
```

Zed's own agent supports the tools and prompts of MCP and nothing else of it, so no cards and no questions. ([Documentation](https://zed.dev/docs/ai/mcp))

**Cline.** In its panel, choose **MCP Servers**, **Configure**, **Configure MCP Servers**, and add the entry of Claude Desktop
to the file that opens. For its command line:

```sh
cline mcp add coffee-shop --yes -- /path/to/intentflow/inf/bin/run pnpm --silent --filter @intentflow/coffee-shop run mcp:stdio
```

Its documentation says nothing of cards or questions, and the source of the extension tells a server of neither.
([Documentation](https://docs.cline.bot/mcp/mcp-overview))

**goose** takes the address. It drops a `PATH` from the entry of a command, and version 1.64.0 asks a server for MCP
2026-07-28 first, so it can ask you over the address too. Add this to `~/.config/goose/config.yaml`
(`%APPDATA%\Block\goose\config\config.yaml` on Windows):

```yaml
extensions:
  coffee-shop:
    type: streamable_http
    name: coffee-shop
    enabled: true
    uri: http://localhost:4102/mcp
    headers: {}
    env_keys: []
    envs: {}
    timeout: 300
```

For one session on the command line, `goose session --with-streamable-http-extension "http://localhost:4102/mcp"` does it
without the file. goose Desktop shows cards, as an experimental feature. A question is cancelled after five minutes.
([Configuration](https://goose-docs.ai/docs/guides/config-files),
[cards](https://goose-docs.ai/docs/guides/interactive-chat/mcp-ui),
[questions](https://goose-docs.ai/docs/guides/mcp-elicitation))

**Claude on the web and on a phone, and ChatGPT on the web, cannot use this shop.** They call an MCP server from Anthropic's
and OpenAI's computers, and `localhost` is yours. Claude says so in its dialog: "Claude can't reach private addresses." The
shop is not made to be reached from outside either: nobody signs in, so its server refuses every request that is not
addressed to this computer. IntentFlow ships no tunnel.

For **your own application** it is different. Put [its MCP server](../../docs/guides/mcp-integration.md#a-server) at a public
`https` address, with a sign-in, and add that address:

- In Claude, as a [custom connector](https://claude.com/docs/connectors/custom/add-unlisted). It is then in the desktop app
  and on the phone too.
- In ChatGPT, at [chatgpt.com/plugins](https://chatgpt.com/plugins): the plus button, then
  [**Add custom MCP server**](https://developers.openai.com/plugins/deploy/connect-chatgpt).

**Any other agent** on this computer takes the command. One that takes addresses only can use the address, and then cannot ask
you anything unless it is on MCP 2026-07-28.

### What Each Agent Can Do

"Not found" means that the pages linked above do not say it.

| Agent | Connects by | Shows cards | Can ask for your yes | Tried |
| ----- | ----------- | ----------- | -------------------- | ----- |
| Claude Code | Address | No | Yes, from 2.1.323 on | 2.1.358 accepts the command. It opened and changed orders, and placed none |
| Claude Desktop | Command | Yes | Not found for a local server | An order was placed, tracked and cancelled in its cards, and a card heard of what another one did. Not seen: whether it can ask, and a payment that is declined |
| Codex, command line and IDE extension | Command | Not found | Yes | 0.180.0 accepts the command. No order |
| ChatGPT desktop app | Command | Yes, by one sentence in its documentation | Yes | No |
| Cursor | Command | Yes | Yes | No |
| Visual Studio Code with Copilot | Command | Yes, experimental | Yes, not in Autopilot | No |
| Antigravity | Command | In the app only | Not found | No |
| Gemini CLI | Command | No, by its source | No, by its source | No |
| Windsurf (Devin Desktop) | Command | Not found | Not found | No |
| Zed | Command | No | No | No |
| Cline | Command | No, by its source | No, by its source | No |
| goose | Address | In the desktop app, experimental | Yes | No |
| Claude on the web and on a phone | Not at all | | | It refused the address |
| ChatGPT on the web | Not at all | | | No |

**An agent with neither cards nor questions can show you the menu, an open order and where an order is.** It cannot place or
cancel one, because nobody could say yes. The MCP project keeps [a list](https://modelcontextprotocol.io/extensions/client-matrix)
of the clients with MCP Apps.

Two agents with a real model are known to have used the shop. On December 29, 2026, in the Claude desktop app, connected by the
command, an order was placed in its card, the tracker opened from it, **Cancel Order** showed the question in the tracker's
place, and the tracker came back as cancelled. Later that day, the question stayed there until the tracker had heard of the
answer. On December 28, 2026, Claude Code opened and changed orders, to
[measure how much it writes](../../docs/guides/mcp-integration.md#what-the-model-says). What was tried besides is the official MCP SDK as a client,
over HTTP and stdio, and the cards in a small host page in `e2e/mcp-host/`.

### What to Ask

Ask for "a large latte from the coffee shop". What happens next depends on the host:

| The host has                  | The user sees                 | Who places the order                                         |
| ----------------------------- | ----------------------------- | ------------------------------------------------------------ |
| MCP Apps                      | The order in a card, with the components of the web page | The user, with the button in it |
| Form elicitation              | "Place this order?" with the whole order, when the model is to place it | The model, after the user agreed |
| Neither                       | What the model says of it     | Nobody: the server refuses, and the model says so            |

Over HTTP, the question needs a host on MCP 2026-07-28. An older one can ask it over stdio.

Beside a card, the agent is told that its part is done, and to write one short line to you as a customer: what to do next, or what
came of it. It is to write one sentence instead when something is otherwise than you asked, such as "twelve lattes", of which the shop makes ten, or a payment that was declined. For "a cappuccino with cinnamon"
nothing opens, and it asks you. How much it really writes is up to the agent and its model.

You can still ask it about the order, such as "how much is it?" or "can I pay with my gift card?", and tell it "make it large":
it has the order in words, with the total and the ways to pay. Without a card it is told to tell you what the order holds, because
its words are all you have.

How to pay can come along with the order, in your own words: "A large latte, and pay with my gift card". The order then opens with
the Gift Card chosen. For a way to pay that Alex does not have, it opens with the first one and a notice that says so.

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
- What is an overlay on the web takes the place of the Flow that opened it here, because a page inside a conversation has no
  room above it. Press **Cancel Order** on a tracker: the question stands where the tracker was. After your answer it
  stays, with the button you pressed at work, until the tracker has asked the shop how the order is; then the tracker is back
  and says so. **Close** brings it back at once. **Add Item** on an order shows the menu in the same way.
  `mcp/view/shop-flow.tsx` does that. A second press counts only when the new card has been there for half a second.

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
- **Track Order collapses the order** it is about, to "Order 1001 Was Placed". The tracker is the latest answer, and the
  order would only say the same again.
- **A cancelled order says so wherever it is shown.** Its strip becomes "Order 1001 Was Cancelled", with the sentence about the
  money, and the card below it has no button any more. How far an order is, the tracker alone says.
- **After "cancel my order"** the question comes in a dialog. Once that closes, `web/after-cancelling.ts` opens the tracker of the
  order, so that the last thing in the conversation says what became of it. A tracker that was there already is not doubled. While
  a model is still writing, the tracker waits for the end of that answer.
- **What the customer waits for is in view.** After **Cancel Order** on the tracker, the conversation goes to its top, where
  the outcome stands. After **Track Order** it also shows the strip above, which has the focus.
- **A press lands where it began.** What a model says after a Flow does not scroll the conversation, so a tall order is read from
  its top and the closing line stands below it. Nothing scrolls by itself while a pointer is down in the conversation: that scroll
  is made once the press is over.
- **Two cases are left as they are.** An answer in words alone still follows its text, so with an order open a button can move in
  the first moments of such an answer. And a second order collapses the first at once, also under a finger.
- **A question whose order was cancelled elsewhere answers itself**: it says that the order is cancelled, or that it is too late.
- **A question is a message with answers below it.** They go once one is pressed, and its label stays as what the customer
  said, also after the page is loaded again, for as long as the Flow that it opened is there. Nothing closes before that.

What collapses is a setting of each Flow, and `useCollapsedFlows` of `@intentflow/react` applies it. The page decides only
where the customer's own choice is kept, `sessionStorage` here.

| Flow | `collapseOn` | Why |
| ---- | ------------ | --- |
| Place Order | Not set, so another order collapses it, and so does a Flow about the same order | The newest order is the one the customer works on, and the tracker says more about a placed one |
| Track Order | `never` | It shows something that is still going on. There is one for each order |
| Menu | Not set | There is only ever one, and asking again moves it to the end |
| Cancel Order | Not set | On the page it is a dialog, and not in the feed. In the card of a tracker it takes the place of the tracker |

The three Flows about an order name it in `about`, and `flows/registry.ts` has the reader that asks the shop for it. So a press
in one of them shows in the others, in the native app and in an MCP host too. See [Flows About the Same
Record](../../docs/concepts/state-and-events.md#flows-about-the-same-record).

`flows/shared/summary.ts` has what a strip says. The native app and the MCP page use it too.

## A New Chat

The page keeps three texts in the `sessionStorage` of its tab, so that a reload brings everything back:

| Key | What it holds | Who writes it |
| --- | ------------- | ------------- |
| `coffee-shop` | The conversation and its Flows | The client |
| `coffee-shop.asides` | Lines that the page added, such as "You stopped the answer." | `web/kept-asides.ts` |
| `coffee-shop.collapsed` | What the customer opened or collapsed by hand | `web/collapse-choices.ts` |

**New Chat** leaves nothing of them, nor of what is in memory: the text in the message box, a dialog, and what Under the Hood has
noted. The page is then as in a new tab.

- **It asks nothing first.** What it takes away is a conversation, and the shop keeps the orders. An order that was not placed yet
  is gone, as it would be with the tab.
- **What is under way is stopped**: an answer that is being written, a message that waits for it, a Flow that is opening. An order
  that is being placed is placed all the same, because its payment may have been taken. "Where is my order?" finds it
  once the payment has gone through. When the card is declined then, the new chat does not say so.
- **A model starts anew.** The page sends the conversation along with each message, so the first message of a new chat goes alone.
- While there is nothing to leave, the button is off and stays where it is, so that nothing moves and nobody loses the focus.

`client.clear()` does it for the conversation, and `startNewChat` in `web/composer.ts` for the message box. See [Starting
Over](../../docs/concepts/state-and-events.md#starting-over).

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
| `mcp/`                   | The MCP server over HTTP and stdio, and its page under `mcp/view/`. `mcp/secret.ts` reads or makes `.env.mcp`, the secret that its processes share |
| `e2e/`                   | Playwright, on keywords, with a scripted model, with a stub of Claude Code and in an MCP host |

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
- `close-button.tsx` closes them, and a card that has the place of another one on the MCP page.

One thing comes from `@intentflow/ui`: `FlowContainer`, which opens the modal and the sheet, with their focus and their
Escape key. The shop gives it `CloseButton` in `web/app.tsx`, and `overlay.css` styles it by the class names that
[its README](../../packages/ui/README.md#your-own-look) documents. Nothing of the kit's own look is left to see.

To give the shop another look, start with `tokens.css`. The shop's logo is `ShopMark` in `marks.tsx`, and
`web/icon.svg` is its simpler face for the tab of a browser. The logo stands in the masthead of the web page and, in white, at
the end of the title of every card. In an MCP host, where nothing around a card says whose it is, a wide card has the shop's
name beside it, and a strip without its card below it has the logo too. That name is in `ShopSign` in `card.tsx`, and
`mcp/view/index.html` has it for a screen reader.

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
make test-e2e                   # The app in a browser: on keywords, with stand-ins for a model, and in an MCP host
make test-e2e browser=all       # In Chromium, Firefox and WebKit, which is Safari's engine
```

The end-to-end suite starts its own servers, so it can run beside `make start`. It leaves pictures of
the main screens in `examples/coffee-shop/test-results/screenshots`, which Git ignores; those of Firefox and WebKit are in a folder
`screenshots` below `test-results/firefox` and `test-results/webkit`.
