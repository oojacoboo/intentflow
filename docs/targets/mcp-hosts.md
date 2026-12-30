# MCP Hosts

An MCP host is a chat program with a model of its own, such as Claude, ChatGPT, Gemini or Grok. Your Flows reach all of
them through one MCP server of yours: each Flow becomes a tool that the host's model can pick, and a host with
[MCP Apps](https://github.com/modelcontextprotocol/ext-apps) draws your own components as cards in the conversation.
This page is about getting that server into each host. [MCP Integration](../guides/mcp-integration.md) is about
building it.

What this page says about each host comes from that vendor's documentation as read on December 30, 2026, and those pages
change often. "Not stated" means that the pages do not say.

| Host | Who can add your server | Your components as cards | How everybody gets it |
|---|---|---|---|
| [Claude](#claude) | Anyone, by its address. One such connector on the Free plan | On the web, in the desktop app, on iOS and on Android | Anthropic's directory |
| [ChatGPT](#chatgpt) | Business, Enterprise and Edu workspaces, on the web | Yes, as standard MCP Apps views | OpenAI's plugin directory |
| [Gemini](#gemini) | A user in the United States with a personal account, on the web | In beta, for journeys that Google selects, in registered apps | Google Connected Console, a preview that you apply for |
| [Grok](#grok) | Any user, at grok.com | Not stated for a server of your own | Not open yet |
| [Others](#other-hosts) | Differs | Differs | Differs |

## What You Write

| Part | What it is | More |
|---|---|---|
| The Flows | The same definitions, registrations and components as for the web | [Building Flows](../guides/building-flows.md) |
| The MCP server | `createMcpServer`, with a registry for each caller | [A Server](../guides/mcp-integration.md#a-server) |
| The view | `mountFlowView`, built into one HTML file. Without it, every Flow is text | [The View](../guides/mcp-integration.md#the-view) |
| The sign-in | OAuth in front of the server, and a token of your own API for the caller | Below |

IntentFlow makes the tools, serves the view, runs the state machine in the card and the handlers in the server, and has
the host ask before a model does something with consequences. One server and one view serve every host.

## What Every Host Asks For

The hosts on this page call your server from the vendor's cloud, so a server on your computer is out of their reach.
IntentFlow gives you none of the following except the option for the secret:

- **A public `https` address that speaks Streamable HTTP.** IntentFlow ships no tunnel.
- **A sign-in with OAuth 2.1 and PKCE.** The host registers itself as a client, by Dynamic Client Registration or by a
  Client ID Metadata Document, and finds your authorization server through the protected resource metadata that an
  unauthenticated call is pointed to. The guide's server only checks a bearer token, with a function that you write. The
  authorization server and its metadata are yours to run.
- **A token of your own API for the caller.** Never pass on the token that the host sent.
- **A fixed `secret`** for `createMcpServer`. It signs what a card brings back, so every process needs the same one.
- **For a listing**: a privacy policy, terms, a support address, an icon, example requests, and a test account for the
  reviewers.

[Deployment](../guides/deployment.md#the-mcp-server) has the server's side of this.

## Claude

1. **Try it on your own computer.** The desktop app starts a local server by a command, without an address or a sign-in.
   [The example](../../examples/coffee-shop/README.md#connect-your-agent) has the entry.
2. **Put the server at a public address** and add it as a
   [custom connector](https://claude.com/docs/connectors/custom/add-unlisted). Every plan can, the Free plan with one
   such connector, and on Team and Enterprise an Owner adds it. Anthropic's
   [page on authentication](https://claude.com/docs/connectors/building/authentication) names the redirect address to
   allow, and gives your OAuth endpoints ten seconds to answer.
3. **Look at it where people will use it.** Claude draws the cards on the web, in the desktop app and in its apps for iOS
   and Android. Claude Code gets each Flow as text, and so does a server that is given to the Messages API.
4. **Get listed** in [the directory](https://claude.com/docs/directory/publish). It takes a paid plan and a remote server.
   Every tool needs a title and a hint about what it changes, which IntentFlow sets, and a listing with cards needs three
   to five screenshots. A submission is scanned and approved as a community connector, and you publish it. A verified
   one is Anthropic's decision, and there is no application for it.

Some things to know:

- **Questions.** Claude can ask its user for a yes on behalf of a remote server with MCP 2026-07-28. On an older
  revision the server cannot see what the host can do, and the user presses the button in the card instead.
  [What a Host Must Support](../guides/mcp-integration.md#what-a-host-must-support) has the rule.
- **Limits.** A tool call has 240 seconds and a result about 150,000 characters. Plan for about 90 seconds in which the
  user answers a question.
- **What is refused.** Anthropic's policy keeps out connectors that transfer money, and ones that carry out financial
  transactions by themselves, without a person in the loop. It does not speak of ordering goods.

## ChatGPT

OpenAI documents what used to be the Apps SDK as Plugins now. A plugin holds an MCP server that can return a view, and
ChatGPT draws standard MCP Apps views, which is all that IntentFlow sends.

1. **Add the server** at chatgpt.com/plugins as a custom MCP server, with its address and its sign-in, then install the
   plugin it becomes and call it in a chat with `@`. OpenAI's
   [help article](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt) gives this to
   Business, Enterprise and Edu workspaces, on the web. It does not name the other plans.
2. **Look at it.** ChatGPT asks its user before any tool that is not marked as only reading. IntentFlow marks the tool
   of a Flow so when the Flow has no handlers, or when you have declared that its handlers change nothing.
3. **Get listed** through OpenAI's [submission](https://developers.openai.com/plugins/deploy/submission): a package
   with a manifest and one remote server, a verified publisher, a file on your domain that proves it is yours, test
   cases, a video and a test account. After the review you publish it yourself.

OpenAI's [guidelines](https://developers.openai.com/plugins/plugin-guidelines) let a plugin sell physical goods only,
and take no demos, so the coffee shop itself could not be listed. A card may let a customer confirm with a way to pay
that the merchant already has on file. It may not take new card details.

## Gemini

Two ways lead into the Gemini app, and both are new:

- **A user adds your server as a custom app**, in the settings of the web app under Connected Apps. It then works in the
  mobile app too. Google's [help page](https://support.google.com/gemini/answer/17209137) limits this to adults in the
  United States with a personal Google Account, in English.
- **You register it for everybody** in the Google Connected Console. This is the
  [Connected Apps Platform](https://developers.google.com/connected-apps), a preview since October 28, 2026 that you
  apply for. You prove your domain, sync the tools, name testers and send the app for review.

What Google's pages say of it, and what that means here:

- **MCP up to revision 2025-11-25**, over Streamable HTTP. So the server cannot see what Gemini can do, and the user
  presses the button in the card. Gemini also shows a confirmation of its own before a tool that changes something.
- **MCP Apps are in beta**, for journeys that Google selects.
- **`structuredContent` is not supported yet**, by Google's
  [page on servers](https://developers.google.com/connected-apps/mcp/server-optimization). IntentFlow's card reads the
  answer to every press that runs a handler from that field. If Gemini leaves it out there too, such a press fails with
  "The service cannot be reached", and Place Order is such a press. Google's
  [developer mode](https://developers.google.com/connected-apps/mcp/dev-mode/usage) connects a server before it is
  registered, so try yours there first.

Keep these apart from the Gemini app. Gemini Enterprise takes a server that an administrator adds, and documents MCP Apps
on the web. The Gemini API takes a server as a tool of an agent that you build, and puts nothing into the app.
Antigravity draws cards, and Gemini CLI gets text. On an Android phone, Gemini can also call a function inside your own
app: that is [another target](android.md).

## Grok

- **grok.com and the Grok apps.** A user adds a server under Connectors, as a custom connector, by its address. xAI's
  [page](https://docs.grok.com/grok/connectors) gives connectors to every user, and on Business and Enterprise an
  administrator provides one first. Whether the chat draws the MCP Apps view of such a server, and whether it can ask
  for a yes, is not stated. Expect text until you have seen a card.
- **Grok Bot** is a separate product, and the one that is documented: it draws MCP Apps inline from a remote server,
  and shows a question as a card in the chat.
- **Grok Build**, which is what Cursor's documentation now describes, draws cards and can ask. Its documentation does
  not say which version of MCP it speaks, so connect it by the command, as
  [the example](../../examples/coffee-shop/README.md#connect-your-agent) does.
- **The xAI API** takes a server as a tool of an agent that you build. It describes no cards.

One [form](https://grok.com/marketplace/submit-a-plugin) takes a server for Grok Bot and for Cursor. Its option for Grok
itself was marked as coming soon.

## Other Hosts

| Host | How a server gets in | Cards | Listing |
|---|---|---|---|
| Microsoft 365 Copilot | As an action of an agent or in a plugin, by a developer, or as a connector, by an administrator. Not by an address that a user pastes | In agents | Microsoft Marketplace, through Partner Center. A server alone has a certification of its own, for Microsoft's catalog of MCP servers |
| Copilot Studio | The maker of an agent adds it as a tool | In Microsoft Copilot and in the preview chat | Not stated |
| Mistral Vibe, once Le Chat | An administrator adds a custom connector. On the personal plans that is the owner | No. Its custom connectors do not take resources yet, and a view is one | A form, with a review |
| Perplexity | A user adds a remote connector | Not stated | A form for proposals |
| Alexa+ | A developer ships it as an add-on | Yes | Amazon's certification |
| Meta Muse | A business submits a connector | Not stated | The same submission |

Microsoft's consumer Copilot documents no way to add an MCP server.

**Coding agents** such as Claude Code, Codex, Cursor, Visual Studio Code and goose connect to a server on your own
computer, by an address or by a command. [The example](../../examples/coffee-shop/README.md#what-each-agent-can-do) has
a table of them, with which one draws cards and which one can ask.

## Designing for a Card

A card is small, and it is in somebody else's conversation. Anthropic's and OpenAI's design pages ask for much the same
of a card that stands inline: two actions at most, no scrolling inside it, and no drilling down into further views.
Anthropic adds a layout that works from 320 pixels, without menus or popovers, and says that Claude cuts off a card that
is too high for a phone. Both advise against a long multi-step workflow in one inline card, and OpenAI sends such work
to full screen.

For a Flow this means:

- **A Flow of a few steps fits.** The card shows one step at a time and moves on by itself: the state machine runs in
  the card, so a press costs no call of the model.
- **A long Flow with much input belongs in your own application.** Every Flow in a card is inline. IntentFlow's view
  declares no display modes, and a component cannot ask the host for full screen.
- **What must last belongs in your API.** A host can draw a card again from nothing, and
  [the guide](../guides/mcp-integration.md#when-a-host-draws-a-card-again) says what IntentFlow keeps then.

## Before You Submit

Read the vendor's rules against the following first.

- **No tool sets `openWorldHint`**, and there is no option for it. OpenAI asks for all three hints on every tool.
- **`flow_send_event` is one tool for the events of every Flow**, and a server with a Flow always has it. OpenAI asks
  that each operation be a tool of its own.
- **The descriptions of the tools also tell the model how much to write beside a card.** Anthropic asks that a
  description say what the tool does. [Your Own Words](../guides/mcp-integration.md#your-own-words) shows how to change
  them.
- **A component cannot open a link through the host.** It can send a message to the conversation.
