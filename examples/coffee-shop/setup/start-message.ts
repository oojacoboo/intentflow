import { modelChoices } from './models.ts'
import { programs } from './programs.ts'
import { isProvider, keyVariables, type Settings } from './settings.ts'

export interface Running {
  settings: Settings
  mcpUrl: string
  /** Only when the example runs in the browser */
  webUrl?: string
  /** The checkout on the developer's computer */
  repository: string
  /** Folder of the `docker` command there */
  dockerFolder: string
}

/** The one that was given the command below, without its `--env` */
const triedCodexVersion = '0.180.0'

/** What `make start` prints once everything answers */
export const startMessage = (running: Running): string =>
  running.settings.use === 'mcp' ? connectMessage(running) : browserMessage(running)

const title = (agent: 'anthropic' | 'openai', model: string) =>
  modelChoices[agent].find(({ id }) => id === model)?.title

/** Names what answers in the browser, and what is missing for it */
export function describeAgent({ agent, model, hasKey }: Settings): string {
  if (agent === 'keywords') return 'keywords, no model (`make configure` connects one)'
  if (isProvider(agent)) {
    const name = title(agent, model ?? '')
    const described = name ? `${name} (${model})` : `${model}`
    return hasKey[agent]
      ? described
      : `${described}, but ${keyVariables[agent]} is not in .env; run \`make configure\``
  }
  const program = programs[agent]
  return `${program.title}, with your ${program.subscription} subscription${model ? ` (${model})` : ''}`
}

/** Where the entry for each agent is, from the root of the repo */
const guide = 'examples/coffee-shop/README.md, under "Connect Your Agent"'

const browserMessage = ({ settings, webUrl, mcpUrl }: Running) => `
Coffee shop:  ${webUrl}
Answered by:  ${describeAgent(settings)}
MCP server:   ${mcpUrl}

To order from an agent, such as Claude, ChatGPT, Codex or Cursor, add the MCP server to it by hand. How to do that is in
${guide}.
claude.ai and chatgpt.com cannot reach it, because they call from the internet.
`

const stdioCommand = (repository: string) => ({
  command: `${repository}/inf/bin/run`,
  args: ['pnpm', '--silent', '--filter', '@intentflow/coffee-shop', 'run', 'mcp:stdio'],
})

const shellQuote = (word: string) =>
  /^[\w./:@%+=-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`

// Codex: `mcp_2026_07_28` is off in https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/features/src/lib.rs
// The form with `--env`: https://learn.chatgpt.com/docs/extend/mcp
// Claude Code: https://code.claude.com/docs/en/mcp#mcp-client-runtimes
// Claude Desktop: https://modelcontextprotocol.io/docs/develop/connect-local-servers. An address does
// not work there, as Claude calls a connector from Anthropic's servers and not from this computer
// Cursor: https://cursor.com/docs/mcp
// Visual Studio Code: https://code.visualstudio.com/docs/agents/reference/mcp-configuration
function connectMessage({ mcpUrl, repository, dockerFolder }: Running) {
  const { command, args } = stdioCommand(repository)
  const stdio = [command, ...args].map(shellQuote).join(' ')
  // A desktop app does not have the PATH of a terminal
  const path = `${dockerFolder}:/usr/bin:/bin`
  return `
The coffee shop is ready for your agent: ${mcpUrl}

Claude Code, in the folder you want it for:
  claude mcp add --transport http coffee-shop ${mcpUrl}

Codex, which shares it with the ChatGPT desktop app:
  codex mcp add coffee-shop --env ${shellQuote(`PATH=${path}`)} -- ${stdio}

Claude Desktop: Settings, Developer, Edit Config. Add this under "mcpServers" and restart it:
  "coffee-shop": {
    "command": ${JSON.stringify(command)},
    "args": [${args.map((word) => JSON.stringify(word)).join(', ')}],
    "env": { "PATH": ${JSON.stringify(path)} }
  }

Cursor, under "mcpServers" in ~/.cursor/mcp.json: the same entry, with "type": "stdio" in it.
Visual Studio Code, under "mcpServers" in ~/.copilot/mcp-config.json: the same, and "tools": ["*"] as well.

Any other agent on this computer takes this command (stdio), or the address (streamable HTTP):
  ${stdio}

claude.ai, the Claude app on a phone and chatgpt.com call from the internet, so they cannot reach the shop.
Gemini CLI, Antigravity, Devin Desktop (Windsurf), Zed, Cline and goose, and what each agent can do, are in
${guide}.

Then ask it: "Order a large latte from the coffee shop", "What is on the menu?" or "Where is my order?"

Placing the order takes your yes, in the order itself or in a question from your agent. An agent with neither can
show you the menu and an order, and not place it. All of them use the shop that runs here.

Claude Code ${programs['claude-code'].version} accepts the command above, and Codex ${triedCodexVersion} accepts its own without the --env. The authors have not seen an agent order here yet.
`
}
