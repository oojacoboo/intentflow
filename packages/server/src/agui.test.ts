import { HttpAgent, type AbstractAgent, type AgentSubscriber } from '@ag-ui/client'
import { EventType, type Message, type RunAgentInput } from '@ag-ui/core'
import { EventSchemas } from '@ag-ui/core/schemas'
import {
  clarifyPayloadSchema,
  FlowError,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  type ClientMessage,
  type FlowSnapshot,
} from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import * as z from 'zod/mini'
import {
  createAgentHandler,
  createLocalAgent,
  runAgent,
  type AgentHandlerOptions,
  type AgentTurn,
  type AgUiEvent,
  type FlowServer,
  type MatchInput,
} from './index.ts'
import { collect, createShopServer, customer, deferred, thread } from './testing/fixtures.ts'

const session = customer

function runInput(ask: string | ClientMessage, more: Partial<RunAgentInput> = {}): RunAgentInput {
  return {
    threadId: thread,
    runId: 'run-1',
    tools: [],
    context: [],
    messages: typeof ask === 'string' ? [{ id: 'user-1', role: 'user', content: ask }] : [],
    ...(typeof ask === 'string' ? {} : { forwardedProps: { intentflow: ask } }),
    ...more,
  }
}

/** Fails when the events break the order that AG-UI asks for */
function checkLifecycle(events: AgUiEvent[]): void {
  for (const event of events) {
    const sent: unknown = JSON.parse(JSON.stringify(event))
    expect(EventSchemas.parse(sent)).toEqual(sent)
    expect(Object.values(event)).not.toContain(null)
  }
  expect(events[0]).toEqual({
    type: 'RUN_STARTED',
    threadId: thread,
    runId: 'run-1',
    protocolVersion: '1.0',
  })
  const types = events.map(({ type }) => type as string)
  expect(types.filter((type) => /^RUN_(FINISHED|ERROR)$/.test(type))).toEqual([types.at(-1)])

  const open: string[] = []
  const answered = new Set<string>()
  for (const event of events) {
    const { type, messageId, toolCallId, stepName } = event as unknown as Record<string, string>
    const id = `${/^(TEXT|TOOL|STEP)/.exec(type ?? '')?.[0]} ${toolCallId ?? messageId ?? stepName}`
    if (/_(START|STARTED)$/.test(type!) && type !== 'RUN_STARTED') open.push(id)
    if (type === 'TOOL_CALL_RESULT') answered.add(toolCallId!)
    if (/_(END|FINISHED)$/.test(type!) && type !== 'RUN_FINISHED') {
      if (!open.includes(id)) throw new Error(`${id} was closed before it was open`)
      open.splice(open.indexOf(id), 1)
    }
  }
  expect(open).toEqual([])
  const called = events.flatMap((event) =>
    event.type === EventType.TOOL_CALL_START ? [event.toolCallId] : [],
  )
  expect([...answered]).toEqual(called)
}

const activities = (events: AgUiEvent[]) =>
  events.flatMap((event) =>
    event.type === EventType.ACTIVITY_SNAPSHOT ? [event.content as FlowSnapshot] : [],
  )
const customs = (events: AgUiEvent[]) =>
  events.flatMap((event) => (event.type === EventType.CUSTOM ? [[event.name, event.value]] : []))

const agentShop = (run: (turn: AgentTurn) => Promise<void>) => createShopServer({ agent: { run } })
const openWith = ({ tools }: AgentTurn, name: string) =>
  tools.find((tool) => tool.name === name)!.execute({})

