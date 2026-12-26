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

/** The one that was given the command below */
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

const browserMessage = ({ settings, webUrl, mcpUrl }: Running) => `
Coffee shop:  ${webUrl}
Answered by:  ${describeAgent(settings)}
MCP server:   ${mcpUrl}
`

const stdioCommand = (repository: string) => ({
  command: `${repository}/inf/bin/run`,
  args: ['pnpm', '--silent', '--filter', '@intentflow/coffee-shop', 'run', 'mcp:stdio'],
})

const shellQuote = (word: string) =>
  /^[\w./:@%+=-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`

// Codex: `mcp_2026_07_28` is off in https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/features/src/lib.rs
// Claude Code: https://code.claude.com/docs/en/mcp#mcp-client-runtimes
// Claude Desktop: https://modelcontextprotocol.io/docs/develop/connect-local-servers. An address does
// not work there, as Claude calls a connector from Anthropic's servers and not from this computer
function connectMessage({ mcpUrl, repository, dockerFolder }: Running) {
  const { command, args } = stdioCommand(repository)
  const stdio = [command, ...args].map(shellQuote).join(' ')
  // A desktop app does not have the PATH of a terminal
  const path = `${dockerFolder}:/usr/bin:/bin`
  return `
The coffee shop is ready for your agent: ${mcpUrl}

Claude Code, in the folder you want it for:
  claude mcp add --transport http coffee-shop ${mcpUrl}

Codex:
  codex mcp add coffee-shop -- ${stdio}

Claude Desktop: Settings, Developer, Edit Config. Add this under "mcpServers" and restart it:
  "coffee-shop": {
    "command": ${JSON.stringify(command)},
    "args": [${args.map((word) => JSON.stringify(word)).join(', ')}],
    "env": { "PATH": ${JSON.stringify(path)} }
  }

Any other agent takes the address (streamable HTTP), or this command (stdio):
  ${stdio}

Then ask it: "Order a large latte from the coffee shop", "What is on the menu?" or "Where is my order?"

Placing the order takes your yes, in the order itself or in a question from your agent. Over the address, an agent
can only ask with MCP 2026-07-28, which Claude Code has from 2.1.323 on. Codex ${triedCodexVersion} has it switched off, so it gets the
stdio command. Both use the shop that runs here, so an order made with one is there with the other.

Claude Code ${programs['claude-code'].version} and Codex ${triedCodexVersion} accept the commands above. The Claude Desktop entry was not tried,
and none of the three has used this shop yet.
`
}
