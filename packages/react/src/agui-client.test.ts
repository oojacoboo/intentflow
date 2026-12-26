import { HttpAgent } from '@ag-ui/client'
import { EventType, type Event } from '@ag-ui/core'
import { FlowError, type ClientMessage } from '@intentflow/core'
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest'
import { createAgUiClient, type AgUiClient, type AgUiClientOptions } from './agui-client.ts'
import {
  clarifyEvent,
  createFakeServer,
  customEvent,
  cutOff,
  errorEvent,
  flowEvent,
  runErrorEvent,
  textEvents,
  toolCallEvents,
  toolResultEvent,
  type FakeAnswer,
} from './fake-server.test.fixture.ts'
import { createGate } from './gate.test.fixture.ts'
import {
  confirmedOrder,
  latte,
  orderFlow,
  orderSnapshot,
  processingOrder,
} from './order-flow.test.fixture.ts'

const url = 'https://agent.test/'

function connect(answer: FakeAnswer, options: Partial<AgUiClientOptions> = {}) {
  const server = createFakeServer(answer)
  const client = createAgUiClient({ url, fetch: server.fetch, ...options } as AgUiClientOptions)
  return { server, client }
}

/** A client that already holds one order; the script answers what follows */
async function connectWithOrder(answer: FakeAnswer, options?: Partial<AgUiClientOptions>) {
  const connected = connect(
    (message, input) =>
      message?.type === 'sync' ? [flowEvent(orderSnapshot())] : answer(message, input),
    options,
  )
  await connected.client.sync()
  return connected
}

const eventIdOf = (message: ClientMessage | undefined) =>
  message && 'eventId' in message ? message.eventId : ''

const failedState = (code: string, message: string) => ({
  status: 'idle',
  errors: { '': { code, message } },
})

let warn: MockInstance<typeof console.warn>
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  // The AG-UI client logs every run that fails
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('a prompt', () => {
  test('shows the user message at once and then the answer', async () => {
    const { client, server } = connect(() => [
      ...textEvents('m1', 'Here is ', 'your order.'),
      flowEvent(orderSnapshot()),
    ])
    const answered = client.prompt('A latte, please')
    expect(client.getState()).toMatchObject({
      status: 'running',
      messages: [{ role: 'user', text: 'A latte, please' }],
    })
    await answered
    expect(client.getState()).toMatchObject({
      status: 'idle',
      flows: [{ instanceId: 'order-1' }],
      messages: [
        { role: 'user', text: 'A latte, please' },
        { role: 'assistant', text: 'Here is your order.' },
        { role: 'flow', instanceId: 'order-1' },
      ],
    })
    expect(server.inputs[0]).toMatchObject({
      messages: [{ role: 'user', content: 'A latte, please' }],
    })
    expect(server.messages()).toEqual([undefined])
  })

  test('without text is not sent', async () => {
    const { client, server } = connect(() => [])
    await client.prompt('  ')
    expect(server.inputs).toEqual([])
  })

  test('sends the earlier turns along', async () => {
    const { client, server } = connect((_, { runId }) => textEvents(`answer-${runId}`, 'Sure'))
    await client.prompt('First')
    await client.prompt('Second')
    expect(server.inputs[1]?.messages.map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'user',
    ])
  })
})

