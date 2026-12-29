import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve, type ServerType } from '@hono/node-server'
import { toToolInputSchema, type JsonObjectSchema } from '@intentflow/core'
import type { FlowDescription } from '@intentflow/core/runtime'
import {
  agentInstructions,
  type ModelAgent,
  type ModelStep,
  type StepMessage,
} from '@intentflow/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { placeOrderFlow } from '../../flows/order/place/definition.ts'
import { installedVersionFile } from '../../setup/program-setup.ts'
import { programs, type ProgramPlaces } from '../../setup/programs.ts'
import { connectToShop } from '../session.ts'
import { shopRules } from '../shop-rules.ts'
import { openCoffeeShop, openPage, shopUrl } from '../testing.ts'
import { isConfined, programInstructions, readLine } from './claude-code.ts'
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
async function openShop(
  options: Partial<ProgramAgentOptions> = {},
  { customerId }: { customerId?: string } = {},
) {
  const runs = createProgramRuns()
  let toolsUrl = ''
  let agent: ModelAgent | undefined
  const shop = openCoffeeShop({
    customerId,
    runs,
    // The address is known once the server listens
    model: (connect) => ({
      run: (step) => {
        agent ??= programAgent({ connect, runs, toolsUrl, places, ...options })
        return agent.run(step)
      },
    }),
  })
  // The program is a process of its own, so its tools need a socket
  await new Promise<void>((resolve) => {
    server = serve({ fetch: shop.app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve())
  })
  toolsUrl = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/program-tools`

  /** What the customer reads after a message: the answer, or why there is none */
  async function answerTo(text: string) {
    await shop.client.prompt(text)
    return [...shop.said(), shop.errorOf()?.message].filter(Boolean).join(' ')
  }
  /** What the tools answered, as it goes over the wire */
  const results = () =>
    shop.client
      .getState()
      .toolCalls.map(({ result }) => JSON.parse(JSON.stringify(result)) as unknown)
  return { ...shop, toolsUrl, answerTo, results }
}

interface Start {
  pid: number
  parameters: string[]
  environment: Record<string, string>
  files: string[]
  folder: string
  prompt: string
  headers: Record<string, string>
  tools: { name: string; description: string; inputSchema: JsonObjectSchema }[]
}

const recordFile = 'record.jsonl'

const readRecord = async () =>
  (await readFile(join(places.home, recordFile), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Start | { hasGoneOn: true })

/** What each start of the program was given, oldest first */
const readStarts = async () =>
  (await readRecord()).flatMap((entry) => ('pid' in entry ? [entry] : []))

/** The JSON input of each start */
const readInputs = async () =>
  (await readStarts()).map(
    ({ prompt }) =>
      JSON.parse(prompt) as {
        earlier: StepMessage[]
        screens: FlowDescription[]
        message: string
        steps: unknown[]
      },
  )

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A message that makes the stub call these tools, one after the other, and then say that it has read the results */
const calling = (...calls: { tool: string; input?: object }[]) => `do ${JSON.stringify(calls)}`

/** The input of a tool of the page that the model is sure of */
const sure = (input: object = {}) => ({ unmatched: [], ...input, confidence: 1 })

const largeLatte = { lines: [{ item: 'latte', size: 'large' }] }
const unsureOrder = {
  tool: 'order_place',
  input: { unmatched: [], ...largeLatte, confidence: 0.2 },
}
const wrongOrder = { tool: 'order_place', input: sure({ lines: [{ item: 'pizza' }] }) }

describe('a call of a tool of the page', () => {
  test('ends the run, and the next start has what came of it in its steps', async () => {
    const { client, results, answerTo } = await openShop()
    const message = calling({ tool: 'find_usual_order' }, unsureOrder, wrongOrder)
    expect(await answerTo(message)).toBe('I have read the results.')

    const [first, second, third, ...more] = await readInputs()
    expect(more).toEqual([])
    expect(first).toEqual({ earlier: [], screens: [], message, steps: [] })
    const [usual, unsure, wrong] = results()
    const steps = [
      { tool: 'find_usual_order', input: {}, result: usual },
      { ...unsureOrder, result: unsure },
      { ...wrongOrder, result: wrong },
    ]
    expect(second).toMatchObject({ message, steps: steps.slice(0, 2) })
    expect(third).toMatchObject({ message, steps })
    expect(client.getState().toolCalls).toMatchObject([
      { status: 'done' },
      { status: 'failed', result: { error: { code: 'NEEDS_CLARIFICATION' } } },
      { status: 'failed', result: { error: { code: 'INVALID_ENTITIES' } } },
    ])
    for (const { pid } of await readStarts()) expect(isAlive(pid)).toBe(false)
  })

  test('starts the program once for a message that opens a Flow', async () => {
    const { flow, answerTo } = await openShop()
    expect(await answerTo('be stubborn')).toBe('')
    expect(flow('menu.browse').state).toBe('browsing')
    // It ignored that it was told to stop
    const [start, ...more] = await readStarts()
    expect(more).toEqual([])
    expect(isAlive(start!.pid)).toBe(false)
  }, 15_000)

  test('that opens a Flow is the end of a message that asks for more', async () => {
    const { client, flow, shop, said, answerTo, send } = await openShop()
    await answerTo('order and place a large latte')
    const order = flow('order.place')
    expect(order).toMatchObject({ state: 'reviewing', context: { lines: [{ size: 'large' }] } })
    expect(client.getState().toolCalls).toMatchObject([{ name: 'order_place', status: 'done' }])
    expect(shop.findOrder('alex')).toBeUndefined()
    // What it said before the call, and nothing after it
    expect(said()).toEqual(['One moment.'])
    expect(client.getState().messages.map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'flow',
    ])
    // One start, which has not gone on after its call
    expect(await readRecord()).toHaveLength(1)

    // The button on the page
    await send(order.instanceId, 'CONFIRM')
    expect(shop.findOrder('alex')).toMatchObject({ total: 525 })
  })

  test('that opens a Flow drops another call that was made with it', async () => {
    const { client, answerTo } = await openShop()
    expect(await answerTo('my usual and the menu')).toBe('')
    expect(client.getState().toolCalls).toMatchObject([
      { name: 'find_usual_order', status: 'done' },
      { name: 'order_place', status: 'done' },
    ])
    expect(client.getState().flows).toMatchObject([{ intentId: 'order.place' }])
    expect(await readRecord()).toHaveLength(1)
  })
})

type OpenShop = Awaited<ReturnType<typeof openShop>>
type Call = Parameters<typeof calling>[0]

/** Opens an order as the customer does, and returns a call that sends an event to it */
async function eventOfOrder({ open }: OpenShop, event: string, payload?: object): Promise<Call> {
  const { instanceId } = await open('order.place', largeLatte)
  return { tool: 'send_event', input: sure({ instanceId, event, ...(payload && { payload }) }) }
}

describe('the Flow is the answer, and the program is not started again, after', () => {
  test.each<[string, (shop: OpenShop) => Call | Promise<Call>, object]>([
    [
      'a call that opened a Flow',
      () => ({ tool: 'order_place', input: sure(largeLatte) }),
      { flow: { status: 'open', state: 'reviewing' } },
    ],
    [
      'a call that opened a Flow beside a finished one',
      async ({ open, send }) => {
        const { instanceId } = await open('order.place', largeLatte)
        await send(instanceId, 'CONFIRM')
        return { tool: 'order_place', input: sure({ ...largeLatte, replaces: instanceId }) }
      },
      { flow: { status: 'open' }, notice: expect.stringContaining('opened beside it') as unknown },
    ],
    [
      'an event that the Flow took',
      (shop) => eventOfOrder(shop, 'CHANGE_SIZE', { size: 'small' }),
      { flow: { status: 'open', data: { context: { lines: [{ size: 'small' }] } } } },
    ],
    [
      'an event that finished the Flow',
      (shop) => eventOfOrder(shop, 'CONFIRM'),
      { flow: { status: 'finished', state: 'confirmed' } },
    ],
    [
      'an event that opened another Flow over it',
      (shop) => eventOfOrder(shop, 'ADD_ITEM'),
      { flow: { status: 'waiting' }, otherFlows: [{ tool: 'menu_browse', status: 'open' }] },
    ],
  ])('%s', async (_, prepare, result) => {
    const shop = await openShop()
    const call = await prepare(shop)
    expect(await shop.answerTo(calling(call))).toBe('')
    expect(shop.results()).toMatchObject([result])
    expect(await readStarts()).toHaveLength(1)
    // The answer is over in the page, without a fault and without an empty message
    const { messages, errors, status, isAnswering } = shop.client.getState()
    expect(messages.filter(({ role }) => role !== 'flow')).toMatchObject([{ role: 'user' }])
    expect(messages.at(-1)).toMatchObject({ role: 'flow' })
    expect({ errors, status, isAnswering }).toEqual({
      errors: {},
      status: 'idle',
      isAnswering: false,
    })
    expect(shop.reported).toEqual([])
    expect(console.error).not.toHaveBeenCalled()
  })
})

describe('the program is started again, to say what happened, after', () => {
  test.each<[string, (shop: OpenShop) => Call | Promise<Call>, object]>([
    [
      'a call that it was not sure enough of',
      () => unsureOrder,
      { error: { code: 'NEEDS_CLARIFICATION' } },
    ],
    [
      'a call that leaves something out',
      () => ({ tool: 'order_place', input: { ...sure(largeLatte), unmatched: ['cinnamon'] } }),
      { error: { code: 'NEEDS_CLARIFICATION' } },
    ],
    ['a call with wrong values', () => wrongOrder, { error: { code: 'INVALID_ENTITIES' } }],
    [
      'a Flow that could not open',
      () => ({ tool: 'order_track', input: sure() }),
      { error: { code: 'HYDRATION_FAILED' } },
    ],
    [
      'an event that the Flow does not take',
      (shop) => eventOfOrder(shop, 'RETRY'),
      { flow: { status: 'open' }, error: { code: 'INVALID_TRANSITION' } },
    ],
    [
      'an event that the customer has to confirm first',
      async (shop) => {
        const call = await eventOfOrder(shop, 'CONFIRM')
        // The order changes after the message was sent
        shop.network.current = async (request, send) => {
          if (request.url === `${shopUrl}/agent`) {
            shop.network.current = (_request, sendNext) => sendNext()
            await shop.send(shop.flow().instanceId, { type: 'CHANGE_SIZE', size: 'small' })
          }
          return send()
        }
        return call
      },
      { flow: { status: 'open' }, error: { code: 'PERMISSION_DENIED' } },
    ],
    [
      'an event that failed',
      async (shop) => {
        const call = await eventOfOrder(shop, 'CONFIRM')
        shop.network.current = async (request, send) => {
          if (request.url.includes('/api/orders')) throw new TypeError('The connection is lost')
          return send()
        }
        return call
      },
      { flow: { status: 'open', state: 'reviewing' }, error: {} },
    ],
    [
      'a Flow that was closed',
      async ({ open }) => {
        const { instanceId } = await open('order.place', largeLatte)
        return { tool: 'dismiss_flow', input: { instanceId } }
      },
      { flow: { status: 'closed' } },
    ],
  ])('%s', async (_, prepare, result) => {
    const shop = await openShop()
    const call = await prepare(shop)
    expect(await shop.answerTo(calling(call))).toContain('I have read the results.')
    expect(shop.results()).toMatchObject([result])
    const inputs = await readInputs()
    expect(inputs.map(({ steps }) => steps)).toEqual([[], [{ ...call, result: shop.results()[0] }]])
  })
})

const openFlow = { instanceId: 'flow_1', title: 'Menu', tool: 'menu_browse', status: 'open' }
const opened = JSON.stringify({ flow: { ...openFlow, state: 'browsing' } })
const refused = JSON.stringify({ error: { code: 'NEEDS_CLARIFICATION', message: 'Ask.' } })

/** Asks the endpoint as a page does that brings the results of these calls, and returns the events of the answer */
async function bringResults(
  { fetch: ask }: OpenShop,
  ...results: { content: string; tool?: string }[]
) {
  const response = await ask(`${shopUrl}/agent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      threadId: 'thread',
      runId: 'run',
      state: {},
      forwardedProps: {},
      context: [],
      tools: [
        { name: 'menu_browse', description: 'Shows the menu', parameters: { type: 'object' } },
      ],
      messages: [
        { id: 'said', role: 'user', content: 'hello' },
        ...results.flatMap(({ content, tool = 'menu_browse' }, position) => [
          {
            id: `message-${position}`,
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: `call-${position}`,
                type: 'function',
                function: { name: tool, arguments: '{}' },
              },
            ],
          },
          { id: `result-${position}`, role: 'tool', toolCallId: `call-${position}`, content },
        ]),
      ],
    }),
  })
  expect(response.status).toBe(200)
  const events = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)) as Record<string, unknown>)
  return {
    types: events.map(({ type }) => type),
    text: events.map(({ delta = '' }) => delta).join(''),
    error: events.find(({ type }) => type === 'RUN_ERROR')?.['code'],
  }
}