describe('an agent on the wire', () => {
  test('streams its text, and closes a message before a call', async () => {
    const { flows } = agentShop(async (turn) => {
      turn.write('One ')
      turn.write('moment.')
      await openWith(turn, 'menu_browse')
      turn.write('Choose ')
      turn.write('one.')
    })
    const events = await collect(runAgent(flows, runInput('The menu'), session))
    checkLifecycle(events)
    expect(events.map(({ type }) => type)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_CONTENT',
      'STEP_FINISHED',
      'TEXT_MESSAGE_END',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'STEP_STARTED',
      'STEP_FINISHED',
      'ACTIVITY_SNAPSHOT',
      'TOOL_CALL_RESULT',
      'STEP_STARTED',
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_CONTENT',
      'STEP_FINISHED',
      'TEXT_MESSAGE_END',
      'RUN_FINISHED',
    ])
    expect(events[1]).toMatchObject({ stepName: 'think' })
    expect(events[7]).toMatchObject({ toolCallName: 'menu_browse' })
    const { content } = events[13] as { content: string }
    expect(JSON.parse(content)).toMatchObject({ flow: { tool: 'menu_browse', status: 'open' } })
  })

  test('answers every call and closes every message, also when the agent breaks off', async () => {
    const { flows } = agentShop(async ({ runTool, write }) => {
      const never = new Promise(() => {})
      runTool('search', {}, () => never).catch(() => {})
      write('Let me look')
      throw new Error('gone')
    })
    const events = await collect(runAgent(flows, runInput('Search'), session))
    checkLifecycle(events)
    const texts = events.flatMap((event) =>
      event.type === EventType.TEXT_MESSAGE_CONTENT ? [event.delta] : [],
    )
    expect(texts).toEqual([
      'Let me look',
      'Sorry, I could not answer that just now. Please try again.',
    ])
    const result = events.find(({ type }) => type === EventType.TOOL_CALL_RESULT)
    expect(JSON.parse((result as { content: string }).content)).toHaveProperty('error.message')
  })

  test('sends a question as an event and as text', async () => {
    const { flows } = agentShop(async ({ tools, write }) => {
      write('Hm.')
      const ask = tools.find(({ name }) => name === 'ask_clarification')
      await ask!.execute({ message: 'Which one?' })
    })
    const events = await collect(runAgent(flows, runInput('That one'), session))
    checkLifecycle(events)
    expect(customs(events)).toEqual([['intentflow.clarify', { message: 'Which one?' }]])
    // Nobody works on an answer any more
    const types = events.map(({ type }) => type)
    expect(types.slice(types.indexOf(EventType.TOOL_CALL_RESULT) + 1)).toEqual(['RUN_FINISHED'])
  })

  test('gets what was said before, without its earlier calls', async () => {
    let turn: AgentTurn | undefined
    const { flows } = agentShop(async (given) => {
      turn = given
    })
    const toolCalls = [
      { id: 'c1', type: 'function', function: { name: 'menu_browse', arguments: '{}' } },
    ] as const
    const messages: Message[] = [
      { id: '1', role: 'user', content: 'The menu' },
      { id: '2', role: 'assistant', toolCalls: [...toolCalls] },
      { id: '3', role: 'tool', toolCallId: 'c1', content: '{}' },
      { id: '4', role: 'assistant', content: 'Here it is.' },
      { id: '5', role: 'user', content: 'Thanks' },
    ]
    await collect(runAgent(flows, runInput('', { messages }), session))
    expect(turn).toMatchObject({
      text: 'Thanks',
      messages: [
        { role: 'user', content: 'The menu' },
        { role: 'assistant', content: 'Here it is.' },
      ],
    })
  })
})

