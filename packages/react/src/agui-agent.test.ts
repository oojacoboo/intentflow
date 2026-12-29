import { AbstractAgent, HttpAgent } from '@ag-ui/client'
import { EventType, type Event } from '@ag-ui/core'
import { FlowError } from '@intentflow/core'
import {
  createFlowClient,
  type AgentTurn,
  type FlowDescription,
  type FlowStorage,
} from '@intentflow/core/runtime'
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest'
import { agUiAgent, type AgUiAgentOptions } from './agui-agent.ts'
import {
  answers,
  calls,
  createEndpoint,
  createTurn,
  fails,
  finishes,
  says,
  thinks,
  type Answer,
} from './endpoint.test.fixture.ts'
import { createGate } from './gate.test.fixture.ts'
import { createShop } from './shop.test.fixture.ts'

const url = 'https://shop.test/agent'

let warn: MockInstance<typeof console.warn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The AG-UI client logs every run that fails
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

/** Has one message answered by an endpoint that gives these answers in turn */
function ask(
  endpointAnswers: readonly Answer[],
  changes: Partial<AgentTurn> = {},
  options: Partial<AgUiAgentOptions> = {},
) {
  const endpoint = createEndpoint(...endpointAnswers)
  const noted = createTurn(changes)
  const agent = agUiAgent({ url, fetch: endpoint.fetch, ...options } as AgUiAgentOptions)
  return { ...noted, sent: endpoint.sent, ended: agent.run(noted.turn) }
}

const refuse = async () => {
  throw new FlowError('RATE_LIMITED', 'Not now')
}

/** More calls than the client makes requests for one message */
const endless = Array.from({ length: 9 }, (_, step) => [
  ...calls(`call-${step}`, 'send_event', {}, `step-${step}`),
  finishes(`call-${step}`),
])

const order: FlowDescription = {
  instanceId: 'order-1',
  title: 'Place Order',
  tool: 'order_place',
  status: 'open',
  state: 'review',
}