describe('an answer in several steps', () => {
  test('shows each message as it grows, beside the calls of its tools', async () => {
    const gate = createGate()
    const { client } = connect(async function* () {
      const [start, first, second, end] = textEvents('m1', 'One ', 'moment.')
      yield start!
      yield first!
      await gate.opened
      yield second!
      yield end!
      yield* toolCallEvents('c1', 'order_place', { drink: 'latte' })
      yield flowEvent(orderSnapshot())
      yield toolResultEvent('c1', '{"flow":{"instanceId":"order-1"}}')
      yield* textEvents('m2', 'Check it, ', 'then confirm.')
    })
    const texts = new Set<string>()
    const statuses = new Set<string>()
    client.subscribe(() => {
      const { messages, toolCalls } = client.getState()
      for (const message of messages) if (message.role === 'assistant') texts.add(message.text)
      for (const { status } of toolCalls) statuses.add(status)
    })
    const answered = client.prompt('A latte')
    await vi.waitFor(() => expect([...texts]).toEqual(['One ']))
    gate.open()
    await answered

    expect([...texts]).toEqual(['One ', 'One moment.', 'Check it, ', 'Check it, then confirm.'])
    expect([...statuses]).toEqual(['running', 'done'])
    const { messages, toolCalls } = client.getState()
    expect(messages.map(({ role, id }) => (role === 'user' ? role : id))).toEqual([
      'user',
      'm1',
      'order-1',
      'm2',
    ])
    expect(toolCalls).toEqual([
      {
        id: 'c1',
        name: 'order_place',
        input: { drink: 'latte' },
        status: 'done',
        result: { flow: { instanceId: 'order-1' } },
        messageId: messages[0]!.id,
      },
    ])
  })

  test('marks a call that failed, and reads a result that is no JSON', async () => {
    const { client } = connect(() => [
      ...toolCallEvents('c1', 'search', { query: 'milk' }),
      ...toolCallEvents('c2', 'search', { query: 'tea' }),
      toolResultEvent('c1', '{"error":{"code":"MUTATION_FAILED","message":"It did not work."}}'),
      toolResultEvent('c2', 'three pages'),
    ])
    await client.prompt('Search')
    expect(client.getState().toolCalls).toMatchObject([
      { id: 'c1', status: 'failed', result: { error: { code: 'MUTATION_FAILED' } } },
      { id: 'c2', status: 'done', result: 'three pages' },
    ])
  })

  test('keeps the text that came before a failure, and leaves no call running', async () => {
    const { client } = connect((message) =>
      message
        ? []
        : [
            ...textEvents('m1', 'Let me look'),
            ...toolCallEvents('c1', 'search', {}),
            runErrorEvent('The run broke off.', 'INTERNAL_ERROR'),
          ],
    )
    await client.prompt('Search')
    expect(client.getState()).toMatchObject({
      status: 'idle',
      messages: [{ role: 'user' }, { role: 'assistant', text: 'Let me look' }],
      toolCalls: [{ id: 'c1', status: 'failed' }],
      errors: { '': { message: 'The run broke off.' } },
    })
  })
})

test('each action becomes one client message with its own eventId', async () => {
  const { client, server } = await connectWithOrder((message) => {
    const ackEventIds = [eventIdOf(message)]
    return [flowEvent(orderSnapshot({ revision: server.inputs.length, ackEventIds }))]
  })
  await client.send('order-1', { type: 'SELECT_PAYMENT', id: 'cash' })
  await client.send('order-1', 'CONFIRM')
  await client.invoke('order.track', { orderId: 'A7' }, { displayMode: 'modal' })
  await client.dismiss('order-1', 'navigation')

  const messages = server.messages()
  expect(messages).toEqual([
    { type: 'sync' },
    {
      type: 'event',
      eventId: expect.any(String),
      instanceId: 'order-1',
      event: { type: 'SELECT_PAYMENT', id: 'cash' },
      expectedRevision: 1,
    },
    {
      type: 'event',
      eventId: expect.any(String),
      instanceId: 'order-1',
      event: { type: 'CONFIRM' },
      expectedRevision: 2,
    },
    {
      type: 'invoke',
      eventId: expect.any(String),
      intentId: 'order.track',
      entities: { orderId: 'A7' },
      displayMode: 'modal',
    },
    {
      type: 'dismiss',
      eventId: expect.any(String),
      instanceId: 'order-1',
      reason: 'navigation',
      expectedRevision: 4,
    },
  ])
  const eventIds = messages.slice(1).map((message) => eventIdOf(message))
  expect(new Set(eventIds).size).toBe(4)
})

describe('the thread', () => {
  test('keeps one generated id', async () => {
    const { client, server } = connect(() => [])
    await client.sync()
    await client.sync()
    expect(client.threadId).toMatch(/\w/)
    expect(server.inputs.map(({ threadId }) => threadId)).toEqual([
      client.threadId,
      client.threadId,
    ])
  })

  test('takes the id it is given, and sends the headers', async () => {
    const server = createFakeServer(() => [])
    const fetch = vi.fn<typeof server.fetch>(server.fetch)
    const client = createAgUiClient({
      url,
      fetch,
      threadId: 'thread-1',
      headers: { Authorization: 'Bearer token' },
    })
    await client.sync()
    expect(server.inputs[0]?.threadId).toBe('thread-1')
    expect(fetch).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer token' }),
      }),
    )
  })
})