const nothingWritten = ['RUN_STARTED', 'RUN_FINISHED']

describe('of the results that a request brings', () => {
  test.each([
    ['that is no JSON', 'Something went wrong'],
    ['that is empty', ''],
    ['that is null', 'null'],
    ['without anything in it', '{}'],
    ['with a Flow that is none', '{"flow":"menu_browse"}'],
    ['with a Flow without a status', '{"flow":{"instanceId":"flow_1"}}'],
    ['with a status that nobody knows', '{"flow":{"status":"lost"}}'],
    ['with only the other Flows', `{"otherFlows":[${JSON.stringify(openFlow)}]}`],
    ['of a question to the customer', '{"endsTurn":true}'],
  ])('one %s starts the program', async (_, content) => {
    const { text } = await bringResults(await openShop(), { content })
    expect(text).toBe('Hello.')
    expect(await readStarts()).toHaveLength(1)
  })

  test("one of the shop's own tool starts the program, whatever it holds", async () => {
    const shop = await openShop()
    const { text } = await bringResults(shop, { content: opened, tool: 'find_usual_order' })
    expect(text).toBe('Hello.')
  })

  test('only the last one counts', async () => {
    const shop = await openShop()
    const later = await bringResults(shop, { content: opened }, { content: refused })
    expect(later.text).toBe('Hello.')
    expect(await readStarts()).toHaveLength(1)
    const earlier = await bringResults(shop, { content: refused }, { content: opened })
    expect(earlier.types).toEqual(nothingWritten)
    expect(await readStarts()).toHaveLength(1)
  })
})

