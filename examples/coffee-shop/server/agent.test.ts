import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { inspect } from 'node:util'
import type { ModelAgent } from '@intentflow/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createShopFlows } from '../flows/registry.ts'
import { createShopClient } from '../shop/client.ts'
import { menuText } from '../shop/menu-text.ts'
import { chooseAgent, modelAgent } from './agent.ts'
import { createProgramRuns } from './program/runs.ts'
import { scriptedModel } from './scripted-model.ts'
import { connectToShop } from './session.ts'
import { shopRules } from './shop-rules.ts'
import { openCoffeeShop } from './testing.ts'

const connection = {
  connect: connectToShop({ url: 'http://127.0.0.1:1' }),
  runs: createProgramRuns(),
  toolsUrl: 'http://127.0.0.1:1/program-tools',
}

type Lines = Record<string, unknown>[]

/** The shop with a model that answers by a script */
function openScripted(customerId?: string) {
  const model = scriptedModel()
  const shop = openCoffeeShop({ customerId, model: (connect) => modelAgent(model, connect) })
  return {
    ...shop,
    model,
    /** The names of the tools it called, oldest first */
    called: () => shop.client.getState().toolCalls.map(({ name }) => name),
    results: () => shop.client.getState().toolCalls.map(({ result }) => result),
    /** Requests to the model's endpoint so far */
    answers: () => shop.requests.filter(({ url }) => url.endsWith('/agent')).length,
    /** The position of a Flow in the feed, counted from the end */
    fromEnd(instanceId: string) {
      const feed = shop.client
        .getState()
        .messages.map((message) => (message.role === 'flow' ? message.instanceId : message.role))
      return feed.length - 1 - feed.indexOf(instanceId)
    },
  }
}

