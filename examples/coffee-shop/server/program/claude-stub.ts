import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as wait } from 'node:timers/promises'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

/**
 * Stands in for Claude Code in the tests: it prints the documented messages of
 * `--output-format stream-json`, and calls the MCP server it is given. The message says what to do
 */
const home = process.env['HOME']!
const parameters = process.argv.slice(2)
const say = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`)

if (parameters[0] === 'auth') {
  process.exit(readdirSync(home).includes('signed-out') ? 1 : 0)
}

const prompt = await text(process.stdin)
const { message } = JSON.parse(prompt) as { message: string }
const configurationFile = parameters[parameters.indexOf('--mcp-config') + 1]!
const configuration = JSON.parse(readFileSync(configurationFile, 'utf8')) as {
  mcpServers: Record<string, { url: string; headers: Record<string, string> }>
}
const { url, headers } = configuration.mcpServers['coffee-shop']!
const record = {
  pid: process.pid,
  parameters,
  environment: process.env,
  files: readdirSync('.'),
  folder: process.cwd(),
  prompt,
  headers,
}
const save = (more?: object) =>
  writeFileSync(join(home, 'record.json'), JSON.stringify({ ...record, ...more }))
save()

// What Claude Code declares: https://code.claude.com/docs/en/mcp#elicitation-modes-claude-code-declares
const client = new Client(
  { name: 'stub', version: '1.0.0' },
  {
    capabilities: { elicitation: { form: {}, url: {} } },
    versionNegotiation: { mode: 'auto' },
  },
)
// With `--permission-prompts none` it cancels each question
client.setRequestHandler('elicitation/create', () => ({ action: 'cancel' }))
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
const { tools } = await client.listTools()
say({
  type: 'system',
  subtype: 'init',
  tools: [
    ...tools.map(({ name }) => `mcp__coffee-shop__${name}`),
    'EndConversation',
    ...(message.includes('unconfined') ? ['Bash'] : []),
  ],
  mcp_servers: [{ name: 'coffee-shop', status: 'connected' }],
})

const speak = (words: string) => {
  for (const delta of words.split(/(?= )/)) {
    const event = { type: 'content_block_delta', delta: { type: 'text_delta', text: delta } }
    say({ type: 'stream_event', event })
  }
  say({ type: 'assistant', message: { content: [{ type: 'text', text: words }] } })
}

let callCount = 0
async function callTool(tool: string, input: Record<string, unknown> = {}) {
  callCount += 1
  const id = `toolu_${callCount}`
  const name = `mcp__coffee-shop__${tool}`
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
  const { content, isError, structuredContent } = await client.callTool({
    name: tool,
    arguments: input,
  })
  if (isError)
    save({ refusal: content.map((part) => ('text' in part ? part.text : '')).join('\n') })
  const block = { type: 'tool_result', tool_use_id: id, content, is_error: isError ?? false }
  say({ type: 'user', message: { content: [block] } })
  return structuredContent as { instanceId?: string } | undefined
}

const finish = (result: string, isError = false) =>
  say({ type: 'result', subtype: 'success', is_error: isError, result })
/** The other subtypes have no result, and say what is wrong in `errors` */
const giveUp = (subtype: string, ...errors: string[]) => {
  say({ type: 'result', subtype, is_error: true, errors })
  process.exitCode = 1
}

if (message.includes('order and place')) {
  speak('One moment.')
  const order = await callTool('order_place', { lines: [{ item: 'latte', size: 'large' }] })
  await callTool('flow_send_event', { instanceId: order?.instanceId, event: 'CONFIRM' })
  speak('Press Place Order on the screen to order it.')
  finish('Press Place Order on the screen to order it.')
} else if (message.includes('usual')) {
  await callTool('find_usual_order')
  finish('That is your usual.')
} else if (message.includes('signed out')) {
  say({ type: 'assistant', error: 'authentication_failed', message: { content: [] } })
  finish('Not logged in · Please run /login', true)
  process.exitCode = 1
} else if (message.includes('fail')) {
  giveUp('error_during_execution', 'The configuration file is not valid JSON.')
} else if (message.includes('crash')) {
  process.stderr.write('something broke')
  process.exit(3)
} else if (message.includes('hang')) {
  process.on('SIGTERM', () => {})
  speak('Let me think.')
  await wait(60_000)
} else {
  speak('Hello.')
  finish('Hello.')
}
await client.close()