describe('runAgent', () => {
  test('a prompt that opens a Flow', async () => {
    const { flows } = createShopServer()
    const events = await collect(runAgent(flows, runInput('Order a large latte'), session))
    checkLifecycle(events)
    expect(events.map(({ type }) => type)).toEqual([
      'RUN_STARTED',
      'STEP_STARTED',
      'STEP_FINISHED',
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
      'STEP_STARTED',
      'STEP_FINISHED',
      'ACTIVITY_SNAPSHOT',
      'TOOL_CALL_RESULT',
      'RUN_FINISHED',
    ])
    const [snapshot] = activities(events)
    expect(z.parse(flowSnapshotSchema, snapshot)).toEqual(snapshot)
    const { instanceId } = snapshot!
    expect(events[8]).toMatchObject({
      messageId: instanceId,
      activityType: 'intentflow.flow',
      replace: true,
    })
    expect(events[3]).toMatchObject({ toolCallName: 'order_place' })
    const [args, result] = [events[4], events[9]] as unknown as { delta: string; content: string }[]
    expect(JSON.parse(args!.delta)).toEqual({ drink: 'latte', size: 'large' })
    expect(JSON.parse(result!.content)).toEqual({
      instanceId,
      state: 'review',
      confidence: expect.any(Number),
    })
    expect(events.at(-1)).toEqual({
      type: 'RUN_FINISHED',
      threadId: thread,
      runId: 'run-1',
      outcome: { type: 'success' },
    })
  })

  test('a Flow that cannot open still answers its tool call', async () => {
    const { flows, shop } = createShopServer()
    shop.readMenu = () => {
      throw new Error('no menu')
    }
    const events = await collect(runAgent(flows, runInput('show me the menu'), session))
    checkLifecycle(events)
    const [[name, value]] = customs(events) as [[string, unknown]]
    expect(name).toBe('intentflow.error')
    expect(z.parse(flowErrorPayloadSchema, value)).toEqual(value)
    expect(events.at(-2)).toMatchObject({
      type: 'TOOL_CALL_RESULT',
      content: expect.stringMatching(/^\{"error":"HYDRATION_FAILED","confidence":[\d.]+\}$/),
    })
    expect(events.at(-1)?.type).toBe('RUN_FINISHED')
  })

  test('a question is an event and a text message', async () => {
    const { flows } = createShopServer()
    const events = await collect(runAgent(flows, runInput('track the menu'), session))
    checkLifecycle(events)
    const [[name, value]] = customs(events) as [[string, unknown]]
    expect(name).toBe('intentflow.clarify')
    expect(z.parse(clarifyPayloadSchema, value)).toEqual(value)
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'TEXT_MESSAGE_CONTENT',
        delta: 'Which of these do you mean?',
      }),
    )
  })

  test('every client message', async () => {
    const { flows } = createShopServer()
    const run = async (message: ClientMessage) => {
      const events = await collect(runAgent(flows, runInput(message), session))
      checkLifecycle(events)
      return events
    }
    const invoke = {
      type: 'invoke',
      eventId: 'e1',
      intentId: 'menu.browse',
      displayMode: 'sheet',
    } as const
    const [opened] = activities(await run(invoke))
    expect(opened).toMatchObject({ displayMode: 'sheet', ackEventIds: ['e1'] })
    const { instanceId } = opened!
    const event = { type: 'SELECT', drinkId: 'latte' }
    const [selected] = activities(await run({ type: 'event', eventId: 'e2', instanceId, event }))
    expect(selected).toMatchObject({ status: 'done', output: { drinkId: 'latte' } })
    expect(activities(await run({ type: 'sync' }))).toEqual([selected])
    const [dismissed] = activities(await run({ type: 'dismiss', eventId: 'e3', instanceId }))
    expect(dismissed).toMatchObject({ status: 'dismissed' })
    expect((await run({ type: 'sync' })).map(({ type }) => type)).toEqual([
      'RUN_STARTED',
      'RUN_FINISHED',
    ])

    const refused = await run({ type: 'event', eventId: 'e4', instanceId: 'unknown', event })
    expect(customs(refused)).toEqual([
      ['intentflow.error', expect.objectContaining({ code: 'INSTANCE_NOT_FOUND', eventId: 'e4' })],
    ])
  })

  test('actions with handlers, failures and children keep the order', async () => {
    const { flows, open, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const send = async (eventId: string, type: string) => {
      const message = { type: 'event', eventId, instanceId, event: { type } } as const
      const events = await collect(runAgent(flows, runInput(message), session))
      checkLifecycle(events)
      return events
    }
    shop.confirm = () => {
      throw new Error('declined')
    }
    expect(activities(await send('e1', 'CONFIRM')).map(({ state }) => state)).toEqual([
      'processing',
      'review',
    ])
    expect(activities(await send('e2', 'ADD_ITEM')).map(({ intentId }) => intentId)).toEqual([
      'order.place',
      'menu.browse',
    ])
    await send('e3', 'CANCEL')
  })

  test('the matcher gets the text of all earlier turns, and nothing else of them', async () => {
    const inputs: MatchInput[] = []
    const { flows } = createShopServer({
      matcher: {
        async match(input) {
          inputs.push(input)
          return { type: 'reply', text: 'ok' }
        },
      },
    })
    const early: Message[] = Array.from({ length: 30 }, (_, count) => ({
      id: `early-${count}`,
      role: 'user',
      content: `turn ${count}`,
    }))
    const messages: Message[] = [
      ...early,
      { id: 'a', role: 'system', content: 'secret instructions' },
      {
        id: 'b',
        role: 'assistant',
        toolCalls: [
          { id: 'c', type: 'function', function: { name: 'order_place', arguments: '{}' } },
        ],
      },
      { id: 'd', role: 'tool', toolCallId: 'c', content: '{}' },
      { id: 'e', role: 'activity', activityType: 'intentflow.flow', content: {} },
      { id: 'f', role: 'assistant', content: 'Here you go' },
      {
        id: 'g',
        role: 'user',
        content: [
          { type: 'text', text: ' and' },
          { type: 'image', source: { type: 'url', value: 'x' } },
          { type: 'text', text: 'this ' },
        ],
      },
      { id: 'h', role: 'assistant', content: 'a later answer' },
    ]
    await collect(runAgent(flows, runInput('', { messages }), session))
    expect(inputs[0]?.text).toBe('and\nthis')
    expect(inputs[0]?.messages).toHaveLength(31)
    expect(inputs[0]?.messages[0]).toEqual({ role: 'user', content: 'turn 0' })
    expect(inputs[0]?.messages.at(-1)).toEqual({ role: 'assistant', content: 'Here you go' })
  })

  test('an exception in the middle becomes RUN_ERROR', async () => {
    const { flows, open } = createShopServer()
    const snapshot = await open('menu.browse')
    const onError = vi.fn<(error: unknown) => void>()
    const events = await collect(
      runAgent(breaking(flows, snapshot), runInput({ type: 'sync' }), session, { onError }),
    )
    checkLifecycle(events)
    expect(events.map(({ type }) => type)).toEqual([
      'RUN_STARTED',
      'ACTIVITY_SNAPSHOT',
      'RUN_ERROR',
    ])
    expect(events.at(-1)).toEqual({
      type: 'RUN_ERROR',
      message: 'Something went wrong. Please try again.',
      code: 'INTERNAL_ERROR',
    })
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'broken' }))
  })

  test('refuses a bad input before the first event', async () => {
    const { flows } = createShopServer()
    const events = runAgent(flows, runInput({ type: 'jump' } as never), session)
    await expect(events.next()).rejects.toMatchObject({ code: 'INVALID_MESSAGE' })
  })
})

