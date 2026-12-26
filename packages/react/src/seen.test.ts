// @vitest-environment node
import { shownRevisionsSchema, type FlowSnapshot } from '@intentflow/core'
import {
  createAgentHandler,
  createFlowServer,
  createLocalAgent,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type AgentTurn,
  type FlowServerOptions,
} from '@intentflow/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createAgUiClient } from './agui-client.ts'
import { createGate } from './gate.test.fixture.ts'
import { latte, menuFlow, openOrderFlow, orderFlow, trackFlow } from './order-flow.test.fixture.ts'

const url = 'https://agent.test/'
const threadId = 'thread-1'

type Turn = AgentTurn & { call: (name: string, input: unknown) => Promise<unknown> }
type Script = (turn: Turn) => Promise<void> | void

/** The order as an agent finds it, and what it does to it */
const orderIn = ({ flows }: AgentTurn) => flows.find(({ tool }) => tool === 'order_place')!
const act = (turn: Turn, event: string, payload?: object) =>
  turn.call('send_event', { instanceId: orderIn(turn).instanceId, event, payload })
const ninePlease = (turn: Turn) => act(turn, 'SET_QUANTITY', { quantity: 9 })

/** A café with one order open, on one or more pages of the same user, and an agent that follows a script */
async function openCafe({
  scripts = [],
  transport = 'http',
  ...options
}: {
  /** What the agent does in each turn */
  scripts?: Script[]
  transport?: 'http' | 'local'
} & Partial<FlowServerOptions> = {}) {
  const placed: number[] = []
  /** What holds a payment back, and a request on its way to the server */
  const cafe = { pay: async () => {}, arrive: async () => {} }
  const waiting = [...scripts]
  const server = createFlowServer({
    ...(scripts.length > 0 && {
      agent: {
        async run(turn) {
          const call: Turn['call'] = (name, input) =>
            turn.tools.find((tool) => tool.name === name)!.execute(input)
          await waiting.shift()!({ ...turn, call })
        },
      },
    }),
    onError: () => {},
    ...options,
    registry: createRegistry({
      name: 'cafe',
      version: '1.0.0',
      flows: [
        {
          flow: openOrderFlow,
          intent: defineIntent({ flow: openOrderFlow, examples: ['A latte'], keywords: ['latte'] }),
          handlers: defineEventHandlers({
            flow: openOrderFlow,
            handlers: {
              async CONFIRM({ context }) {
                await cafe.pay()
                placed.push(context.quantity)
                return { event: { type: 'SUCCESS', orderId: 'A7' } }
              },
            },
          }),
        },
        {
          flow: menuFlow,
          intent: defineIntent({ flow: menuFlow, examples: ['What is there?'] }),
          hydrator: defineHydrator({ flow: menuFlow, hydrate: () => ({ drinks: ['Mocha'] }) }),
        },
        {
          flow: trackFlow,
          intent: defineIntent({ flow: trackFlow, examples: ['Where is my order?'] }),
          hydrator: defineHydrator({
            flow: trackFlow,
            hydrate: ({ entities: { orderId } }) => ({ orderId, status: 'brewing' }),
          }),
        },
      ],
    }),
  })
  const answer = createAgentHandler(server)
  /** The `forwardedProps` of each request, as it was sent */
  const sent: Record<string, unknown>[] = []
  const session = async () => {
    await cafe.arrive()
    return {}
  }
  const visit = (flows?: [typeof orderFlow]) =>
    transport === 'http'
      ? createAgUiClient({
          url,
          threadId,
          flows,
          fetch: async (target, init) => {
            sent.push(JSON.parse(init.body as string).forwardedProps)
            await cafe.arrive()
            init.signal?.throwIfAborted()
            return answer(new Request(target, init))
          },
        })
      : createAgUiClient({ agent: createLocalAgent(server, { session }), threadId, flows })
  const client = visit()
  await client.invoke('order.place', latte)
  const { instanceId } = client.getState().flows[0]!
  const order = (page = client) => page.getState().flows[0] as FlowSnapshot
  const quantity = (page = client) => order(page).context.quantity
  return { client, server, instanceId, placed, cafe, sent, visit, order, quantity }
}

