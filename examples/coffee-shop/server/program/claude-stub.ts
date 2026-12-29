import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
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
const { message, steps } = JSON.parse(prompt) as {
  message: string
  steps: { tool?: string }[]
}
const configurationFile = parameters[parameters.indexOf('--mcp-config') + 1]!
const configuration = JSON.parse(readFileSync(configurationFile, 'utf8')) as {
  mcpServers: Record<string, { url: string; headers: Record<string, string> }>
}
const { url, headers } = configuration.mcpServers['coffee-shop']!
/** One line for each start, and for each thing worth telling afterwards */
const record = (entry: object) =>
  appendFileSync(join(home, 'record.jsonl'), `${JSON.stringify(entry)}\n`)

const client = new Client(
  { name: 'stub', version: '1.0.0' },
  { versionNegotiation: { mode: 'auto' } },
)
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }))
const { tools } = await client.listTools()
record({
  pid: process.pid,
  parameters,
  environment: process.env,
  files: readdirSync('.'),
  folder: process.cwd(),
  prompt,
  headers,
  tools,
})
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
interface Call {
  tool: string
  input?: Record<string, unknown>
}

/** Calls tools at the same time, as the program does with those of one message */
async function callTools(...calls: Call[]) {
  const blocks = calls.map(({ tool, input = {} }) => {
    callCount += 1
    return {
      type: 'tool_use',
      id: `toolu_${callCount}`,
      name: `mcp__coffee-shop__${tool}`,
      input,
    }
  })
  say({ type: 'assistant', message: { content: blocks } })
  await Promise.all(
    calls.map(async ({ tool, input = {} }, position) => {
      const { content, isError } = await client.callTool({ name: tool, arguments: input })
      const block = {
        type: 'tool_result',
        tool_use_id: blocks[position]!.id,
        content,
        is_error: isError ?? false,
      }
      say({ type: 'user', message: { content: [block] } })
    }),
  )
}

const finish = (result: string, isError = false) =>
  say({ type: 'result', subtype: 'success', is_error: isError, result })
/** The other subtypes have no result, and say what is wrong in `errors` */
const giveUp = (subtype: string, ...errors: string[]) => {
  say({ type: 'result', subtype, is_error: true, errors })
  process.exitCode = 1
}

const orderInput = {
  unmatched: [],
  lines: [{ item: 'latte', size: 'large' }],
  confidence: 1,
}

if (message.startsWith('do ')) {
  // The calls to make, as JSON. Each start goes on after those that the ones before it have made
  const madeCount = steps.filter(({ tool }) => tool !== undefined).length
  for (const call of (JSON.parse(message.slice('do '.length)) as Call[]).slice(madeCount)) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await callTools(call)
  }
  speak('I have read the results.')
  finish('I have read the results.')
} else if (message.includes('order and place')) {
  if (steps.length === 0) {
    speak('One moment.')
    await callTools({ tool: 'order_place', input: orderInput })
    record({ hasGoneOn: true })
  }
  speak('Press Place Order on the screen to order it.')
  finish('Press Place Order on the screen to order it.')
} else if (message.includes('usual and the menu')) {
  if (steps.length === 0) {
    await callTools({ tool: 'find_usual_order' })
    await callTools(
      { tool: 'order_place', input: orderInput },
      { tool: 'menu_browse', input: { unmatched: [], confidence: 1 } },
    )
    record({ hasGoneOn: true })
  }
  speak('Both are open.')
  finish('Both are open.')
} else if (message.includes('usual in other words')) {
  const id = 'toolu_1'
  const name = 'mcp__coffee-shop__find_usual_order'
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } })
  const block = { type: 'tool_result', tool_use_id: id, content: 'A cappuccino and a crois...' }
  say({ type: 'user', message: { content: [block] } })
  finish('That is your usual.')
} else if (message.includes('usual')) {
  await callTools({ tool: 'find_usual_order' })
  finish('That is your usual.')
} else if (message.includes('stubborn')) {
  process.on('SIGTERM', () => {})
  if (steps.length === 0) {
    await callTools({ tool: 'menu_browse', input: { unmatched: [], confidence: 1 } })
    speak('I go on all the same.')
    await wait(60_000)
  }
  speak('Here is the menu.')
  finish('Here is the menu.')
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