test('an agent keeps its own thread', async () => {
  const server = createFakeServer(() => [flowEvent(orderSnapshot())])
  const agent = new HttpAgent({ url, fetch: server.fetch, threadId: 'agent-thread' })
  const client = createAgUiClient({ agent })
  await client.sync()
  expect(client.threadId).toBe('agent-thread')
  expect(client.getState().flows).toHaveLength(1)
})

describe('on React Native', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { product: 'ReactNative' })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('nothing is sent with a fetch that may follow redirects, and a developer learns why', async () => {
    const { client, server } = connect(() => [flowEvent(orderSnapshot())])
    await client.sync()
    expect(server.inputs).toEqual([])
    expect(client.getState().errors).toMatchObject({ '': { code: 'SERVICE_UNAVAILABLE' } })
    expect(warn).toHaveBeenCalledWith(
      '[intentflow] The run did not go through',
      expect.objectContaining({ message: expect.stringContaining('fetchHonorsManualRedirect') }),
    )
  })

  test('requests go out with a fetch that is declared not to', async () => {
    const { client } = connect(() => [flowEvent(orderSnapshot())], {
      fetchHonorsManualRedirect: true,
    })
    await client.sync()
    expect(client.getState()).toMatchObject({ flows: [{ instanceId: 'order-1' }], errors: {} })
  })
})