describe('an answer that ends with its Flow', () => {
  test('does not ask whether the program is installed', async () => {
    await rm(places.programs, { recursive: true })
    const shop = await openShop()
    expect(await bringResults(shop, { content: opened })).toMatchObject({ types: nothingWritten })
    expect(await bringResults(shop, { content: refused })).toMatchObject({
      error: 'SERVICE_UNAVAILABLE',
    })
  })

  test('makes no folder', async () => {
    const shop = await openShop()
    // Whoever makes one fails
    vi.stubEnv('TMPDIR', join(folder, 'nowhere'))
    expect(await bringResults(shop, { content: opened })).toMatchObject({ types: nothingWritten })
    expect(await bringResults(shop, { content: refused })).toMatchObject({
      error: 'INTERNAL_ERROR',
    })
    expect(await readdir(places.home)).not.toContain(recordFile)
  })

  test('is given while as many programs run as may', async () => {
    const shop = await openShop({ maximumPrograms: 1 })
    const answer = shop.client.prompt('hang')
    await vi.waitFor(readStarts, { timeout: 5000 })
    expect(await bringResults(shop, { content: opened })).toMatchObject({ types: nothingWritten })
    expect(await bringResults(shop, { content: refused })).toMatchObject({ error: 'RATE_LIMITED' })
    void shop.client.stop()
    await answer
    expect(await readStarts()).toHaveLength(1)
  }, 15_000)
})