describe('one message', () => {
  test('carries out the calls in their order and asks again with the results', async () => {
    const { ended, sent, executed, written } = ask([
      [
        ...says('One moment.', 'step'),
        ...calls('call-1', 'order_place', { drink: 'latte' }),
        ...calls('call-2', 'send_event', { event: 'SET_SIZE' }),
        finishes('call-1', 'call-2'),
      ],
      [...calls('call-3', 'send_event', { event: 'ADD' }, 'step-2'), finishes('call-3')],
      [...says('Here is your order.'), finishes()],
    ])
    await ended
    expect(executed).toEqual([
      ['order_place', { drink: 'latte' }],
      ['send_event', { event: 'SET_SIZE' }],
      ['send_event', { event: 'ADD' }],
    ])
    expect(written).toEqual(['One moment.', 'Here is your order.'])
    expect(sent).toHaveLength(3)
    expect(sent[2]?.body.messages).toMatchObject([
      { role: 'user', content: 'A large latte, please' },
      {
        role: 'assistant',
        content: 'One moment.',
        toolCalls: [
          { id: 'call-1', function: { name: 'order_place', arguments: '{"drink":"latte"}' } },
          { id: 'call-2', function: { name: 'send_event', arguments: '{"event":"SET_SIZE"}' } },
        ],
      },
      { role: 'tool', toolCallId: 'call-1', content: '{"notice":"order_place 1"}' },
      { role: 'tool', toolCallId: 'call-2', content: '{"notice":"send_event 2"}' },
      { role: 'assistant', toolCalls: [{ id: 'call-3' }] },
      { role: 'tool', toolCallId: 'call-3', content: '{"notice":"send_event 3"}' },
    ])
  })

  test('begins a call when the one before it has ended', async () => {
    const first = createGate()
    const begun: string[] = []
    const { toolNamed } = createTurn()
    const slow: AgentTurn['tools'] = ['order_place', 'send_event'].map((name) => ({
      ...toolNamed(name),
      execute: async () => {
        begun.push(name)
        if (name === 'order_place') await first.opened
        return {}
      },
    }))
    const { ended } = ask(
      [
        [...calls('call-1', 'order_place'), ...calls('call-2', 'send_event'), finishes()],
        [finishes()],
      ],
      { tools: slow },
    )
    await vi.waitFor(() => expect(begun).toEqual(['order_place']))
    await Promise.resolve()
    expect(begun).toEqual(['order_place'])
    first.open()
    await ended
    expect(begun).toEqual(['order_place', 'send_event'])
  })

  test('says in every request what the tools are, and nothing in the fields it does not use', async () => {
    const { ended, sent } = ask([
      [...calls('call-1', 'order_place'), finishes('call-1')],
      [finishes()],
    ])
    await ended
    for (const { url: asked, body } of sent) {
      expect(asked).toBe(url)
      expect(body.tools).toEqual([
        {
          name: 'order_place',
          description: 'Does order_place',
          parameters: { type: 'object', properties: {} },
        },
        {
          name: 'send_event',
          description: 'Does send_event',
          parameters: { type: 'object', properties: {} },
        },
      ])
      expect(body.state ?? {}).toEqual({})
      expect(body.forwardedProps ?? {}).toEqual({})
    }
    expect(sent[0]!.body.threadId).toBe(sent[1]!.body.threadId)
    expect(sent[0]!.body.runId).not.toBe(sent[1]!.body.runId)
  })

  test('the Flows stay as they were when the turn began', async () => {
    const flows = [{ ...order }]
    const { toolNamed } = createTurn()
    const { ended, sent } = ask(
      [[...calls('call-1', 'send_event'), finishes('call-1')], [finishes()]],
      {
        flows,
        tools: [
          {
            ...toolNamed('send_event'),
            execute: async () => {
              flows[0]!.state = 'confirmed'
              return {}
            },
          },
        ],
      },
    )
    await ended
    const context = [{ description: 'flows', value: JSON.stringify([order]) }]
    expect(sent.map(({ body }) => body.context)).toEqual([context, context])
  })

  test('stops after a question without another request', async () => {
    const { toolNamed } = createTurn()
    const executed: string[] = []
    const asking: AgentTurn['tools'] = ['order_place', 'send_event'].map((name) => ({
      ...toolNamed(name),
      execute: async () => {
        executed.push(name)
        return { error: { code: 'NEEDS_CLARIFICATION', message: 'Stop here.' }, endsTurn: true }
      },
    }))
    const { ended, sent } = ask(
      [[...calls('call-1', 'order_place'), ...calls('call-2', 'send_event'), finishes()]],
      { tools: asking },
    )
    await ended
    expect(executed).toEqual(['order_place'])
    expect(sent).toHaveLength(1)
  })

  test('stops after eight steps', async () => {
    const { ended, sent, executed } = ask(endless)
    await expect(ended).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'This takes more steps than I can do at once. Tell me to go on, or ask for less.',
    })
    expect(sent).toHaveLength(8)
    // The last results reach the user, although no model reads them
    expect(executed).toHaveLength(8)
  })

  test('stops after as many steps as the application says', async () => {
    const { ended, sent } = ask(endless, {}, { maxSteps: 2 })
    await expect(ended).rejects.toThrow(FlowError)
    expect(sent).toHaveLength(2)
    for (const maxSteps of [0, 1.5, Number.NaN]) {
      expect(() => agUiAgent({ url, maxSteps })).toThrow('maxSteps must be a whole number from 1')
    }
  })

  test('a call without a result counts as pending when the run does not name it', async () => {
    const { ended, sent, executed } = ask([
      [
        ...calls('call-1', 'send_event'),
        ...calls('call-2', 'order_place'),
        answers('call-1', '{"error":{"code":"INVALID_PAYLOAD","message":"No JSON"}}'),
        finishes(),
      ],
      [finishes()],
    ])
    await ended
    expect(executed).toEqual([['order_place', {}]])
    expect(sent).toHaveLength(2)
  })

  test('a tool it does not know ends the turn', async () => {
    const { ended, sent, executed } = ask([
      [...calls('call-1', 'delete_everything'), finishes('call-1')],
    ])
    await expect(ended).rejects.toThrow('"delete_everything", which is no tool of this client')
    expect(sent).toHaveLength(1)
    expect(executed).toEqual([])
  })

  test.each<[string, Event[]]>([
    ['call-1', [...calls('call-1', 'send_event', {}, 'step-2'), finishes('call-1')]],
    ['step', [...says('Here is your order.', 'step'), finishes()]],
    ['step', [...calls('call-2', 'send_event'), finishes('call-2')]],
  ])('the id "%s" of an earlier answer ends the turn when it comes again', async (id, again) => {
    const { ended, executed } = ask([
      [...says('One moment.', 'step'), ...calls('call-1', 'order_place'), finishes('call-1')],
      again,
    ])
    await expect(ended).rejects.toThrow(
      `The endpoint used the id "${id}" again, for another message or call`,
    )
    expect(executed).toEqual([['order_place', {}]])
  })

  test('two calls with one id in one answer end the turn, and none is carried out', async () => {
    const { ended, executed } = ask([
      [...calls('call-1', 'order_place'), ...calls('call-1', 'send_event'), finishes('call-1')],
    ])
    await expect(ended).rejects.toThrow('The endpoint used the id "call-1" again')
    expect(executed).toEqual([])
  })

  test('input that is no JSON reaches the tool, which refuses it', async () => {
    const { ended, executed } = ask([
      [...calls('call-1', 'order_place', '{"drink": lat'), finishes('call-1')],
      [finishes()],
    ])
    await ended
    expect(executed).toEqual([['order_place', '{"drink": lat']])
  })
})