test('a missing connection is not logged as a mistake', async () => {
  const client = createAgUiClient({
    url,
    fetch: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  await client.sync()
  expect(client.getState().errors).toMatchObject({ '': { code: 'SERVICE_UNAVAILABLE' } })
  expect(warn).not.toHaveBeenCalled()
})

test.each<[string, (client: AgUiClient, text: string) => Promise<void>]>([
  ['prompts', (client, text) => client.prompt(text)],
  ['actions', (client) => client.invoke('order.place')],
])('%s wait for each other', async (_, act) => {
  const gates = [createGate(), createGate()]
  const { client, server } = connect(async function* () {
    const run = server.inputs.length
    await gates[run - 1]?.opened
    yield* textEvents(`m${run}`, `Answer ${run}`)
  })
  const first = act(client, 'One')
  const second = act(client, 'Two')
  await vi.waitFor(() => expect(server.inputs).toHaveLength(1))
  gates[1]?.open()
  await Promise.resolve()
  expect(server.inputs).toHaveLength(1)
  gates[0]?.open()
  await first
  expect(client.getState().status).toBe('running')
  await second
  const { status, messages } = client.getState()
  expect(status).toBe('idle')
  expect(messages.filter(({ role }) => role === 'assistant')).toMatchObject([
    { text: 'Answer 1' },
    { text: 'Answer 2' },
  ])
})

/** An answer in words, and the result of a tool */
const says = (run: string) => [
  ...textEvents(`answer-${run}`, `Answer ${run}`),
  ...toolCallEvents(`call-${run}`, 'search', { query: 'milk' }),
  toolResultEvent(`call-${run}`, JSON.stringify('x'.repeat(5000))),
]

describe('what a request carries', () => {
  test('the words of the conversation, and no results of tools', async () => {
    const { client, server } = connect(() => says(String(server.inputs.length)))
    for (let turn = 0; turn < 30; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await client.prompt(`Prompt ${turn}`)
    }
    const { messages } = server.inputs.at(-1)!
    expect(new Set(messages.map(({ role }) => role))).toEqual(new Set(['user', 'assistant']))
    expect(messages.at(-2)).toEqual(expect.objectContaining({ content: 'Answer 29' }))
    expect(JSON.stringify(messages).length).toBeLessThan(10_000)
    expect(client.getState().toolCalls).toHaveLength(30)
  })

  test('at most the last 100 things that were said, and what the application wrote first', async () => {
    const server = createFakeServer(() => textEvents(`m${server.inputs.length}`, 'Sure'))
    const agent = new HttpAgent({
      url,
      fetch: server.fetch,
      initialMessages: [{ id: 'rules', role: 'system', content: 'Be kind.' }],
    })
    const client = createAgUiClient({ agent })
    for (let turn = 0; turn < 60; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await client.prompt(`Prompt ${turn}`)
    }
    const { messages } = server.inputs.at(-1)!
    expect(messages).toHaveLength(102)
    expect(messages[0]).toMatchObject({ role: 'system' })
    expect(messages.at(-1)).toMatchObject({ content: 'Prompt 59' })
  })

  test('no conversation, when it is not a prompt', async () => {
    const { client, server } = await connectWithOrder((message) =>
      message ? textEvents('beside', 'It is on its way') : says('1'),
    )
    await client.prompt('Hello')
    await client.send('order-1', 'CONFIRM')
    await client.invoke('order.track')
    await client.dismiss('order-1')
    await client.sync()
    const others = server.inputs.filter(({ forwardedProps }) => forwardedProps?.intentflow)
    expect(others).toHaveLength(5)
    expect(others.map(({ messages }) => messages)).toEqual([[], [], [], [], []])

    // What was said then is still part of the conversation
    await client.prompt('Thanks')
    expect(server.inputs.at(-1)!.messages.map(({ content }) => content)).toEqual([
      'Hello',
      'Answer 1',
      'It is on its way',
      'Thanks',
    ])
  })
})

describe('send', () => {
  test('is true when the server acknowledges the event', async () => {
    const { client } = await connectWithOrder((message) => [
      flowEvent(
        orderSnapshot({ ...processingOrder, revision: 2, ackEventIds: [eventIdOf(message)] }),
      ),
      flowEvent(
        orderSnapshot({ ...confirmedOrder, revision: 3, ackEventIds: [eventIdOf(message)] }),
      ),
    ])
    const sent = client.send('order-1', 'CONFIRM')
    expect(client.getState().pending['order-1']).toHaveLength(1)
    // Without the Flow's definition nothing is predicted
    expect(client.getState().flows[0]).toMatchObject({ state: 'review' })
    expect(await sent).toBe(true)
    expect(client.getState()).toMatchObject({ pending: {}, flows: [confirmedOrder] })
  })

  test('is false when the server refuses the event', async () => {
    const { client } = await connectWithOrder((message) => [
      errorEvent('INVALID_TRANSITION', 'Not now', {
        instanceId: 'order-1',
        eventId: eventIdOf(message),
      }),
    ])
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState().errors).toMatchObject({ 'order-1': { code: 'INVALID_TRANSITION' } })
  })

  test('keeps an error whose code only a newer server knows', async () => {
    const { client } = await connectWithOrder((message) => [
      customEvent('intentflow.error', {
        code: 'QUOTA_EXCEEDED',
        category: 'permission',
        message: 'You have ordered enough for today.',
        recoverable: false,
        instanceId: 'order-1',
        eventId: eventIdOf(message),
      }),
    ])
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState().errors).toMatchObject({
      'order-1': { code: 'QUOTA_EXCEEDED', category: 'permission', recoverable: false },
    })
  })

  test('is false when a handler fails after the event was accepted', async () => {
    const { client } = await connectWithOrder((message) => {
      const eventId = eventIdOf(message)
      return [
        flowEvent(orderSnapshot({ ...processingOrder, revision: 2, ackEventIds: [eventId] })),
        // An error without an instanceId belongs to the instance the event was for
        errorEvent('MUTATION_FAILED', 'Declined', { eventId }),
        flowEvent(orderSnapshot({ revision: 3, ackEventIds: [eventId] })),
      ]
    })
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState()).toMatchObject({
      flows: [{ state: 'review' }],
      errors: { 'order-1': { message: 'Declined' } },
    })
  })

  test('is false when the run fails after the event was accepted', async () => {
    const { client } = await connectWithOrder((message) => [
      flowEvent(
        orderSnapshot({ ...processingOrder, revision: 2, ackEventIds: [eventIdOf(message)] }),
      ),
      runErrorEvent('It took too long', 'TIMEOUT'),
    ])
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState().errors).toMatchObject({ '': { code: 'TIMEOUT' } })
  })

  test('is false for an instance that is not live, without a run', async () => {
    const { client, server } = connect(() => [])
    expect(await client.send('gone-1', 'CONFIRM')).toBe(false)
    expect(server.inputs).toEqual([])
  })

  test('is false when the instance goes while the event waits', async () => {
    const { client, server } = await connectWithOrder(() => [
      flowEvent(orderSnapshot({ revision: 2, status: 'dismissed' })),
    ])
    const dismissed = client.dismiss('order-1')
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    await dismissed
    expect(server.messages().map((message) => message?.type)).toEqual(['sync', 'dismiss'])
    expect(client.getState()).toMatchObject({ status: 'idle', pending: {}, errors: {} })
  })
})