test('its own tool answers for the customer who wrote, and the program goes on', async () => {
  const alex = await openShop()
  expect(await alex.answerTo('my usual')).toBe('That is your usual.')
  const sam = openPage(alex, { customerId: 'sam', hasModel: true })
  await sam.client.prompt('my usual')
  expect(alex.results()).toEqual([
    {
      lines: [
        { item: 'cappuccino', size: 'medium', quantity: 1, extras: ['honey'] },
        { item: 'croissant', quantity: 1 },
      ],
    },
  ])
  expect(sam.client.getState().toolCalls).toMatchObject([{ result: { lines: [] } }])
  expect(await readStarts()).toHaveLength(2)
})

test('a result of its own tool that is no JSON is an error of that call, and the program goes on', async () => {
  const { answerTo, client } = await openShop()
  expect(await answerTo('my usual in other words')).toBe('That is your usual.')
  expect(client.getState().toolCalls).toMatchObject([
    {
      name: 'find_usual_order',
      result: {
        error: { code: 'SERVICE_UNAVAILABLE', message: 'The usual order could not be read.' },
      },
    },
  ])
})

test('it is shown the tools of the page as they are, and the one of the shop', async () => {
  const { answerTo, requests } = await openShop()
  await answerTo('hello')
  const asked = requests.find(({ url }) => url === `${shopUrl}/agent`)!
  const { tools } = (await asked.json()) as {
    tools: { name: string; description: string; parameters: JsonObjectSchema }[]
  }
  const [start] = await readStarts()
  const shown = start!.tools
  expect(shown.map(({ name }) => name)).toEqual([
    ...tools.map(({ name }) => name),
    'find_usual_order',
  ])
  for (const { name, description, parameters } of tools) {
    expect(shown.find((tool) => tool.name === name)).toMatchObject({
      description,
      inputSchema: parameters,
    })
  }
  // The words of the shop have come through both ways
  const { properties } = shown.find(({ name }) => name === 'order_place')!.inputSchema
  expect(properties['lines']).toEqual(
    toToolInputSchema(placeOrderFlow.entities).properties['lines'],
  )
})