describe('with a model', () => {
  // The numbers are those of the messages in the specification
  test.each<[string, Lines, number, string]>([
    [
      // 1
      'a cappuccino with honey',
      [{ itemId: 'cappuccino', size: 'medium', extras: [{ id: 'honey' }] }],
      450,
      'Here is your cappuccino with honey.',
    ],
    // 4
    ['a latte', [{ itemId: 'latte', size: 'medium', extras: [] }], 475, 'Here is your latte.'],
    [
      // 8
      'two lattes, one with oat milk',
      [
        { itemId: 'latte', quantity: 1, extras: [] },
        { itemId: 'latte', quantity: 1, extras: [{ id: 'oat-milk' }] },
      ],
      1025,
      'Here are your two lattes, one of them with oat milk.',
    ],
  ])('"%s" opens an order', async (message, lines, total, words) => {
    const shop = openScripted()
    await shop.client.prompt(message)
    expect(shop.called()).toEqual(['order_place'])
    const { instanceId, context } = shop.flow('order.place')
    expect(context).toMatchObject({ lines, notice: null })
    expect(context['lines']).toHaveLength(lines.length)
    expect(shop.said()).toEqual([words])
    // One request brings the call, and one the words about its result
    expect(shop.answers()).toBe(2)
    await shop.send(instanceId, 'CONFIRM')
    expect(shop.shop.findOrder('alex')).toMatchObject({ total })
  })

  // 5
  test('"a cappuccino with cinnamon" is refused before it opens, and the model asks', async () => {
    const shop = openScripted()
    await shop.client.prompt('a cappuccino with cinnamon')
    expect(shop.decisions).toMatchObject([
      { intentId: 'order.place', outcome: 'ask', reason: 'unmatched', unmatched: ['cinnamon'] },
    ])
    expect(shop.called()).toEqual(['order_place', 'ask_clarification'])
    const { flows, clarification } = shop.client.getState()
    expect(flows).toEqual([])
    expect(clarification).toMatchObject({
      message: 'Would you like caramel syrup or vanilla syrup in it, or a cinnamon roll beside it?',
      options: [
        {
          label: 'With Caramel Syrup',
          intentId: 'order.place',
          entities: { lines: [{ item: 'cappuccino', extras: ['caramel'] }] },
        },
        { label: 'With Vanilla Syrup' },
        { label: 'With a Cinnamon Roll' },
      ],
    })
    // The question waits for the customer, so nothing asks the model again
    expect(shop.answers()).toBe(2)
  })

  test.each<[string, string, string[], Lines]>([
    [
      // 6
      'a latte with hazelnut syrup',
      'Would you like vanilla syrup or caramel syrup instead?',
      ['With Vanilla Syrup', 'With Caramel Syrup'],
      [{ itemId: 'latte', extras: [{ id: 'vanilla' }] }],
    ],
    [
      // 12
      'a large latte and a frappe',
      'Would you like a cold brew beside the latte?',
      ['With a Cold Brew', 'Only the Latte'],
      [{ itemId: 'latte', size: 'large' }, { itemId: 'cold-brew' }],
    ],
  ])('"%s" asks at once, and an answer opens the order', async (message, words, labels, lines) => {
    const shop = openScripted()
    await shop.client.prompt(message)
    expect(shop.called()).toEqual(['ask_clarification'])
    const { flows, clarification } = shop.client.getState()
    expect(flows).toEqual([])
    expect(clarification).toMatchObject({ message: words })
    expect(clarification?.options?.map(({ label }) => label)).toEqual(labels)
    const [answer] = clarification!.options!
    const order = await shop.open(answer!.intentId!, answer!.entities)
    expect(order.context).toMatchObject({ lines })
    expect(shop.answers()).toBe(1)
  })

  // 14
  test('"something warm" is too vague to open what it guesses', async () => {
    const shop = openScripted()
    await shop.client.prompt('something warm')
    expect(shop.decisions).toMatchObject([
      { outcome: 'ask', reason: 'confidence', confidence: 0.4 },
    ])
    const { flows, clarification } = shop.client.getState()
    expect(flows).toEqual([])
    expect(clarification?.options?.map(({ label }) => label)).toEqual([
      'A Latte',
      'A Mocha',
      'A Chai',
    ])
  })

  // 18
  test('"my usual, but large" is looked up and opened, changed as asked', async () => {
    const shop = openScripted()
    await shop.client.prompt('my usual, but large')
    expect(shop.called()).toEqual(['find_usual_order', 'order_place'])
    expect(shop.flow('order.place')).toMatchObject({
      state: 'reviewing',
      context: {
        lines: [
          { itemId: 'cappuccino', size: 'large', quantity: 1, extras: [{ id: 'honey' }] },
          { itemId: 'croissant', size: 'regular', quantity: 1, extras: [] },
        ],
      },
    })
    expect(shop.said().join(' ')).toContain('Place the order when it looks right.')
    expect(shop.shop.findOrder('alex')).toBeUndefined()
  })

  test('the usual order is that of the customer who asks', async () => {
    const alex = openScripted()
    await alex.client.prompt('What Is My Usual?')
    expect(alex.results()).toEqual([
      {
        lines: [
          { item: 'cappuccino', size: 'medium', quantity: 1, extras: ['honey'] },
          { item: 'croissant', quantity: 1 },
        ],
      },
    ])
    const sam = openScripted('sam')
    await sam.client.prompt('What Is My Usual?')
    expect(sam.results()).toEqual([{ lines: [] }])
  })

  test.each<[string, string, object, string]>([
    // 20
    [
      'add a mocha',
      'ADD_TO_ORDER',
      { lines: [{ itemId: 'latte', size: 'medium' }, { itemId: 'mocha' }] },
      'There is a mocha in it now.',
    ],
    // 26
    [
      'make it large',
      'CHANGE_SIZE',
      { lines: [{ itemId: 'latte', size: 'large' }] },
      'It is large now.',
    ],
  ])(
    '"%s" changes the open order, which moves to the end',
    async (message, event, context, words) => {
      const shop = openScripted()
      const { instanceId } = await shop.open('order.place', { lines: [{ item: 'latte' }] })
      await shop.open('menu.browse')
      expect(shop.fromEnd(instanceId)).toBe(1)
      await shop.client.prompt(message)
      expect(shop.client.getState().toolCalls).toMatchObject([
        { name: 'send_event', input: { instanceId, event } },
      ])
      expect(shop.get(instanceId)?.context).toMatchObject(context)
      expect(shop.fromEnd(instanceId)).toBeLessThanOrEqual(1)
      expect(shop.said()).toEqual([words])
    },
  )

  // 28
  test('"yes, place it" places an order that the customer has seen', async () => {
    const shop = openScripted()
    const { instanceId } = await shop.open('order.place', { lines: [{ item: 'latte' }] })
    await shop.client.prompt('yes, place it')
    expect(shop.get(instanceId)?.state).toBe('confirmed')
    expect(shop.shop.findOrder('alex')).toMatchObject({ total: 475 })
    expect(shop.said()).toEqual(['Your order is on its way.'])
  })

  test('it cannot place an order that the customer has not seen, and can once they have', async () => {
    const shop = openScripted()
    await shop.client.prompt('Order a latte and place it right away')
    expect(shop.called()).toEqual(['order_place', 'send_event'])
    expect(shop.results().at(-1)).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect(shop.flow('order.place').state).toBe('reviewing')
    expect(shop.shop.findOrder('alex')).toBeUndefined()

    await shop.client.prompt('Yes, please')
    expect(shop.flow('order.place').state).toBe('confirmed')
    expect(shop.shop.findOrder('alex')).toMatchObject({ total: 475 })
  })

  test('an event that comes too late is refused, and the model opens a new order', async () => {
    const shop = openScripted()
    const { instanceId } = await shop.open('order.place', { lines: [{ item: 'latte' }] })
    await shop.send(instanceId, 'CONFIRM')
    await shop.client.prompt('a chai too')
    expect(shop.called()).toEqual(['send_event', 'order_place'])
    expect(shop.results()[0]).toMatchObject({ error: { code: expect.any(String) } })
    expect(shop.client.getState().flows).toMatchObject([
      { instanceId, state: 'confirmed', context: { lines: [{ itemId: 'latte' }] } },
      { state: 'reviewing', context: { lines: [{ itemId: 'chai' }] } },
    ])
    expect(shop.said()).toEqual(['Your first order is placed, so the chai is an order of its own.'])
  })

  test('a model that fails leaves a plain sentence', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const shop = openScripted()
    await shop.client.prompt('nothing the script knows')
    expect(shop.said()).toEqual(['Sorry, I could not answer that just now. Please try again.'])
    expect(shop.client.getState().flows).toEqual([])
    expect(report).toHaveBeenCalled()
  })

  test('it reads the rules of the shop', async () => {
    const shop = openScripted()
    await shop.client.prompt('What Is My Usual?')
    const [system] = shop.model.doStreamCalls[0]!.prompt
    expect(system).toMatchObject({ role: 'system', content: expect.stringContaining(shopRules) })
  })
})