/** A Flow server whose sync fails after its first output */
function breaking(flows: FlowServer, snapshot: FlowSnapshot): FlowServer {
  return {
    ...flows,
    async *sync() {
      yield { type: 'flow', snapshot }
      throw new Error('broken')
    },
  }
}

const url = 'https://shop.test/agent'

function post(body: unknown, more: RequestInit = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...more,
  })
}

const eventsIn = (text: string): AgUiEvent[] =>
  text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as AgUiEvent)

const refuse = (error: Error) => async () => {
  throw error
}

const serve = (options: AgentHandlerOptions = {}) => {
  const server = createShopServer()
  const handler = createAgentHandler(server.flows, { resolveSession: () => session, ...options })
  return { ...server, handler }
}

describe('createAgentHandler', () => {
  test('streams one JSON event a frame', async () => {
    const { handler } = serve()
    const response = await handler(post(runInput('show me the menu')))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const text = await response.text()
    expect(text).toMatch(/^(data: \{.*\}\n\n)+$/)
    checkLifecycle(eventsIn(text))
    expect(activities(eventsIn(text))).toMatchObject([{ intentId: 'menu.browse' }])
  })

  test.each<[string, unknown]>([
    ['no JSON', '{'],
    ['an empty object', {}],
    ['null', null],
    ['no messages', { threadId: 't', runId: 'r' }],
    ['an empty threadId', { ...runInput('hi'), threadId: '' }],
    ['no user message', runInput('', { messages: [] })],
    ['an empty user message', runInput('  ')],
    ['an unknown client message', runInput({ type: 'jump' } as never)],
    [
      'a client message without an eventId',
      runInput({ type: 'invoke', intentId: 'menu.browse' } as never),
    ],
    ['an empty client message', runInput('hi', { forwardedProps: { intentflow: null } })],
    [
      'an event without a type',
      runInput({ type: 'event', eventId: 'e', instanceId: 'i', event: {} } as never),
    ],
  ])('answers %s with 400 and an error payload', async (_, body) => {
    const { handler } = serve()
    const response = await handler(post(body))
    expect(response.status).toBe(400)
    expect(response.headers.get('content-type')).toContain('application/json')
    const payload: unknown = await response.json()
    expect(z.parse(flowErrorPayloadSchema, payload)).toMatchObject({ code: 'INVALID_MESSAGE' })
  })

  test('what the user clicks is their work, and no answer of an agent that is silent', async () => {
    const { promise: clicked, resolve } = deferred()
    const { flows, open } = agentShop(async () => {
      await clicked
    })
    const handler = createAgentHandler(flows, { resolveSession: () => session })
    const { instanceId } = await open('order.place')
    const asking = await handler(post(runInput('hello')))
    const reading = asking.text()
    await vi.waitFor(() => expect(asking.status).toBe(200))
    const clicks: ClientMessage[] = [
      { type: 'event', eventId: 'size', instanceId, event: { type: 'SET_SIZE', size: 'large' } },
      { type: 'invoke', eventId: 'menu', intentId: 'menu.browse' },
      { type: 'dismiss', eventId: 'close', instanceId },
      { type: 'sync' },
    ]
    for (const click of clicks) {
      // oxlint-disable-next-line no-await-in-loop
      const answer = eventsIn(await (await handler(post(runInput(click)))).text())
      expect(activities(answer).length).toBeGreaterThan(0)
    }
    resolve(undefined)
    const events = eventsIn(await reading)
    expect(activities(events).length).toBeGreaterThanOrEqual(clicks.length - 1)
    const texts = events.flatMap((event) =>
      event.type === EventType.TEXT_MESSAGE_CONTENT ? [event.delta] : [],
    )
    expect(texts).toEqual(['Sorry, I could not answer that just now. Please try again.'])
  })

  test('a prompt brings what the user had before them, and what they had not been answered yet', async () => {
    const { flows, open, send, shop } = agentShop(async (turn) => {
      const { instanceId } = turn.flows[0]!
      const tool = turn.tools.find(({ name }) => name === 'send_event')!
      await tool.execute({ instanceId, event: 'CONFIRM' })
    })
    const handler = createAgentHandler(flows, { resolveSession: () => session })
    const { instanceId, revision } = await open('order.place')
    await send(instanceId, { type: 'SET_SIZE', size: 'large' }, 'size')
    const ask = async (more: object) => {
      const forwardedProps = { intentflowShownRevisions: { [instanceId]: revision }, ...more }
      const response = await handler(post(runInput('confirm', { forwardedProps })))
      await response.text()
      return [response.status, shop.placed.length]
    }
    expect(await ask({})).toEqual([200, 0])
    expect(await ask({ intentflowPendingEventIds: 'size' })).toEqual([400, 0])
    expect(await ask({ intentflowPendingEventIds: ['size'] })).toEqual([200, 1])
  })

  test("another vendor's forwardedProps leave a prompt a prompt", async () => {
    const { handler } = serve()
    const input = runInput('show me the menu', { forwardedProps: { other: 1 } })
    expect((await handler(post(input))).status).toBe(200)
  })

  test('takes only POST and only JSON', async () => {
    const { handler } = serve()
    const get = await handler(new Request(url))
    expect([get.status, get.headers.get('allow')]).toEqual([405, 'POST'])
    // What a form on another site can send with the user's cookies
    const form = post(runInput('hi'), { headers: { 'content-type': 'text/plain' } })
    expect((await handler(form)).status).toBe(415)
  })

  test('is anonymous without resolveSession', async () => {
    const { flows } = createShopServer()
    const invoke = { type: 'invoke', eventId: 'e1', intentId: 'order.place' } as const
    const response = await createAgentHandler(flows)(post(runInput(invoke)))
    expect(customs(eventsIn(await response.text()))).toEqual([
      ['intentflow.error', expect.objectContaining({ code: 'AUTH_REQUIRED' })],
    ])
  })

  test('a session that cannot be resolved is refused before the stream', async () => {
    const onError = vi.fn<(error: unknown) => void>()
    const signedOut = serve({
      resolveSession: refuse(new FlowError('AUTH_REQUIRED', 'Please sign in')),
      onError,
    })
    const response = await signedOut.handler(post(runInput('hi')))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ message: 'Please sign in' })
    expect(onError).not.toHaveBeenCalled()

    const broken = serve({ resolveSession: refuse(new Error('ldap at 10.0.0.1')), onError })
    const failed = await broken.handler(post(runInput('hi')))
    expect(failed.status).toBe(500)
    expect(await failed.text()).not.toContain('10.0.0.1')
    expect(onError).toHaveBeenCalledOnce()
  })

  test('an exception in the stream ends it with RUN_ERROR', async () => {
    const { flows, open } = createShopServer()
    const snapshot = await open('menu.browse')
    const handler = createAgentHandler(breaking(flows, snapshot), { onError: () => {} })
    const events = eventsIn(await (await handler(post(runInput({ type: 'sync' })))).text())
    checkLifecycle(events)
    expect(events.at(-1)?.type).toBe('RUN_ERROR')
  })

  test('so does an event that JSON cannot hold', async () => {
    const { flows, open } = createShopServer()
    const snapshot = await open('menu.browse')
    const onError = vi.fn<(error: unknown) => void>()
    const unsafe = { ...snapshot, props: { count: 1n } }
    const handler = createAgentHandler(breaking(flows, unsafe), { onError })
    const events = eventsIn(await (await handler(post(runInput({ type: 'sync' })))).text())
    expect(events.map(({ type }) => type)).toEqual(['RUN_STARTED', 'RUN_ERROR'])
    expect(onError).toHaveBeenCalledOnce()
  })

  test('comments keep a silent connection open', async () => {
    const { handler, shop, open } = serve({ keepAliveMs: 5 })
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise
    const message = {
      type: 'event',
      eventId: 'e1',
      instanceId,
      event: { type: 'CONFIRM' },
    } as const
    const reading = handler(post(runInput(message))).then((response) => response.text())
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 30))
    answer.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    const text = await reading
    expect(text).toContain('\n\n: keep-alive\n\n')
    checkLifecycle(eventsIn(text))
    expect(activities(eventsIn(text)).at(-1)).toMatchObject({ state: 'confirmed' })
  })

  test('without a limit no comment is sent, and other limits must make sense', async () => {
    const { handler, shop, open, flows } = serve({ keepAliveMs: Infinity })
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise
    const message = {
      type: 'event',
      eventId: 'e1',
      instanceId,
      event: { type: 'CONFIRM' },
    } as const
    const reading = handler(post(runInput(message))).then((response) => response.text())
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    answer.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    expect(await reading).not.toContain('keep-alive')

    for (const keepAliveMs of [0, -1, Number.NaN, 2 ** 31]) {
      expect(() => createAgentHandler(flows, { keepAliveMs })).toThrow(RangeError)
    }
  })

  test('a client that disconnects does not stop a mutation, but stops what comes after it', async () => {
    const { handler, shop, open, flows } = serve()
    const { instanceId } = await open('order.place')
    const answer = deferred()
    shop.confirm = () => answer.promise
    const message = {
      type: 'event',
      eventId: 'e1',
      instanceId,
      event: { type: 'CONFIRM' },
    } as const
    const reader = (await handler(post(runInput(message)))).body!.getReader()
    const reading = (async () => {
      while (!(await reader.read()).done);
    })()
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    await reader.cancel()
    await reading
    answer.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    await vi.waitFor(async () =>
      expect(await flows.get({ instanceId, session })).toMatchObject({ state: 'confirmed' }),
    )

    const controller = new AbortController()
    const waiting = await handler(post(runInput('show me the menu'), { signal: controller.signal }))
    controller.abort()
    const events = eventsIn(await waiting.text())
    expect(events.at(-1)).toMatchObject({ type: 'RUN_FINISHED', outcome: { type: 'cancelled' } })
    expect(activities(events)).toEqual([])
  })

  test('sends no CORS headers unless asked', async () => {
    const { handler } = serve()
    const response = await handler(
      post(runInput({ type: 'sync' }), {
        headers: { 'content-type': 'application/json', origin: 'https://a.test' },
      }),
    )
    expect(response.headers.has('access-control-allow-origin')).toBe(false)
    expect((await handler(new Request(url, { method: 'OPTIONS' }))).status).toBe(405)
  })

  test.each<[AgentHandlerOptions['cors'], string | null]>([
    [{ origin: 'https://a.test' }, 'https://a.test'],
    [{ origin: ['https://b.test', 'https://a.test'] }, 'https://a.test'],
    [{ origin: '*' }, 'https://a.test'],
    [{ origin: (origin) => origin.endsWith('a.test') }, 'https://a.test'],
    [{ origin: 'https://b.test' }, null],
  ])('CORS with %j', async (cors, allowed) => {
    const { handler } = serve({ cors: { ...cors!, headers: ['authorization'] } })
    const headers = { origin: 'https://a.test' }
    const preflight = await handler(new Request(url, { method: 'OPTIONS', headers }))
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe(allowed)
    expect(preflight.headers.get('access-control-allow-headers')).toBe(
      allowed && 'content-type, authorization',
    )
    const refused = await handler(
      post('{', { headers: { ...headers, 'content-type': 'application/json' } }),
    )
    expect(refused.headers.get('access-control-allow-origin')).toBe(allowed)
  })

  test('an origin check that throws refuses the origin and is reported', async () => {
    const onError = vi.fn<(error: unknown) => void>()
    const { handler } = serve({
      cors: { origin: (origin) => new URL(origin).hostname.endsWith('.example.com') },
      onError,
    })
    const headers = { 'content-type': 'application/json', origin: 'null' }
    const response = await handler(post(runInput({ type: 'sync' }), { headers }))
    expect(response.status).toBe(200)
    expect(response.headers.has('access-control-allow-origin')).toBe(false)
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(TypeError))
    const preflight = await handler(new Request(url, { method: 'OPTIONS', headers }))
    expect(preflight.status).toBe(204)
    expect(preflight.headers.has('access-control-allow-origin')).toBe(false)
  })

  test('credentials need named origins', () => {
    expect(() => serve({ cors: { origin: '*', credentials: true } })).toThrow('named origins')
  })
})

