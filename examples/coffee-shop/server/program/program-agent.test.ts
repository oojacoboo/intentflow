import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve, type ServerType } from '@hono/node-server'
import type { FlowOutput } from '@intentflow/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createMcpApp } from '../../mcp/app.ts'
import { createCoffeeShopMcp } from '../../mcp/server.ts'
import { installedVersionFile } from '../../setup/program-setup.ts'
import { programs, type ProgramPlaces } from '../../setup/programs.ts'
import { createShop } from '../../shop/shop.ts'
import { createCoffeeShopFlows } from '../registry.ts'
import { demoSession } from '../session.ts'
import { lastSnapshot, snapshots } from '../testing.ts'
import { readLine, readRefusal } from './claude-code.ts'
import { programAgent, promptFor, type ProgramAgentOptions } from './program-agent.ts'
import { createProgramRuns } from './runs.ts'

const program = programs['claude-code']

let folder: string
let places: ProgramPlaces
let server: ServerType | undefined

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'program-agent-'))
  places = { programs: join(folder, 'programs'), home: join(folder, 'home') }
  await mkdir(places.home)
  await mkdir(join(places.programs, 'bin'), { recursive: true })
  await writeFile(installedVersionFile(program, places), program.version)
  const stub = fileURLToPath(new URL('claude-stub.ts', import.meta.url))
  const binary = join(places.programs, 'bin', program.binary)
  await writeFile(binary, `#!/usr/bin/env node\nimport(${JSON.stringify(stub)})\n`)
  await chmod(binary, 0o755)
  vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key')
  // Every refusal is also reported for the developer
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  server?.close()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(folder, { recursive: true })
})