describe('the conversation', () => {
  test('sends the calls of the running message only', async () => {
    const registry = createShop().registry
    const endpoint = createEndpoint(
      [
        ...calls('call-1', 'order_place', { drink: 'mocha', unmatched: [], confidence: 1 }),
        finishes('call-1'),
      ],
      [...says('Here is your mocha.'), finishes()],
      [...says('You are welcome.'), finishes()],
    )
    const client = createFlowClient({
      registry,
      agent: agUiAgent({ url, fetch: endpoint.fetch }),
    })
    await client.prompt('A mocha')
    expect(client.getState()).toMatchObject({
      errors: {},
      flows: [{ intentId: 'order.place', props: { drink: 'Mocha' } }],
    })
    await client.prompt('Thank you')
    expect(endpoint.sent[1]?.body.messages.map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'tool',
    ])
    expect(endpoint.sent[2]?.body.messages).toMatchObject([
      { role: 'user', content: 'A mocha' },
      { role: 'assistant', content: 'Here is your mocha.' },
      { role: 'user', content: 'Thank you' },
    ])
    expect(JSON.stringify(endpoint.sent[2]?.body.messages)).not.toContain('call-1')
  })

  test('sends at most the last 100 things that were said, and the new message', async () => {
    const messages = Array.from({ length: 130 }, (_, position) => ({
      role: position % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `Said ${position}`,
    }))
    const { ended, sent } = ask([[finishes()]], { messages })
    await ended
    const contents = sent[0]!.body.messages.map(({ content }) => content)
    expect(contents).toHaveLength(101)
    expect(contents[0]).toBe('Said 30')
    expect(contents.at(-1)).toBe('A large latte, please')
  })

  test('brings back what the endpoint kept with a call, and nothing else that it wrote', async () => {
    const kept: Event = {
      type: EventType.REASONING_ENCRYPTED_VALUE,
      subtype: 'tool-call',
      entityId: 'call-1',
      encryptedValue: 'reasoning',
    }
    const activity: Event = {
      type: EventType.ACTIVITY_SNAPSHOT,
      messageId: 'activity-1',
      activityType: 'plan',
      content: {},
    }
    const { ended, sent } = ask([
      [
        activity,
        ...thinks('They want a latte', 'reasoning-1'),
        ...calls('call-1', 'order_place'),
        kept,
        finishes('call-1'),
      ],
      [finishes()],
    ])
    await ended
    // `createAgentHandler` refuses every other role
    expect(sent[1]?.body.messages).toMatchObject([
      { role: 'user' },
      { role: 'assistant', toolCalls: [{ id: 'call-1', encryptedValue: 'reasoning' }] },
      { role: 'tool' },
    ])
  })

  test('two texts in one answer are two paragraphs', async () => {
    const { ended, written } = ask([[...says('One.', 'a'), ...says('Two.', 'b'), finishes()]])
    await ended
    expect(written.join('')).toBe('One.\n\nTwo.')
  })
})