/** As over a network: reading the response fails once the request is aborted */
function fetchFrom(handler: (request: Request) => Promise<Response>): typeof fetch {
  return async (target, init) => {
    const response = await handler(new Request(target, init))
    const { signal } = init ?? {}
    const body = response.body?.pipeThrough(new TransformStream(), signal ? { signal } : {})
    return new Response(body, response)
  }
}

/** The same run through HttpAgent and through the local agent, each with its own shop */
const agents = (): [
  string,
  () => { agent: AbstractAgent; shop: ReturnType<typeof createShopServer> },
][] => [
  [
    'HttpAgent',
    () => {
      const shop = createShopServer()
      const handler = createAgentHandler(shop.flows, { resolveSession: () => session })
      const agent = new HttpAgent({
        url,
        threadId: thread,
        fetch: fetchFrom(handler),
      })
      return { agent, shop }
    },
  ],
  [
    'LocalAgent',
    () => {
      const shop = createShopServer()
      return { agent: createLocalAgent(shop.flows, { session, threadId: thread }), shop }
    },
  ],
]

async function converse(agent: AbstractAgent) {
  const customEvents: string[] = []
  const subscriber: AgentSubscriber = {
    onCustomEvent: ({ event }) => void customEvents.push(event.name),
  }
  agent.addMessage({ id: 'user-1', role: 'user', content: 'Order a large latte' })
  await agent.runAgent({ runId: 'run-1' }, subscriber)
  const instanceId = agent.messages.find(({ role }) => role === 'activity')!.id
  const event = (eventId: string, type: string) =>
    agent.runAgent(
      {
        runId: `run-${eventId}`,
        forwardedProps: { intentflow: { type: 'event', eventId, instanceId, event: { type } } },
      },
      subscriber,
    )
  await event('e1', 'RETRY')
  await event('e2', 'CONFIRM')
  agent.addMessage({ id: 'user-2', role: 'user', content: 'sing a song' })
  await agent.runAgent({ runId: 'run-3' }, subscriber)
  return { messages: agent.messages, customEvents }
}