describe('dismiss', () => {
  test('removes an instance the server no longer knows', async () => {
    const { client } = await connectWithOrder((message) => [
      errorEvent('INSTANCE_NOT_FOUND', 'Gone', {
        instanceId: 'order-1',
        eventId: eventIdOf(message),
      }),
    ])
    await client.dismiss('order-1')
    expect(client.getState()).toMatchObject({ flows: [], errors: {} })
  })

  test('keeps the instance when the server refuses', async () => {
    const { client } = await connectWithOrder((message) => [
      errorEvent('INVALID_TRANSITION', 'Finish this first', {
        instanceId: 'order-1',
        eventId: eventIdOf(message),
      }),
    ])
    await client.dismiss('order-1')
    expect(client.getState()).toMatchObject({
      flows: [{ instanceId: 'order-1' }],
      errors: { 'order-1': { message: 'Finish this first' } },
    })
  })

  test('sends nothing for an instance that is already gone', async () => {
    const { client, server } = connect(() => [])
    await client.dismiss('gone-1')
    expect(server.inputs).toEqual([])
  })
})

describe('what a server sends', () => {
  test('is ignored with one warning when it is not valid', async () => {
    const { client } = connect(() => [
      flowEvent({ ...orderSnapshot(), revision: -1 }),
      customEvent('intentflow.error', { code: 'NOPE' }),
      customEvent('intentflow.clarify', { question: 'Which?' }),
      customEvent('intentflow.added_later', {}),
    ])
    await client.sync()
    expect(client.getState()).toMatchObject({
      flows: [],
      errors: { '': { code: 'INTERNAL_ERROR' } },
      status: 'idle',
    })
    expect(client.getState().clarification).toBeUndefined()
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      '[intentflow] Ignored a Flow snapshot that is not valid',
      '[intentflow] Ignored an error that is not valid',
      '[intentflow] Ignored a clarification that is not valid',
      '[intentflow] Ignored the event "intentflow.added_later"',
    ])
  })

  test('is ignored without a warning when it belongs to someone else', async () => {
    const { client } = connect(() => [
      customEvent('copilotkit.something', { any: 1 }),
      { type: EventType.ACTIVITY_SNAPSHOT, messageId: 'a', activityType: 'a2ui', content: {} },
    ])
    const before = client.getState()
    await client.sync()
    expect(client.getState()).toEqual(before)
    expect(warn).not.toHaveBeenCalled()
  })

  test('is not warned about in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const { client } = connect(() => [customEvent('intentflow.added_later', {})])
    await client.sync()
    vi.unstubAllEnvs()
    expect(warn).not.toHaveBeenCalled()
  })

  test('may be a question, which goes when the user acts', async () => {
    const clarify = { message: 'Which one?', options: [{ label: 'Latte', text: 'latte' }] }
    const { client } = connect((_, { messages }) =>
      messages.length === 1 ? [clarifyEvent(clarify)] : [],
    )
    await client.prompt('A coffee')
    expect(client.getState().clarification).toEqual(clarify)
    const answered = client.prompt('latte')
    expect(client.getState().clarification).toBeUndefined()
    await answered
  })

  test('may be the whole history of the thread', async () => {
    const { client } = connect(() => [
      {
        type: EventType.MESSAGES_SNAPSHOT,
        messages: [
          { id: 'm1', role: 'user', content: 'A latte' },
          { id: 'm2', role: 'system', content: 'Hidden' },
          {
            id: 'order-1',
            role: 'activity',
            activityType: 'intentflow.flow',
            content: { ...orderSnapshot() },
          },
          { id: 'm3', role: 'assistant', content: 'Here you go' },
        ],
      } as Event,
    ])
    await client.sync()
    expect(client.getState().messages).toEqual([
      { id: 'm1', role: 'user', text: 'A latte' },
      { id: 'order-1', role: 'flow', instanceId: 'order-1' },
      { id: 'm3', role: 'assistant', text: 'Here you go' },
    ])
  })
})