/** The shop as `make start` serves it, with the stub in place of the vendor's program */
async function openShop(options: Partial<ProgramAgentOptions> = {}) {
  const runs = createProgramRuns()
  const shop = createShop({ paymentDelay: 0 })
  let mcpUrl = ''
  const flows = createCoffeeShopFlows({
    shop,
    agent: {
      ...programAgent({ runs, mcpUrl, places, ...options }),
      // The address is known once the server listens
      run: (turn) => programAgent({ runs, mcpUrl, places, ...options }).run(turn),
    },
  })
  const app = createMcpApp(createCoffeeShopMcp({ viewHtml: '<p>', flows, runs }), runs)
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve())
  })
  mcpUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`

  /** What the page has on the screen */
  const shownRevisions: Record<string, number> = {}

  async function prompt(
    text: string,
    { customer = 'alex', threadId = 'tab-1', signal }: PromptOptions = {},
  ) {
    const outputs: FlowOutput[] = []
    const session = demoSession(customer)
    const asked = { text, session, threadId, signal, shownRevisions: { ...shownRevisions } }
    for await (const output of flows.prompt(asked)) {
      outputs.push(output)
      if (output.type !== 'flow') continue
      shownRevisions[output.snapshot.instanceId] = output.snapshot.revision
    }
    return outputs
  }
  return { flows, shop, prompt, mcpUrl }
}

interface PromptOptions {
  customer?: string
  threadId?: string
  signal?: AbortSignal
}

const readRecord = async () =>
  JSON.parse(await readFile(join(places.home, 'record.json'), 'utf8')) as {
    pid: number
    parameters: string[]
    environment: Record<string, string>
    files: string[]
    folder: string
    prompt: string
    headers: Record<string, string>
    /** The last result of a tool that was an error */
    refusal?: string
  }

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const saidIn = (outputs: FlowOutput[]) =>
  outputs
    .map((output) => {
      if (output.type === 'textDelta') return output.delta
      return output.type === 'text' ? output.text : ''
    })
    .join('')
const resultsIn = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'toolResult' ? [output.result] : []))

test('it opens a Flow on the page, and leaves placing the order to the customer', async () => {
  const { flows, prompt, shop } = await openShop()
  const outputs = await prompt('order and place a large latte')
  const order = lastSnapshot(outputs, 'order.place')
  expect(order).toMatchObject({ state: 'reviewing', context: { lines: [{ size: 'large' }] } })
  expect(
    outputs.flatMap((output) => (output.type === 'toolCall' ? [output.toolName] : [])),
  ).toEqual(['order_place', 'flow_send_event'])
  // What the page shows of the call, and what the program read
  expect(resultsIn(outputs)[1]).toEqual({
    error: { code: 'PERMISSION_DENIED', message: 'Only you can do this. Press the button for it.' },
  })
  const { refusal } = await readRecord()
  expect(refusal).toMatch(/^\*\*Only the user can do this, .*\(PERMISSION_DENIED\)/)
  expect(refusal).not.toMatch(/did not confirm/)
  expect(saidIn(outputs)).toContain('Press Place Order on the screen')
  expect(shop.findOrder('alex')).toBeUndefined()

  // The button on the page, in the same conversation
  const session = demoSession('alex')
  const { instanceId } = order
  const event = { type: 'CONFIRM' }
  const press = flows.send({ instanceId, event, eventId: 'press-1', session, threadId: 'tab-1' })
  for await (const output of press) expect(output.type).not.toBe('error')
  expect(shop.findOrder('alex')).toMatchObject({ total: 525 })
})

test('it acts as the customer who wrote, in their tab alone', async () => {
  const { flows, prompt } = await openShop()
  await prompt('order and place a large latte', { customer: 'sam', threadId: 'tab-2' })
  expect(resultsIn(await prompt('my usual', { customer: 'sam' }))).toEqual(['{"lines":[]}'])
  expect(resultsIn(await prompt('my usual'))).toEqual([expect.stringContaining('cappuccino')])

  const flowsIn = async (customer: string, threadId: string) => {
    const outputs: FlowOutput[] = []
    const session = demoSession(customer)
    for await (const output of flows.sync({ session, threadId })) outputs.push(output)
    return snapshots(outputs).length
  }
  expect(await flowsIn('sam', 'tab-2')).toBe(1)
  expect(await flowsIn('sam', 'tab-1')).toBe(0)
  expect(await flowsIn('alex', 'tab-2')).toBe(0)
})

test('it gets the message as data, an empty folder and no key of the developer', async () => {
  const { prompt } = await openShop({ model: 'claude-haiku-5-5' })
  const text = 'hi"; $(touch /tmp/pwned) `id` @/etc/passwd --tools default \n/login'
  await prompt(text)
  const record = await readRecord()
  expect(JSON.parse(record.prompt)).toEqual({ earlier: [], screens: [], message: text })
  expect(record.prompt).not.toContain('@')
  expect(record.prompt).not.toContain('\n')
  expect(record.files).toEqual([])
  expect(JSON.stringify(record.parameters)).not.toMatch(/passwd|Bearer/)
  expect(JSON.stringify(record.environment)).not.toContain('not-a-real-key')
  expect(record.environment).toMatchObject({ HOME: places.home })
  expect(await readdir(tmpdir())).not.toContain(record.folder.split('/').at(-2))

  const { parameters } = record
  const valueOf = (name: string) => parameters[parameters.indexOf(name) + 1]
  expect(parameters).toEqual(
    expect.arrayContaining([
      '--print',
      '--restricted',
      '--strict-mcp-config',
      '--model=claude-haiku-5-5',
    ]),
  )
  expect(valueOf('--tools')).toBe('')
  expect(valueOf('--allowedTools')).toBe('mcp__coffee-shop__*')
  expect(valueOf('--permission-mode')).toBe('dontAsk')
  expect(valueOf('--permission-prompts')).toBe('none')
})

test('its token is worth nothing once it has answered', async () => {
  const { prompt, mcpUrl } = await openShop()
  await prompt('hello')
  const { headers } = await readRecord()
  const ask = (authorization: string) =>
    fetch(mcpUrl, { method: 'POST', headers: { authorization } }).then(({ status }) => status)
  expect(await ask(headers['Authorization']!)).toBe(401)
  expect(await ask('Bearer made-up')).toBe(401)
})

describe('it says plainly', () => {
  test.each([
    ['are you signed out', 'Claude Code is not signed in. Run `make configure`.'],
    ['fail', 'Claude Code could not answer: The configuration file is not valid JSON.'],
    ['crash', 'Claude Code stopped without an answer. Please try again.'],
    ['unconfined', "Claude Code could use more than the shop's tools, so it was stopped."],
  ])('what is wrong after "%s"', async (text, sentence) => {
    const { prompt } = await openShop()
    expect(saidIn(await prompt(text))).toBe(sentence)
    expect(isAlive((await readRecord()).pid)).toBe(false)
  })

  test('that nobody is signed in, when only the exit code tells', async () => {
    await writeFile(join(places.home, 'signed-out'), '')
    const { prompt } = await openShop()
    expect(saidIn(await prompt('crash'))).toBe(
      'Claude Code is not signed in. Run `make configure`.',
    )
  })

  test('that it is not installed', async () => {
    await rm(places.programs, { recursive: true })
    const { prompt } = await openShop()
    expect(saidIn(await prompt('hello'))).toBe(
      `Claude Code ${program.version} is not installed. Run \`make configure\`.`,
    )
  })
})