describe('createLocalAgent', () => {
  test('leaves the same messages as HttpAgent, with one activity for the instance', async () => {
    const [http, local] = await Promise.all(agents().map(([, create]) => converse(create().agent)))
    expect(local).toEqual(http)
    expect(local?.customEvents).toEqual(['intentflow.error'])
    expect(local?.messages.map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'activity',
      'tool',
      'user',
      'assistant',
    ])
    expect(local?.messages[2]).toMatchObject({
      activityType: 'intentflow.flow',
      content: { state: 'confirmed', status: 'done', revision: 3 },
    })
    expect(local?.messages.at(-1)).toMatchObject({
      content: expect.stringContaining('I can help with'),
    })
  })

  test.each(agents())('%s rejects a bad message with its status and payload', async (_, create) => {
    const running = create().agent.runAgent({ forwardedProps: { intentflow: { type: 'jump' } } })
    await expect(running).rejects.toMatchObject({
      message: expect.stringMatching(/^HTTP 400: /),
      status: 400,
      payload: { code: 'INVALID_MESSAGE' },
    })
  })

  test.each(agents())(
    '%s ends an aborted run with RUN_ERROR, and the mutation is saved',
    async (_, create) => {
      const { agent, shop } = create()
      const { instanceId } = await shop.open('order.place')
      const answer = deferred()
      shop.shop.confirm = () => answer.promise
      const onRunErrorEvent = vi.fn<NonNullable<AgentSubscriber['onRunErrorEvent']>>()
      const message = { type: 'event', eventId: 'e1', instanceId, event: { type: 'CONFIRM' } }
      const running = agent.runAgent(
        { forwardedProps: { intentflow: message } },
        { onRunErrorEvent },
      )
      await vi.waitFor(() => expect(shop.shop.placed).toHaveLength(1))
      agent.abortRun()
      await running
      expect(onRunErrorEvent).toHaveBeenCalledOnce()
      expect(onRunErrorEvent.mock.calls[0]?.[0]).toMatchObject({ event: { code: 'abort' } })
      answer.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
      await vi.waitFor(async () =>
        expect(await shop.flows.get({ instanceId, session })).toMatchObject({ state: 'confirmed' }),
      )
      // The agent can be used again
      await agent.runAgent({ forwardedProps: { intentflow: { type: 'sync' } } })
      expect(agent.messages).toMatchObject([{ id: instanceId, content: { state: 'confirmed' } }])
    },
  )

  test('takes the session from a function, for each run', async () => {
    const { flows } = createShopServer()
    let current: typeof customer | {} = {}
    const agent = createLocalAgent(flows, { session: async () => current, threadId: thread })
    const invoke = (eventId: string) =>
      agent.runAgent({
        forwardedProps: { intentflow: { type: 'invoke', eventId, intentId: 'order.place' } },
      })
    await invoke('e1')
    expect(agent.messages).toEqual([])
    current = customer
    await invoke('e2')
    expect(agent.messages).toHaveLength(1)
  })

  test('a clone works on its own', async () => {
    const { flows } = createShopServer()
    const agent = createLocalAgent(flows, { threadId: thread })
    const copy = agent.clone() as AbstractAgent
    copy.addMessage({ id: 'user-1', role: 'user', content: 'show me the menu' })
    await copy.runAgent()
    expect(copy.messages.some(({ role }) => role === 'activity')).toBe(true)
    expect(agent.messages).toEqual([])
  })
})