describe('a run that fails', () => {
  test('with RUN_ERROR shows the message of a known code', async () => {
    const { client } = connect(() => [runErrorEvent('Too many orders', 'RATE_LIMITED')])
    await client.prompt('A latte')
    expect(client.getState()).toMatchObject(failedState('RATE_LIMITED', 'Too many orders'))
  })

  test('with RUN_ERROR hides the message of another agent', async () => {
    const { client } = connect(() => [runErrorEvent('ECONNREFUSED 10.0.0.1', 'boom')])
    await client.prompt('A latte')
    expect(client.getState()).toMatchObject(
      failedState('INTERNAL_ERROR', 'Something went wrong. Please try again.'),
    )
  })

  const unreachable = failedState(
    'SERVICE_UNAVAILABLE',
    'The service cannot be reached. Please try again.',
  )

  test('because there is no connection keeps the instance and drops the event', async () => {
    const { client } = await connectWithOrder(() => {
      throw new Error('socket closed')
    })
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState()).toMatchObject({
      ...unreachable,
      pending: {},
      flows: [{ state: 'review' }],
    })
  })

  test('because the stream stops half way is not taken for a success', async () => {
    const { client } = connect(() => [flowEvent(orderSnapshot()), cutOff])
    await client.sync()
    expect(client.getState()).toMatchObject({ ...unreachable, flows: [{ instanceId: 'order-1' }] })
  })

  test('with an HTTP status shows the error in the body', async () => {
    const payload = new FlowError('AUTH_REQUIRED', 'Please sign in', {
      instanceId: 'x',
    }).toPayload()
    const client = createAgUiClient({
      url,
      fetch: async () => Response.json(payload, { status: 401 }),
    })
    await client.sync()
    expect(client.getState()).toMatchObject(failedState('AUTH_REQUIRED', 'Please sign in'))
    expect(client.getState().errors['']).not.toHaveProperty('instanceId')
  })

  test('with an HTTP status and a code only a newer server knows shows its message', async () => {
    const payload = {
      code: 'SHOP_CLOSED',
      category: 'external',
      message: 'We open at 7.',
      recoverable: false,
    }
    const client = createAgUiClient({
      url,
      fetch: async () => Response.json(payload, { status: 503 }),
    })
    await client.sync()
    expect(client.getState()).toMatchObject(failedState('INTERNAL_ERROR', 'We open at 7.'))
    expect(client.getState().errors['']).toMatchObject({
      recoverable: false,
      details: { code: 'SHOP_CLOSED' },
    })
  })

  test('with an HTTP status and no such body reports the status', async () => {
    const client = createAgUiClient({
      url,
      fetch: async () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
    })
    await client.sync()
    expect(client.getState()).toMatchObject(unreachable)
    expect(client.getState().errors['']?.details).toMatchObject({ status: 502 })
  })

  test('does not stop the next one', async () => {
    let isDown = true
    const { client } = connect(() => {
      if (isDown) throw new Error('down')
      return [flowEvent(orderSnapshot())]
    })
    await client.sync()
    isDown = false
    await client.sync()
    expect(client.getState()).toMatchObject({ errors: {}, flows: [{ instanceId: 'order-1' }] })
  })
})

describe('a run that is aborted', () => {
  /** What an agent says of a run that it aborted */
  const aborted = runErrorEvent('Request aborted', 'abort')

  test('is no proof that the Flows it did not send are gone', async () => {
    const { client, server } = connect(() =>
      server.inputs.length > 1 ? [aborted] : [flowEvent(orderSnapshot())],
    )
    await client.sync()
    await client.sync()
    expect(server.inputs).toHaveLength(2)
    expect(client.getState()).toMatchObject({ flows: [{ instanceId: 'order-1' }], errors: {} })
  })

  const rolledBack = { status: 'idle', errors: {}, pending: {}, flows: [{ state: 'review' }] }

  test('while the answer comes in is not an error', async () => {
    const { client } = await connectWithOrder(() => [...textEvents('m1', 'One moment'), aborted], {
      flows: [orderFlow],
    })
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState()).toMatchObject(rolledBack)
  })

  test('before the answer begins is not an error', async () => {
    const { client } = await connectWithOrder(
      () => {
        throw new DOMException('Aborted', 'AbortError')
      },
      { flows: [orderFlow] },
    )
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState()).toMatchObject(rolledBack)
  })
})