test('it knows what is on the screen, and what was said before', async () => {
  const { answerTo } = await openShop()
  await answerTo('order and place a large latte')
  await answerTo('hello')
  const { earlier, screens, message, steps } = (await readInputs()).at(-1)!
  expect(message).toBe('hello')
  expect(steps).toEqual([])
  expect(earlier[0]).toEqual({ role: 'user', content: 'order and place a large latte' })
  expect(screens).toMatchObject([{ tool: 'order_place', state: 'reviewing' }])
})

test('it is given nothing of a conversation that the customer has left for a new one', async () => {
  const { client, answerTo } = await openShop()
  await answerTo('order and place a large latte')
  const hanging = client.prompt('hang on a moment')
  await vi.waitFor(async () => expect(await readStarts()).toHaveLength(2), { timeout: 5000 })
  await client.clear()
  await hanging
  expect(await answerTo('hello')).toBe('Hello.')
  const starts = await readStarts()
  expect(starts).toHaveLength(3)
  expect((await readInputs()).at(-1)).toEqual({
    earlier: [],
    screens: [],
    message: 'hello',
    steps: [],
  })
  // Each start has a folder and a token of its own, and none goes on with a session of another
  expect(new Set(starts.map(({ folder: own }) => own)).size).toBe(3)
  expect(new Set(starts.map(({ headers }) => JSON.stringify(headers))).size).toBe(3)
  expect(JSON.stringify(starts.at(-1)!.parameters)).not.toMatch(/resume|continue|session-id/)
})