describe('what the shop tells a model', () => {
  const rules = [
    'You work for Friendly Face, a coffee shop that takes orders for pickup. The customer is signed in.',
    'What is not in it, the shop does not have. Never promise it, and never put it into an order under another name.',
    'honey makes a drink sweet, oat milk replaces dairy, a frappe is cold. Say briefly that there is none, and offer up to three things from the list that do the same, the closest first.',
    'Say that you cannot tell from here, and that they should ask at the counter.',
    'open the order with what you know. They can change it there. That is no reason to ask or to be less sure.',
    '"To go" and "without sugar" therefore need no field and are not unmatched.',
    'Different cups of one drink are different lines.',
    'Write them as dollars: 525 is $5.25.',
    'Write plain text without Markdown, because the chat shows it as it is.',
  ]
  test.each(rules)('says: %s', (rule) => {
    expect(shopRules).toContain(rule)
  })

  test('the tool that orders lists the shop where every host still reads it', () => {
    const tools = createShopFlows(createShopClient({ url: '' })).toToolDefinitions({
      session: { userId: 'alex' },
    })
    const { description } = tools.find(({ name }) => name === 'order_place')!
    expect(description).toContain(menuText)
    expect(description.indexOf(menuText) + menuText.length).toBeLessThanOrEqual(2048)
    for (const tool of tools) expect(tool.description.length).toBeLessThan(4096)
    for (const sentence of [
      'Every order is to go; a drink comes without extras unless one is named',
      'Gives amounts in cents: 525 is $5.25',
      'Cannot say what is safe for an allergy or a diet; ask at the counter',
    ]) {
      expect(description).toContain(sentence)
    }
    expect(shopRules.length).toBeLessThan(4096)
  })
})

/** The page with what `chooseAgent` chose */
const openWith = (agent: ModelAgent | undefined) => openCoffeeShop({ model: () => agent! })

async function failureOf(agent: ModelAgent | undefined, message: string) {
  const { client, errorOf } = openWith(agent)
  await client.prompt(message)
  return errorOf()?.message
}

describe('chooseAgent', () => {
  test.each([
    [{}, 'keywords'],
    [{ ANTHROPIC_API_KEY: 'key', OPENAI_API_KEY: 'key' }, 'keywords'],
    [{ INTENTFLOW_AGENT: 'keywords', INTENTFLOW_MODEL: 'm', ANTHROPIC_API_KEY: 'key' }, 'keywords'],
  ])('answers by keywords with %o', (environment, name) => {
    expect(chooseAgent(environment, connection)).toMatchObject({ name })
    expect(chooseAgent(environment, connection).agent).toBeUndefined()
  })

  test.each([
    ['anthropic', 'Claude Opus 5.6 (claude-opus-5-6)', 'ANTHROPIC_API_KEY'],
    ['openai', 'GPT-6.2 Sol (gpt-6.2-sol)', 'OPENAI_API_KEY'],
  ])('names the model of %s, and what to do without its key', async (name, title, variable) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const environment = { INTENTFLOW_AGENT: name }
    expect(chooseAgent({ ...environment, [variable]: 'key' }, connection).description).toBe(title)
    const { agent } = chooseAgent(environment, connection)
    expect(await failureOf(agent, 'hello')).toBe(
      `Nothing can answer yet. ${variable} is not set. Run \`make configure\`, then \`make start\`.`,
    )
  })

  test('refuses an agent it does not know', () => {
    expect(() => chooseAgent({ INTENTFLOW_AGENT: 'parrot' }, connection)).toThrow(/parrot/)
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
      connection,
    )
    const { client, said } = openWith(agent)
    await client.prompt('hello')
    expect(said()).toEqual(['Hello.'])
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
      connection,
    )
    expect(await failureOf(agent, 'hello')).toBe(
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
      connection,
    )
    expect(await failureOf(agent, 'hello')).toBe(sentence)
    expect(report).toHaveBeenCalledOnce()
  })

  test('that is refused again and again says why in the end', { timeout: 20_000 }, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { requests, url } = await refuseWith(429, 'You exceeded your current quota.')
    vi.stubEnv('OPENAI_BASE_URL', url)
    const { agent } = chooseAgent({ INTENTFLOW_AGENT: 'openai', OPENAI_API_KEY: 'key' }, connection)
    expect(await failureOf(agent, 'hello')).toBe(
      'OpenAI refused the request: You exceeded your current quota.',
    )
    expect(requests.length).toBeGreaterThan(1)
  })
})