describe('with the definitions of the Flows', () => {
  const flows = [orderFlow]

  test('an event shows its result before the server answers', async () => {
    const { client } = await connectWithOrder(
      (message) => [
        flowEvent(
          orderSnapshot({ ...processingOrder, revision: 2, ackEventIds: [eventIdOf(message)] }),
        ),
        flowEvent(
          orderSnapshot({ ...confirmedOrder, revision: 3, ackEventIds: [eventIdOf(message)] }),
        ),
      ],
      { flows },
    )
    const sent = client.send('order-1', 'CONFIRM')
    expect(client.getState().flows[0]).toMatchObject({ ...processingOrder, revision: 1 })
    expect(await sent).toBe(true)
    expect(client.getState().flows[0]).toMatchObject(confirmedOrder)
  })

  test('an error undoes the result', async () => {
    const { client } = await connectWithOrder(
      (message) => [
        errorEvent('PERMISSION_DENIED', 'Not yours', {
          instanceId: 'order-1',
          eventId: eventIdOf(message),
        }),
      ],
      { flows },
    )
    const sent = client.send('order-1', 'CONFIRM')
    expect(client.getState().flows[0]).toMatchObject(processingOrder)
    expect(await sent).toBe(false)
    expect(client.getState()).toMatchObject({
      flows: [orderSnapshot()],
      errors: { 'order-1': { code: 'PERMISSION_DENIED' } },
    })
  })

  test('an event the current state refuses is not sent', async () => {
    const { client, server } = await connectWithOrder(() => [], { flows })
    const results = Promise.all([
      client.send('order-1', 'CONFIRM'),
      // The second tap
      client.send('order-1', 'CONFIRM'),
      client.send('order-1', { type: 'SUCCESS', orderId: 'forged' }),
    ])
    await results
    expect(server.messages().filter((message) => message?.type === 'event')).toHaveLength(1)
    expect((await results).slice(1)).toEqual([false, false])
  })

  test('an event whose guard refuses the payload is not sent', async () => {
    const { client, server } = await connectWithOrder(() => [], { flows })
    expect(await client.send('order-1', { type: 'SET_QUANTITY', quantity: 0 })).toBe(false)
    expect(server.inputs).toHaveLength(1)
  })

  test('a payload that is not valid is an error of the Flow', async () => {
    const { client, server } = await connectWithOrder(() => [], { flows })
    expect(await client.send('order-1', { type: 'SELECT_PAYMENT', id: 7 })).toBe(false)
    expect(server.inputs).toHaveLength(1)
    expect(client.getState().errors).toMatchObject({
      'order-1': { code: 'INVALID_PAYLOAD', details: { issues: [{ path: 'id' }] } },
    })
  })

  test('an event that built on a refused one is not sent', async () => {
    const { client, server } = await connectWithOrder(
      (message) => [
        errorEvent('SERVICE_UNAVAILABLE', 'Try later', {
          instanceId: 'order-1',
          eventId: eventIdOf(message),
        }),
      ],
      { flows },
    )
    const selected = client.send('order-1', { type: 'SELECT_PAYMENT', id: 'cash' })
    const confirmed = client.send('order-1', 'CONFIRM')
    expect(client.getState().flows[0]).toMatchObject({
      ...processingOrder,
      context: { paymentId: 'cash' },
    })
    expect(await Promise.all([selected, confirmed])).toEqual([false, false])
    expect(server.messages().filter((message) => message?.type === 'event')).toHaveLength(1)
    expect(client.getState()).toMatchObject({ flows: [orderSnapshot()], pending: {} })
  })

  test('fields the payload schema does not name are left out', async () => {
    const { client, server } = await connectWithOrder(() => [], { flows })
    await client.send('order-1', { type: 'SELECT_PAYMENT', id: 'cash', extra: true })
    expect(server.messages()[1]).toMatchObject({ event: { type: 'SELECT_PAYMENT', id: 'cash' } })
    expect(server.messages()[1]).not.toHaveProperty('event.extra')
  })

  test('a state this definition does not know is still sent to', async () => {
    const { client, server } = connect(
      (message) =>
        message?.type === 'sync'
          ? [flowEvent(orderSnapshot({ state: 'added_later', props: latte }))]
          : [
              flowEvent(
                orderSnapshot({
                  ...confirmedOrder,
                  revision: 2,
                  ackEventIds: [eventIdOf(message)],
                }),
              ),
            ],
      { flows },
    )
    await client.sync()
    expect(await client.send('order-1', 'CONFIRM')).toBe(true)
    expect(server.inputs).toHaveLength(2)
  })
})