test('it gets the message as data, an empty folder and no key of the developer', async () => {
  const { answerTo } = await openShop({ model: 'claude-haiku-5-5' })
  const text = 'hi"; $(touch /tmp/pwned) `id` @/etc/passwd --tools default \n/login'
  await answerTo(text)
  const [start] = await readStarts()
  const { prompt, parameters, environment, files } = start!
  expect(JSON.parse(prompt)).toEqual({ earlier: [], screens: [], message: text, steps: [] })
  expect(prompt).not.toContain('@')
  expect(prompt).not.toContain('\n')
  expect(files).toEqual([])
  expect(JSON.stringify(parameters)).not.toMatch(/passwd|Bearer/)
  expect(JSON.stringify(environment)).not.toContain('not-a-real-key')
  expect(environment).toMatchObject({
    HOME: places.home,
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_DISABLE_ARTIFACT: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    ENABLE_TOOL_SEARCH: 'false',
  })
  expect(await readdir(tmpdir())).not.toContain(start!.folder.split('/').at(-2))
})

test('every start is confined to the tools of the page and of the shop', async () => {
  const { answerTo } = await openShop({ model: 'claude-haiku-5-5' })
  await answerTo(calling(unsureOrder))
  const starts = await readStarts()
  expect(starts).toHaveLength(2)
  for (const { parameters } of starts) {
    const file = parameters[parameters.indexOf('--mcp-config') + 1]
    expect(parameters).toEqual([
      ...program.answerPrompt.arguments,
      '--tools',
      '',
      '--restricted',
      '--strict-mcp-config',
      '--mcp-config',
      file,
      '--allowedTools',
      'mcp__coffee-shop__*',
      '--permission-mode',
      'dontAsk',
      '--permission-prompts',
      'none',
      '--disable-slash-commands',
      '--no-chrome',
      '--max-turns',
      '12',
      '--system-prompt',
      programInstructions,
      '--model=claude-haiku-5-5',
    ])
    expect(parameters).toContain('--print')
  }
})

test('its instructions have the rules of the library and of the shop, and what its input means', () => {
  expect(programInstructions).toContain(agentInstructions)
  expect(programInstructions).toContain(shopRules)
  expect(programInstructions).toContain(
    '"steps" holds what you have already done for this message, with the results. Go on from there, and do not do it again.',
  )
  // Nothing else tells it that a second call does not come, and that what it has not said by then stays unsaid
  expect(programInstructions).toContain(
    'Your answer ends with the first call that opens a screen or changes one',
  )
  expect(programInstructions).toContain('say before the call, in a few words, what they can')
  // An answer that was only a Flow leaves no words behind
  expect(programInstructions).toContain('A message there without an answer is over too')
})

test('a program with anything besides is not confined', () => {
  const servers = [{ name: 'coffee-shop', status: 'connected' }]
  const tools = ['mcp__coffee-shop__order_place', 'EndConversation']
  expect(isConfined({ type: 'start', tools, servers })).toBe(true)
  expect(isConfined({ type: 'start', tools: [...tools, 'Bash'], servers })).toBe(false)
  expect(isConfined({ type: 'start', tools: ['mcp__mail__send'], servers })).toBe(false)
  const more = [...servers, { name: 'mail', status: 'connected' }]
  expect(isConfined({ type: 'start', tools, servers: more })).toBe(false)
})

test('its token is worth nothing once it has answered', async () => {
  const { answerTo, toolsUrl } = await openShop()
  await answerTo(calling(unsureOrder, wrongOrder))
  const starts = await readStarts()
  const tokens = starts.map(({ headers }) => headers['Authorization']!)
  // Each start has one of its own
  expect(new Set(tokens).size).toBe(3)
  const statuses = await Promise.all(
    [...tokens, 'Bearer made-up'].map(async (authorization) => {
      const { status } = await fetch(toolsUrl, { method: 'POST', headers: { authorization } })
      return status
    }),
  )
  expect(statuses).toEqual([401, 401, 401, 401])
})