describe("the endpoint's own tools", () => {
  test('are shown with their results, and not carried out', async () => {
    const { ended, sent, shown, executed } = ask([
      [
        ...calls('call-1', 'search_help', { query: 'milk' }),
        answers('call-1', '["We have oat milk"]'),
        ...calls('call-2', 'weather'),
        answers('call-2', 'sunny'),
        ...says('We have oat milk.'),
        finishes(),
      ],
    ])
    await ended
    expect(shown).toEqual([
      { name: 'search_help', input: { query: 'milk' }, result: ['We have oat milk'] },
      { name: 'weather', input: {}, result: 'sunny' },
    ])
    expect(executed).toEqual([])
    expect(sent).toHaveLength(1)
  })

  test('one is shown while it runs, and as failed when the run breaks off', async () => {
    const { ended, shown } = ask([
      [...calls('call-1', 'search_help'), fails('Too many orders', 'RATE_LIMITED')],
    ])
    await expect(ended).rejects.toThrow('Too many orders')
    expect(shown).toEqual([
      { name: 'search_help', input: {}, result: { error: { message: 'It has no result.' } } },
    ])
  })

  test('one that the client does not show any more fails nothing', async () => {
    const { ended, written } = ask(
      [[...calls('call-1', 'search_help'), answers('call-1', '1'), ...says('Done.'), finishes()]],
      { runTool: refuse },
    )
    await ended
    expect(written).toEqual(['Done.'])
  })
})

describe('the connection', () => {
  test('makes the headers anew for each request', async () => {
    let made = 0
    const headers = async () => ({ Authorization: `Bearer ${(made += 1)}` })
    const { ended, sent } = ask(
      [[...calls('call-1', 'order_place'), finishes('call-1')], [finishes()]],
      {},
      { headers },
    )
    await ended
    expect(sent.map(({ headers: { authorization } }) => authorization)).toEqual([
      'Bearer 1',
      'Bearer 2',
    ])
  })

  test('takes headers that never change', async () => {
    const { ended, sent } = ask([[finishes()]], {}, { headers: { 'X-Shop': 'north' } })
    await ended
    expect(sent[0]?.headers).toMatchObject({ 'x-shop': 'north' })
  })

  test('says what the function for the headers says', async () => {
    const { ended, sent } = ask([[finishes()]], {}, { headers: refuse })
    await expect(ended).rejects.toMatchObject({ message: 'Not now' })
    expect(sent).toEqual([])
  })

  test('follows no redirect', async () => {
    const seen: (RequestRedirect | undefined)[] = []
    const fetch = async (_url: string, init: RequestInit) => {
      seen.push(init.redirect)
      return new Response(null, { status: 307, headers: { location: 'https://elsewhere.test/' } })
    }
    const { ended } = ask([], {}, { fetch })
    await expect(ended).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(seen).toEqual(['manual'])
  })

  test('runs on an agent of another kind, on a copy for each request', async () => {
    const endpoint = createEndpoint(
      [...calls('call-1', 'order_place'), finishes('call-1')],
      [...says('Here it is.'), finishes()],
    )
    const agent = new HttpAgent({ url, fetch: endpoint.fetch, threadId: 'its-own' })
    const { ended, written } = ask([], {}, { agent, url: undefined, fetch: undefined } as never)
    await ended
    expect(written).toEqual(['Here it is.'])
    expect(endpoint.sent.map(({ body }) => body.threadId)).toEqual(['its-own', 'its-own'])
    expect(agent).toBeInstanceOf(AbstractAgent)
    expect(agent.messages).toEqual([])
  })
})

/** An agent with a thread of its own, and the threads that its endpoint was asked in */
function connectOwn() {
  const { fetch, sent } = createEndpoint([...says('Hello'), finishes()])
  const connect = () => agUiAgent({ agent: new HttpAgent({ url, fetch, threadId: 'its-own' }) })
  return { connect, threads: () => sent.map(({ body }) => body.threadId) }
}

