import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { inspect } from 'node:util'
import type { FlowOutput } from '@intentflow/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { chooseAgent, modelAgent } from './agent.ts'
import { createProgramRuns } from './program/runs.ts'
import { scriptedModel } from './scripted-model.ts'
import { demoSession } from './session.ts'
import { lastSnapshot, openCoffeeShop, snapshots } from './testing.ts'

const programs = { runs: createProgramRuns(), mcpUrl: 'http://127.0.0.1:1/mcp' }

const callsIn = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'toolCall' ? [output.toolName] : []))
const resultsIn = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'toolResult' ? [output.result] : []))
const saidIn = (outputs: FlowOutput[]) =>
  outputs
    .map((output) => {
      if (output.type === 'textDelta') return output.delta
      return output.type === 'text' ? output.text : ''
    })
    .join('')

const open = () => openCoffeeShop({ agent: modelAgent(scriptedModel()) })

describe('with a model', () => {
  test('it looks up the usual order and opens it, changed as asked', async () => {
    const { prompt, shop } = open()
    const outputs = await prompt('Order My Usual, but Large')
    expect(callsIn(outputs)).toEqual(['find_usual_order', 'order_place'])
    expect(lastSnapshot(outputs, 'order.place')).toMatchObject({
      state: 'reviewing',
      context: {
        lines: [
          { itemId: 'cappuccino', size: 'large', quantity: 1 },
          { itemId: 'croissant', size: 'regular', quantity: 1 },
        ],
      },
    })
    expect(saidIn(outputs)).toContain('Place the order when it looks right.')
    expect(shop.findOrder('alex')).toBeUndefined()
  })

  test('the usual order is that of the customer who asks', async () => {
    const { prompt } = open()
    expect(resultsIn(await prompt('What Is My Usual?'))).toEqual([
      {
        lines: [
          { item: 'cappuccino', size: 'medium', quantity: 1 },
          { item: 'croissant', quantity: 1 },
        ],
      },
    ])
    expect(resultsIn(await prompt('What Is My Usual?', demoSession('sam')))).toEqual([
      { lines: [] },
    ])
  })

  test('it cannot place an order that the customer has not seen, and can once they have', async () => {
    const { prompt, shop } = open()
    const outputs = await prompt('Order a latte and place it right away')
    expect(resultsIn(outputs).at(-1)).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect(lastSnapshot(outputs, 'order.place')).toMatchObject({ state: 'reviewing' })
    expect(shop.findOrder('alex')).toBeUndefined()

    expect(lastSnapshot(await prompt('Yes, please'), 'order.place').state).toBe('confirmed')
    expect(shop.findOrder('alex')).toMatchObject({ total: 475 })
  })

  test('a model that fails leaves a plain sentence', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const outputs = await open().prompt('something the script does not know')
    expect(saidIn(outputs)).toBe('Sorry, I could not answer that just now. Please try again.')
    expect(snapshots(outputs)).toEqual([])
    expect(report).toHaveBeenCalled()
  })
})

describe('chooseAgent', () => {
  test.each([
    [{}, 'keywords'],
    [{ ANTHROPIC_API_KEY: 'key', OPENAI_API_KEY: 'key' }, 'keywords'],
    [{ INTENTFLOW_AGENT: 'keywords', INTENTFLOW_MODEL: 'm', ANTHROPIC_API_KEY: 'key' }, 'keywords'],
  ])('answers by keywords with %o', (environment, name) => {
    expect(chooseAgent(environment, programs)).toMatchObject({ name })
    expect(chooseAgent(environment, programs).agent).toBeUndefined()
  })

  test.each([
    ['anthropic', 'Claude Opus 5.6 (claude-opus-5-6)', 'ANTHROPIC_API_KEY'],
    ['openai', 'GPT-6.2 Sol (gpt-6.2-sol)', 'OPENAI_API_KEY'],
  ])('names the model of %s, and what to do without its key', async (name, title, variable) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const environment = { INTENTFLOW_AGENT: name }
    expect(chooseAgent({ ...environment, [variable]: 'key' }, programs).description).toBe(title)
    const { agent } = chooseAgent(environment, programs)
    const said = saidIn(await openCoffeeShop({ agent }).prompt('hello'))
    expect(said).toBe(
      `Nothing can answer yet. ${variable} is not set. Run \`make configure\`, then \`make start\`.`,
    )
  })

  test('refuses an agent it does not know', () => {
    expect(() => chooseAgent({ INTENTFLOW_AGENT: 'parrot' }, programs)).toThrow(/parrot/)
  })
})