describe('it says plainly', () => {
  test.each([
    ['are you signed out', 'Claude Code is not signed in. Run `make configure`.'],
    ['fail', 'Claude Code could not answer: The configuration file is not valid JSON.'],
    ['crash', 'Claude Code stopped without an answer. Please try again.'],
    ['unconfined', "Claude Code could use more than the shop's tools, so it was stopped."],
  ])('what is wrong after "%s"', async (text, sentence) => {
    const { answerTo } = await openShop()
    expect(await answerTo(text)).toBe(sentence)
    const [start] = await readStarts()
    expect(isAlive(start!.pid)).toBe(false)
  })

  test('that nobody is signed in, when only the exit code tells', async () => {
    await writeFile(join(places.home, 'signed-out'), '')
    const { answerTo } = await openShop()
    expect(await answerTo('crash')).toBe('Claude Code is not signed in. Run `make configure`.')
  })

  test('that it is not installed', async () => {
    await rm(places.programs, { recursive: true })
    const { answerTo } = await openShop()
    expect(await answerTo('hello')).toBe(
      `Claude Code ${program.version} is not installed. Run \`make configure\`.`,
    )
  })
})

test('it is ended when the time is up, also when it does not want to', async () => {
  const { answerTo } = await openShop({ timeLimitMs: 2000 })
  expect(await answerTo('hang')).toBe('Let me think. This took too long. Please try again.')
  const [start] = await readStarts()
  expect(isAlive(start!.pid)).toBe(false)
}, 15_000)

test('it has two minutes when nothing else is said', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  const { answerTo } = await openShop()
  await answerTo('hello')
  expect(timeout).toHaveBeenCalledWith(2 * 60 * 1000)
})

test('it is ended when the customer presses Stop, and its token with it', async () => {
  const { client, toolsUrl } = await openShop()
  const answer = client.prompt('hang')
  const [start] = await vi.waitFor(readStarts, { timeout: 5000 })
  const { pid, headers } = start!
  expect(isAlive(pid)).toBe(true)
  void client.stop()
  await answer
  await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 5000 })
  await vi.waitFor(async () => {
    expect((await fetch(toolsUrl, { method: 'POST', headers })).status).toBe(401)
  })
}, 15_000)

test('two run at once, and a third is asked to wait', async () => {
  const runs = createProgramRuns()
  // Nothing is installed here, so each one ends by itself
  const missing = { programs: join(folder, 'nowhere'), home: places.home }
  const agent = programAgent({
    connect: connectToShop({ url: '' }),
    runs,
    toolsUrl: '',
    places: missing,
  })
  const step = { messages: [{ role: 'user', content: 'hello' }], tools: [] } as unknown as ModelStep
  const outcomes = await Promise.allSettled([1, 2, 3].map(() => agent.run(step)))
  expect(outcomes).toMatchObject([
    { reason: { code: 'SERVICE_UNAVAILABLE' } },
    { reason: { code: 'SERVICE_UNAVAILABLE' } },
    {
      reason: {
        code: 'RATE_LIMITED',
        message: 'The shop is still answering other messages. Please try again in a moment.',
      },
    },
  ])
  // Those have ended, so there is room again
  await expect(agent.run(step)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
})

test('a failure without a reason is named by its kind', () => {
  expect(readLine('{"type":"result","subtype":"error_max_turns","is_error":true}')).toEqual([
    { type: 'end', text: '', failure: 'error_max_turns' },
  ])
})

test('a line that is no message of the program is left out', () => {
  expect(readLine('Update available')).toEqual([])
  expect(readLine('null')).toEqual([])
  expect(readLine('{"type":"rate_limit_event"}')).toEqual([])
})

test('the prompt is one line of JSON', () => {
  const flows: FlowDescription[] = [
    { instanceId: 'i', title: 'Menu', tool: 'menu_browse', status: 'open', state: 'a' },
  ]
  const messages: StepMessage[] = [
    { role: 'user', content: 'one\ntwo' },
    { role: 'user', content: 'a@b' },
    {
      role: 'assistant',
      content: 'Let me see.',
      toolCalls: [{ id: '1', name: 'menu_browse', input: {} }],
    },
    { role: 'tool', toolCallId: '1', toolName: 'menu_browse', result: { flow: 'x' } },
  ]
  const prompt = promptFor({ messages, flows })
  expect(JSON.parse(prompt)).toEqual({
    earlier: [messages[0]],
    screens: flows,
    message: 'a@b',
    steps: [{ said: 'Let me see.' }, { tool: 'menu_browse', input: {}, result: { flow: 'x' } }],
  })
  expect(prompt.split('\n')).toHaveLength(1)
})