describe('the thread', () => {
  type Fetch = ReturnType<typeof createEndpoint>['fetch']
  const connections = [
    { name: 'an address', own: /./, connect: (fetch: Fetch) => agUiAgent({ url, fetch }) },
    {
      name: 'an agent',
      own: /^its-own$/,
      connect: (fetch: Fetch) =>
        agUiAgent({ agent: new HttpAgent({ url, fetch, threadId: 'its-own' }) }),
    },
  ]
  test.each(connections)(
    'with $name, is the same for a conversation, and a new one after the client was cleared',
    async ({ connect, own }) => {
      const { fetch, sent } = createEndpoint([...says('Hello'), finishes()])
      const { registry } = createShop()
      const client = createFlowClient({ registry, agent: connect(fetch) })
      await client.prompt('hi')
      await client.prompt('and hi again')
      await client.clear()
      await client.prompt('good morning')
      await client.prompt('and a good one')
      const [first, second, third, fourth] = sent.map(({ body }) => body.threadId)
      expect(first).toMatch(own)
      expect(third).toMatch(/./)
      expect(third).not.toBe(first)
      expect([second, fourth]).toEqual([first, third])
      expect(sent.map(({ body }) => body.messages.length)).toEqual([1, 3, 1, 3])
    },
  )

  describe('that an agent has of its own', () => {
    const { registry } = createShop()

    test('is not that of a conversation after the one that was kept', async () => {
      const { connect, threads } = connectOwn()
      const texts = new Map<string, string>()
      const storage: FlowStorage = {
        getItem: (key) => texts.get(key) ?? null,
        setItem: (key, text) => void texts.set(key, text),
        removeItem: (key) => void texts.delete(key),
      }
      await createFlowClient({ registry, storage, agent: connect() }).prompt('hi')
      const reloaded = createFlowClient({ registry, storage, agent: connect() })
      expect(reloaded.getState().messages).toHaveLength(2)
      await reloaded.clear()
      await reloaded.prompt('good morning')
      const [first, second] = threads()
      expect(first).toBe('its-own')
      expect(second).toMatch(/./)
      expect(second).not.toBe('its-own')
    })

    test('is not that of a new one whose first message never came to the agent', async () => {
      const { connect, threads } = connectOwn()
      const asked = connect()
      const client = createFlowClient({
        registry,
        agent: {
          async run(turn) {
            if (turn.text !== 'help') return asked.run(turn)
            turn.write('Ask for a drink.')
            return undefined
          },
        },
      })
      await client.prompt('hi')
      await client.clear()
      await client.prompt('help')
      await client.prompt('a latte')
      await client.clear()
      const stopped = client.prompt('hi')
      await client.stop()
      await stopped
      await client.prompt('a mocha')
      expect(threads()[0]).toBe('its-own')
      expect(new Set(threads()).size).toBe(3)
    })

    test('is not that of another client either', async () => {
      const { connect, threads } = connectOwn()
      const agent = connect()
      await createFlowClient({ registry, agent }).prompt('hi')
      await createFlowClient({ registry, agent }).prompt('good morning')
      expect(threads()[0]).toBe('its-own')
      expect(threads()[1]).not.toBe('its-own')
    })
  })

  test('of an answer that was stopped is not that of the next conversation', async () => {
    const { fetch, sent } = createEndpoint([...says('Hello'), finishes()])
    const asked = createGate()
    let hold: Promise<void> | undefined = asked.opened
    const client = createFlowClient({
      registry: createShop().registry,
      agent: agUiAgent({
        url,
        fetch,
        headers: async () => {
          await hold
          return {}
        },
      }),
    })
    const old = client.prompt('hi')
    await Promise.resolve()
    await client.clear()
    hold = undefined
    await client.prompt('good morning')
    asked.open()
    await old
    await client.prompt('and a good one')
    expect(sent.map(({ body }) => body.messages.length)).toEqual([1, 3])
    expect(sent[1]!.body.threadId).toBe(sent[0]!.body.threadId)
  })
})

describe('on React Native', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { product: 'ReactNative' })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('nothing is sent with a fetch that may follow redirects, and a developer learns why', async () => {
    const { ended, sent } = ask([[finishes()]])
    await expect(ended).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(sent).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      '[intentflow] The run did not go through',
      expect.objectContaining({ message: expect.stringContaining('fetchHonorsManualRedirect') }),
    )
  })

  test('requests go out with a fetch that is declared not to', async () => {
    const answer = [...says('Hello'), finishes()]
    const { ended, written } = ask([answer], {}, { fetchHonorsManualRedirect: true })
    await ended
    expect(written).toEqual(['Hello'])
  })
})