const frame = (event: { type: string } & Record<string, unknown>) =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`

describe('a request to a provider', () => {
  let close: (() => void) | undefined
  afterEach(() => {
    close?.()
    vi.unstubAllEnvs()
  })

  /** Stands in for the provider's API */
  async function provider(answer: (request: IncomingMessage, response: ServerResponse) => void) {
    const requests: { url?: string; headers: IncomingMessage['headers']; body: string }[] = []
    const server = createServer((request, response) => {
      void text(request).then((body) => {
        requests.push({ url: request.url, headers: request.headers, body })
        answer(request, response)
      })
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    close = () => server.close()
    return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
  }

  test('goes to Anthropic with its own key and the chosen model', async () => {
    const { requests, url } = await provider((_request, response) => {
      const usage = { input_tokens: 1, output_tokens: 1 }
      const message = { id: 'm', type: 'message', role: 'assistant', content: [], usage }
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(
        [
          { type: 'message_start', message: { ...message, model: 'claude-sonnet-5-6' } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello.' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage },
          { type: 'message_stop' },
        ]
          .map(frame)
          .join(''),
      )
    })
    vi.stubEnv('ANTHROPIC_BASE_URL', url)
    const { agent } = chooseAgent(
      {
        INTENTFLOW_AGENT: 'anthropic',
        INTENTFLOW_MODEL: 'claude-sonnet-5-6',
        ANTHROPIC_API_KEY: 'not-a-real-key',
        OPENAI_API_KEY: 'another-key',
      },
      programs,
    )
    expect(saidIn(await openCoffeeShop({ agent }).prompt('hello'))).toBe('Hello.')
    const [request] = requests
    expect(requests).toHaveLength(1)
    expect(request).toMatchObject({
      url: '/v1/messages',
      headers: { 'x-api-key': 'not-a-real-key' },
    })
    expect(JSON.stringify(request)).not.toContain('another-key')
    const body = JSON.parse(request!.body)
    expect(body).toMatchObject({ model: 'claude-sonnet-5-6', tool_choice: { type: 'auto' } })
    expect(body).not.toHaveProperty('temperature')
    expect(body.tools.map(({ name }: { name: string }) => name).toSorted()).toEqual([
      'ask_clarification',
      'dismiss_flow',
      'find_usual_order',
      'menu_browse',
      'order_cancel',
      'order_place',
      'order_track',
      'send_event',
    ])
  })

  const refuseWith = (status: number, message: string) =>
    provider((_request, response) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ type: 'error', error: { type: 'error', message } }))
    })

  test('that is refused by OpenAI ends in what to do about it, without the key', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { requests, url } = await refuseWith(401, 'Incorrect API key provided')
    vi.stubEnv('OPENAI_BASE_URL', url)
    const { agent } = chooseAgent(
      { INTENTFLOW_AGENT: 'openai', OPENAI_API_KEY: 'not-a-real-key' },
      programs,
    )
    const said = saidIn(await openCoffeeShop({ agent }).prompt('hello'))
    expect(said).toBe(
      'OpenAI did not accept the key in OPENAI_API_KEY. Run `make configure`, then `make start`.',
    )
    expect(requests).toMatchObject([
      { url: '/v1/responses', headers: { authorization: 'Bearer not-a-real-key' } },
    ])
    expect(JSON.parse(requests[0]!.body)).toMatchObject({ model: 'gpt-6.2-sol' })
    expect(report).toHaveBeenCalledOnce()
    expect(inspect(report.mock.calls, { depth: null })).not.toContain('not-a-real-key')
  })

  test.each([
    [
      401,
      'invalid x-api-key',
      'Anthropic did not accept the key in ANTHROPIC_API_KEY. Run `make configure`, then `make start`.',
    ],
    [
      404,
      'model: claude-opus-9',
      'Anthropic has no model "claude-opus-9" for your key. Run `make configure`, then `make start`.',
    ],
    [
      400,
      'Your credit balance is too low, not-a-real-key.',
      'Anthropic refused the request: Your credit balance is too low, (your key).',
    ],
  ])('that Anthropic answers with %i says what is wrong', async (status, message, sentence) => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { url } = await refuseWith(status, message)
    vi.stubEnv('ANTHROPIC_BASE_URL', url)
    const { agent } = chooseAgent(
      {
        INTENTFLOW_AGENT: 'anthropic',
        INTENTFLOW_MODEL: 'claude-opus-9',
        ANTHROPIC_API_KEY: 'not-a-real-key',
      },
      programs,
    )
    expect(saidIn(await openCoffeeShop({ agent }).prompt('hello'))).toBe(sentence)
    expect(report).toHaveBeenCalledOnce()
  })

  test('that is refused again and again says why in the end', { timeout: 20_000 }, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { requests, url } = await refuseWith(429, 'You exceeded your current quota.')
    vi.stubEnv('OPENAI_BASE_URL', url)
    const { agent } = chooseAgent({ INTENTFLOW_AGENT: 'openai', OPENAI_API_KEY: 'key' }, programs)
    expect(saidIn(await openCoffeeShop({ agent }).prompt('hello'))).toBe(
      'OpenAI refused the request: You exceeded your current quota.',
    )
    expect(requests.length).toBeGreaterThan(1)
  })
})