const conflict = (instanceId: string) => ({ [instanceId]: { code: 'STATE_CONFLICT' } })

beforeEach(() => {
  // The AG-UI client logs every run that fails or is aborted
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe.each(['http', 'local'] as const)(
  'a click while an agent answers, over %s',
  (transport) => {
    test('counts only for the Flow that was on the screen, and the next one for how it is now', async () => {
      const isAsked = createGate()
      const isClicked = createGate()
      const isChanged = createGate()
      const isRead = createGate()
      const { client, instanceId, placed, cafe, quantity } = await openCafe({
        transport,
        scripts: [
          async (turn) => {
            isAsked.open()
            await isClicked.opened
            await ninePlease(turn)
            isChanged.open()
            await isRead.opened
            turn.write('Nine it is.')
          },
        ],
      })
      const asked = client.prompt('hmm, maybe nine?')
      await isAsked.opened
      // The change is made while the click is on its way
      cafe.arrive = () => isChanged.opened
      const clicked = client.send(instanceId, 'CONFIRM')
      isClicked.open()
      expect(await clicked).toBe(false)
      expect(placed).toEqual([])
      expect(quantity()).toBe(9)
      expect(client.getState()).toMatchObject({ isAnswering: true, errors: conflict(instanceId) })

      expect(await client.send(instanceId, 'CONFIRM')).toBe(true)
      expect(placed).toEqual([9])
      expect(client.getState()).toMatchObject({ isAnswering: true, errors: {} })
      isRead.open()
      await asked
    })

    test('is applied before the answer ends, and the agent sees it', async () => {
      const isAsked = createGate()
      const isPlaced = createGate()
      let seen: unknown
      const { client, instanceId, placed, order } = await openCafe({
        transport,
        scripts: [
          async (turn) => {
            turn.write('Oat milk is ')
            isAsked.open()
            await isPlaced.opened
            seen = await turn.call('menu_browse', {})
            turn.write('made of oats.')
          },
        ],
      })
      const asked = client.prompt('what is oat milk?')
      await isAsked.opened
      expect(await client.send(instanceId, 'CONFIRM')).toBe(true)
      expect(placed).toEqual([1])
      expect(order().state).toBe('confirmed')
      expect(client.getState()).toMatchObject({ status: 'running', isAnswering: true })
      isPlaced.open()
      await asked
      expect(seen).toMatchObject({ otherFlows: [{ instanceId, status: 'finished' }] })
      expect(client.getState()).toMatchObject({ status: 'idle', isAnswering: false, errors: {} })
    })

    test('is not held back when it closes a Flow or opens one', async () => {
      const isOver = createGate()
      const { client, instanceId } = await openCafe({
        transport,
        scripts: [
          async (turn) => {
            await isOver.opened
            turn.write('Done')
          },
        ],
      })
      const asked = client.prompt('what is oat milk?')
      await client.dismiss(instanceId)
      await client.invoke('order.track', { orderId: 'A7' })
      expect(client.getState().flows).toMatchObject([{ intentId: 'order.track' }])
      expect(client.getState().isAnswering).toBe(true)
      isOver.open()
      await asked
    })
  },
)

test('a click that reaches the server after the agent has changed the Flow is refused', async () => {
  const isChanged = createGate()
  const { client, server, instanceId, placed, visit, quantity } = await openCafe({
    scripts: [
      async (turn) => {
        await ninePlease(turn)
        isChanged.open()
        turn.write('Nine it is.')
      },
    ],
  })
  // A page that did not ask, so nothing tells it of the change
  const other = visit()
  await other.sync()
  await client.prompt('nine')
  await isChanged.opened
  expect(quantity(other)).toBe(1)

  expect(await other.send(instanceId, 'CONFIRM')).toBe(false)
  expect(placed).toEqual([])
  expect(quantity(other)).toBe(9)
  expect(other.getState()).toMatchObject({ pending: {}, errors: conflict(instanceId) })
  expect(other.getState().errors[instanceId]!.message).toBe(
    'This changed in the meantime. Please check it and try again.',
  )
  expect(await other.send(instanceId, 'CONFIRM')).toBe(true)
  expect(placed).toEqual([9])
  expect(await server.get({ instanceId, session: {} })).toMatchObject({ state: 'confirmed' })
})

test('closing a Flow that something else has changed is refused once, too', async () => {
  const { client, instanceId, visit, quantity } = await openCafe()
  const other = visit()
  await other.sync()
  await client.send(instanceId, { type: 'SET_QUANTITY', quantity: 9 })
  await other.dismiss(instanceId)
  expect(quantity(other)).toBe(9)
  expect(other.getState().errors).toMatchObject(conflict(instanceId))
  await other.dismiss(instanceId)
  expect(other.getState().flows).toEqual([])
})

describe.each([
  ['without prediction', undefined],
  ['with prediction', [orderFlow] as [typeof orderFlow]],
])('what the user did just before, %s,', (_, flows) => {
  test('is no conflict for the next click', async () => {
    const { instanceId, placed, sent, visit } = await openCafe()
    const page = visit(flows)
    await page.sync()
    const results = await Promise.all([
      page.send(instanceId, { type: 'SET_QUANTITY', quantity: 2 }),
      page.send(instanceId, { type: 'SELECT_PAYMENT', id: 'cash' }),
      page.send(instanceId, 'CONFIRM'),
    ])
    expect(results).toEqual([true, true, true])
    expect(placed).toEqual([2])
    const messages = sent.slice(-3).map(({ intentflow }) => intentflow as Record<string, unknown>)
    expect(messages.map(({ expectedRevision }) => expectedRevision)).toEqual([1, 1, 1])
    expect(messages[2]!.pendingEventIds).toEqual([messages[0]!.eventId, messages[1]!.eventId])
  })

  test('is no conflict when its handler is still at work', async () => {
    const { instanceId, placed, cafe, visit, order } = await openCafe()
    const page = visit(flows)
    await page.sync()
    const payment = createGate()
    cafe.pay = () => payment.opened
    const confirmed = page.send(instanceId, 'CONFIRM')
    const closed = page.dismiss(instanceId)
    await vi.waitFor(() => expect(order(page).state).toBe('processing'))
    payment.open()
    expect(await confirmed).toBe(true)
    await closed
    expect(placed).toEqual([1])
    expect(page.getState()).toMatchObject({ flows: [], errors: {} })
  })

  test('does not hide what something else did in between', async () => {
    const { client, instanceId, placed, visit, quantity } = await openCafe()
    const page = visit(flows)
    await page.sync()
    await client.send(instanceId, { type: 'SELECT_PAYMENT', id: 'card' })
    const results = await Promise.all([
      page.send(instanceId, { type: 'SET_QUANTITY', quantity: 2 }),
      page.send(instanceId, 'CONFIRM'),
    ])
    expect(results).toEqual([false, false])
    expect(placed).toEqual([])
    expect(quantity(page)).toBe(1)
    expect(page.getState()).toMatchObject({ status: 'idle', errors: conflict(instanceId) })
  })
})

const confirm = async (turn: Turn) => {
  await act(turn, 'CONFIRM')
  turn.write('I tried.')
}

describe('"confirm", written to an agent,', () => {
  test('counts for the order that is on the screen', async () => {
    const { client, instanceId, placed, sent } = await openCafe({ scripts: [confirm] })
    await client.prompt('confirm')
    expect(placed).toEqual([1])
    expect(shownRevisionsSchema.parse(sent.at(-1)!.intentflowShownRevisions)).toEqual({
      [instanceId]: 1,
    })
  })

  test.each([undefined, [orderFlow]] as const)(
    'counts for the order as the user has just changed it, before that was answered (flows: %#)',
    async (known) => {
      const { visit, server, instanceId, placed, sent } = await openCafe({ scripts: [confirm] })
      const page = visit(known && [...known])
      await page.sync()
      const [changed] = await Promise.all([
        page.send(instanceId, { type: 'SET_QUANTITY', quantity: 2 }),
        page.prompt('confirm'),
      ])
      expect(changed).toBe(true)
      expect(placed).toEqual([2])
      expect(sent.at(-1)!.intentflowPendingEventIds).toHaveLength(1)
      const { state } = await server.get({ instanceId, session: {}, threadId })
      expect(state).toBe('confirmed')
    },
  )

  test('does not count when the agent changed the order while it was written, until it is written again', async () => {
    const isWritten = createGate()
    const { client, placed, quantity } = await openCafe({
      scripts: [
        async (turn) => {
          await isWritten.opened
          await ninePlease(turn)
          turn.write('Nine it is.')
        },
        confirm,
        confirm,
      ],
    })
    const first = client.prompt('change it')
    const second = client.prompt('confirm')
    isWritten.open()
    await Promise.all([first, second])
    expect(quantity()).toBe(9)
    expect(placed).toEqual([])
    expect(client.getState().toolCalls.at(-1)).toMatchObject({
      name: 'send_event',
      status: 'failed',
      result: { error: { code: 'PERMISSION_DENIED' } },
    })
    await client.prompt('confirm')
    expect(placed).toEqual([9])
  })

  test('does not count when another page changed the order before it arrived', async () => {
    const { client, instanceId, placed, visit } = await openCafe({ scripts: [confirm] })
    const other = visit()
    await other.sync()
    await client.send(instanceId, { type: 'SET_QUANTITY', quantity: 9 })
    await other.prompt('confirm')
    expect(placed).toEqual([])
  })
})

describe('stopping an answer', () => {
  test.each(['http', 'local'] as const)(
    'keeps what was said, shows what was done, and lets the conversation go on (%s)',
    async (transport) => {
      const isChanged = createGate()
      let isAborted = false
      const histories: AgentTurn['messages'][] = []
      const { client, quantity } = await openCafe({
        transport,
        scripts: [
          async (turn) => {
            turn.write('Let me see')
            await ninePlease(turn)
            isChanged.open()
            const search = turn.runTool('search', {}, () => new Promise<void>(() => {}))
            await new Promise<void>((resolve) => {
              turn.signal.addEventListener('abort', () => resolve())
            })
            isAborted = true
            await search
          },
          (turn) => {
            histories.push(turn.messages)
            turn.write('Here you go.')
          },
        ],
      })
      const asked = client.prompt('nine')
      await isChanged.opened
      await vi.waitFor(() => expect(client.getState().toolCalls).toHaveLength(2))
      expect(client.getState().isAnswering).toBe(true)
      await client.stop()
      await asked

      await vi.waitFor(() => expect(isAborted).toBe(true))
      expect(quantity()).toBe(9)
      const { messages, toolCalls, status, isAnswering, errors } = client.getState()
      expect({ status, isAnswering, errors }).toEqual({
        status: 'idle',
        isAnswering: false,
        errors: {},
      })
      expect(messages.filter(({ role }) => role !== 'flow')).toMatchObject([
        { role: 'user', text: 'nine' },
        { role: 'assistant', text: 'Let me see' },
      ])
      expect(toolCalls.map(({ name, status: outcome }) => [name, outcome])).toEqual([
        ['send_event', 'done'],
        ['search', 'failed'],
      ])

      await client.prompt('and now?')
      expect(histories).toEqual([
        [
          { role: 'user', content: 'nine' },
          { role: 'assistant', content: 'Let me see' },
        ],
      ])
      expect(client.getState().messages.at(-1)).toMatchObject({ text: 'Here you go.' })
    },
  )

  test('waits for an order that is being placed, and shows it', async () => {
    const isPaying = createGate()
    const payment = createGate()
    const { client, cafe, placed, order } = await openCafe({
      scripts: [
        async (turn) => {
          await act(turn, 'CONFIRM')
        },
      ],
    })
    cafe.pay = async () => {
      isPaying.open()
      await payment.opened
    }
    const asked = client.prompt('confirm')
    await isPaying.opened
    const stopped = client.stop()
    await asked
    expect(client.getState().isAnswering).toBe(false)
    payment.open()
    await stopped
    expect(placed).toEqual([1])
    expect(order().state).toBe('confirmed')
  })

  test('leaves what the user clicked beside it alone', async () => {
    const payment = createGate()
    const { client, instanceId, cafe, placed } = await openCafe({
      scripts: [() => new Promise<void>(() => {})],
    })
    cafe.pay = () => payment.opened
    const asked = client.prompt('hello')
    const confirmed = client.send(instanceId, 'CONFIRM')
    const stopped = client.stop()
    await asked
    payment.open()
    await stopped
    expect(await confirmed).toBe(true)
    expect(placed).toEqual([1])
  })

  test('gives the next prompt its turn', async () => {
    const texts: string[] = []
    const isAsked = createGate()
    const { client } = await openCafe({
      scripts: [
        () => {
          isAsked.open()
          return new Promise<void>(() => {})
        },
        (turn) => {
          texts.push(turn.text)
          turn.write('Sure.')
        },
      ],
    })
    const first = client.prompt('one')
    await isAsked.opened
    const second = client.prompt('two')
    await client.stop()
    await Promise.all([first, second])
    expect(texts).toEqual(['two'])
    expect(client.getState()).toMatchObject({ status: 'idle', isAnswering: false, errors: {} })
  })

  test('before the answer has begun cancels it', async () => {
    const script = vi.fn<Script>((turn) => turn.write('too late'))
    const { server } = await openCafe({ scripts: [script] })
    const agent = createLocalAgent(server, { session: {}, threadId })
    const client = createAgUiClient({ agent, threadId })
    // A subscriber of the application may take its time before the agent is asked
    let stopped: Promise<void> | undefined
    const { unsubscribe } = agent.subscribe({
      onRunInitialized: () => {
        stopped = client.stop()
      },
    })
    await client.prompt('hello')
    unsubscribe()
    await stopped
    const { messages, status, isAnswering, errors } = client.getState()
    expect({ status, isAnswering, errors }).toEqual({
      status: 'idle',
      isAnswering: false,
      errors: {},
    })
    expect(messages.filter(({ role }) => role !== 'flow')).toMatchObject([{ role: 'user' }])
  })

  test('does not send a prompt that still waits, and does nothing without one', async () => {
    const payment = createGate()
    const script = vi.fn<Script>()
    const { client, instanceId, cafe, placed, sent } = await openCafe({ scripts: [script] })
    await client.stop()
    cafe.pay = () => payment.opened
    const confirmed = client.send(instanceId, 'CONFIRM')
    const asked = client.prompt('hello')
    await client.stop()
    await asked
    expect(client.getState()).toMatchObject({ status: 'running', isAnswering: false })
    payment.open()
    expect(await confirmed).toBe(true)
    expect(placed).toEqual([1])
    expect(script).not.toHaveBeenCalled()
    expect(sent).toHaveLength(2)
  })
})

test('with keywords, messages that follow each other fast still build on each other', async () => {
  const { client, instanceId, placed } = await openCafe()
  await Promise.all([
    client.send(instanceId, { type: 'SET_QUANTITY', quantity: 2 }),
    client.prompt('confirm'),
  ])
  expect(client.getState().errors).toEqual({})
  expect(placed).toEqual([2])
})