describe('a request that fails', () => {
  const unreachable = {
    code: 'SERVICE_UNAVAILABLE',
    message: 'The service cannot be reached. Please try again.',
  }

  test('with RUN_ERROR shows the message of a known code', async () => {
    const { ended } = ask([[fails('Too many orders', 'RATE_LIMITED')]])
    await expect(ended).rejects.toMatchObject({ code: 'RATE_LIMITED', message: 'Too many orders' })
  })

  test('with RUN_ERROR hides the message of another agent', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    for (const [message, code] of [
      ['ECONNREFUSED 10.0.0.1', 'boom'],
      ['ECONNREFUSED 10.0.0.1', undefined],
      ['ECONNREFUSED 10.0.0.1', 'INTERNAL_ERROR'],
    ] as const) {
      const { fetch } = createEndpoint([fails(message, code)])
      const client = createFlowClient({
        registry: createShop().registry,
        agent: agUiAgent({ url, fetch }),
        onError,
      })
      // oxlint-disable-next-line no-await-in-loop -- one after the other reads better in a failure
      await client.prompt('A latte')
      const said = JSON.stringify(client.getState())
      expect(said).toContain('Sorry, I could not answer that just now. Please try again.')
      expect(said).not.toContain('ECONNREFUSED')
    }
    // The application learns it
    expect(onError).toHaveBeenCalledTimes(3)
    expect(String(onError.mock.calls[0]?.[0].cause)).toContain('ECONNREFUSED')
  })

  test('without a connection says so, and is not logged as a mistake', async () => {
    const { ended } = ask([new Error('socket closed')])
    await expect(ended).rejects.toMatchObject(unreachable)
    expect(warn).not.toHaveBeenCalled()
  })

  test('with a stream that stops half way is not taken for a success', async () => {
    const { ended, written } = ask([says('One mom')])
    await expect(ended).rejects.toMatchObject(unreachable)
    expect(written).toEqual(['One mom'])
  })

  test('with an HTTP status shows the error in the body', async () => {
    const payload = new FlowError('AUTH_REQUIRED', 'Please sign in', { instanceId: 'x' })
    const { ended } = ask([Response.json(payload.toPayload(), { status: 401 })])
    const error = await ended.then(
      () => undefined,
      (thrown: unknown) => thrown as FlowError,
    )
    expect(error).toMatchObject({ code: 'AUTH_REQUIRED', message: 'Please sign in' })
    // No Flow is concerned
    expect(error?.instanceId).toBeUndefined()
  })

  test('with an HTTP status and a code only a newer endpoint knows shows its message', async () => {
    const payload = {
      code: 'SHOP_CLOSED',
      category: 'external',
      message: 'We open at 7.',
      recoverable: false,
    }
    const { ended } = ask([Response.json(payload, { status: 503 })])
    await expect(ended).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'We open at 7.',
      recoverable: false,
      details: { code: 'SHOP_CLOSED' },
    })
  })

  test('with an HTTP status and no such body reports the status', async () => {
    const { ended } = ask([new Response('<h1>Bad gateway</h1>', { status: 502 })])
    await expect(ended).rejects.toMatchObject({ ...unreachable, details: { status: 502 } })
  })
})

describe('a message that the user stopped', () => {
  test('is aborted, and is no error', async () => {
    const controller = new AbortController()
    let requestSignal: AbortSignal | null | undefined
    const fetch = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        requestSignal = init.signal
        init.signal!.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        )
      })
    const { ended } = ask([], { signal: controller.signal }, { fetch })
    await vi.waitFor(() => expect(requestSignal).toBeDefined())
    controller.abort()
    await ended
    expect(requestSignal?.aborted).toBe(true)
    expect(warn).not.toHaveBeenCalled()
  })

  test('begins no further call and no further request', async () => {
    const controller = new AbortController()
    const { toolNamed } = createTurn()
    const executed: string[] = []
    const tools: AgentTurn['tools'] = ['order_place', 'send_event'].map((name) => ({
      ...toolNamed(name),
      execute: async () => {
        executed.push(name)
        controller.abort()
        return {}
      },
    }))
    const { ended, sent } = ask(
      [[...calls('call-1', 'order_place'), ...calls('call-2', 'send_event'), finishes()]],
      { signal: controller.signal, tools },
    )
    await ended
    expect(executed).toEqual(['order_place'])
    expect(sent).toHaveLength(1)
  })

  test('sends nothing when it was stopped before', async () => {
    const { ended, sent } = ask([[finishes()]], { signal: AbortSignal.abort() })
    await ended
    expect(sent).toEqual([])
  })
})