test('it is ended when the time is up, also when it does not want to', async () => {
  const { prompt } = await openShop({ timeLimitMs: 2000 })
  expect(saidIn(await prompt('hang'))).toBe('Let me think.This took too long. Please try again.')
  expect(isAlive((await readRecord()).pid)).toBe(false)
}, 15_000)

test('it is ended when the customer has gone, and its token with it', async () => {
  const { prompt, mcpUrl } = await openShop()
  const page = new AbortController()
  const answer = prompt('hang', { signal: page.signal })
  const { pid, headers } = await vi.waitFor(readRecord, { timeout: 5000 })
  expect(isAlive(pid)).toBe(true)
  page.abort()
  await answer
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 5000 })
  await vi.waitFor(async () => {
    expect((await fetch(mcpUrl, { method: 'POST', headers })).status).toBe(401)
  })
}, 15_000)

test('only so many run at once', async () => {
  const runs = createProgramRuns()
  const agent = programAgent({ runs, mcpUrl: 'http://127.0.0.1:1/mcp', places, maximumPrograms: 0 })
  await expect(agent.run({} as never)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
})

test('a failure without a reason is named by its kind', () => {
  expect(readLine('{"type":"result","subtype":"error_max_turns","is_error":true}')).toEqual([
    { type: 'end', text: '', failure: 'error_max_turns' },
  ])
})

test('a refusal keeps its reason and its code', () => {
  expect(
    readRefusal('**This is not available.** (INSTANCE_NOT_FOUND)\n\nMore').toPayload(),
  ).toMatchObject({
    code: 'INSTANCE_NOT_FOUND',
    message: 'This is not available.',
  })
  expect(readRefusal('It was not finished.')).toMatchObject({
    code: 'MUTATION_FAILED',
    message: 'It was not finished.',
  })
})

test('it knows which events are the customer’s alone', async () => {
  const { prompt } = await openShop()
  await prompt('order and place a large latte')
  await prompt('hello')
  const { screens } = JSON.parse((await readRecord()).prompt)
  expect(screens[0].events).toContainEqual({ type: 'CONFIRM', onlyUser: true })
  expect(screens[0].events).not.toContainEqual(
    expect.objectContaining({ type: 'CHANGE_SIZE', onlyUser: true }),
  )
})

test('a line that is no message of the program is left out', () => {
  expect(readLine('Update available')).toEqual([])
  expect(readLine('null')).toEqual([])
  expect(readLine('{"type":"rate_limit_event"}')).toEqual([])
})

test('the prompt is one line of JSON', () => {
  const screens = [
    { instanceId: 'i', title: 'Menu', tool: 'menu_browse', status: 'open' as const, state: 'a' },
  ]
  const earlier = [{ role: 'user' as const, text: 'one\ntwo' }]
  const prompt = promptFor({ text: 'a@b', messages: earlier as never, flows: screens })
  expect(JSON.parse(prompt)).toEqual({ earlier, screens, message: 'a@b' })
  expect(prompt.split('\n')).toHaveLength(1)
})
