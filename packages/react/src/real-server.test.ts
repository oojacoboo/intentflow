// @vitest-environment node
import {
  createAgentHandler,
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  createLocalAgent,
  defineHydrator,
  defineIntent,
  type AgentTurn,
  type FlowRegistration,
} from '@intentflow/server'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createAgUiClient, type AgUiClientOptions } from './agui-client.ts'
import { createGate } from './gate.test.fixture.ts'
import { latte, menuFlow, openOrderFlow, orderFlow, trackFlow } from './order-flow.test.fixture.ts'

const url = 'https://agent.test/'

/** The Flows that an order names, without which a registry refuses it */
const menuAndTracker: FlowRegistration[] = [
  {
    flow: menuFlow,
    intent: defineIntent({ flow: menuFlow, examples: ['Browse Menu'] }),
    hydrator: defineHydrator({ flow: menuFlow, hydrate: () => ({ drinks: ['Mocha'] }) }),
  },
  {
    flow: trackFlow,
    intent: defineIntent({ flow: trackFlow, examples: ['Track Order'] }),
    hydrator: defineHydrator({
      flow: trackFlow,
      hydrate: ({ entities: { orderId } }) => ({ orderId, status: 'brewing' }),
    }),
  },
]

/** The client and the real Flow server, over HTTP requests that never leave the process */
async function placeOrder({ flows }: Pick<AgUiClientOptions, 'flows'> = {}) {
  let now = Date.parse('2026-01-01T00:00:00Z')
  const payment = createGate()
  const placed = vi.fn<() => void>()
  const server = createFlowServer({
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
              async CONFIRM() {
                await payment.opened
                placed()
                return { event: { type: 'SUCCESS', orderId: 'A7' } }
              },
            },
          }),
        },
        ...menuAndTracker,
      ],
    }),
    now: () => now,
  })
  const answer = createAgentHandler(server)
  /** Cuts the answers of the next run off after so many events */
  let cutAfter: number | undefined
  const fetch = async (target: string, init: RequestInit) => {
    const response = await answer(new Request(target, init))
    if (cutAfter === undefined || !response.body) return response
    const limit = cutAfter
    cutAfter = undefined
    return new Response(response.body.pipeThrough(cutOff(limit)), response)
  }
  const client = createAgUiClient({ url, fetch, flows })
  await client.invoke('order.place', latte)
  const [order] = client.getState().flows
  return {
    client,
    instanceId: order?.instanceId ?? '',
    payment,
    placed,
    cutNextRun: (events: number) => (cutAfter = events),
    wait: (milliseconds: number) => (now += milliseconds),
  }
}

function cutOff(events: number) {
  let count = 0
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      count += 1
      if (count > events) controller.error(new TypeError('network error'))
      else controller.enqueue(chunk)
    },
  })
}

beforeEach(() => {
  // The AG-UI client logs every run that fails
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe.each([
  ['without prediction', undefined],
  ['with prediction', [orderFlow]],
])('%s', (_, flows) => {
  test('an order goes through', async () => {
    const { client, instanceId, payment } = await placeOrder({ flows })
    payment.open()
    expect(await client.send(instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })).toBe(true)
    expect(await client.send(instanceId, 'CONFIRM')).toBe(true)
    expect(client.getState()).toMatchObject({
      flows: [{ state: 'confirmed', context: { paymentId: 'cash', orderId: 'A7' } }],
      errors: {},
      pending: {},
      status: 'idle',
    })
  })

  // RUN_STARTED is the first event, the acknowledgement the second
  test.each([1, 2])(
    'a connection lost after %i events does not lose the result or repeat the order',
    async (events) => {
      const { client, instanceId, payment, placed, cutNextRun } = await placeOrder({ flows })
      cutNextRun(events)
      const sent = client.send(instanceId, 'CONFIRM')
      setTimeout(payment.open, 50)
      expect(await sent).toBe(false)
      expect(placed).toHaveBeenCalledOnce()
      expect(client.getState()).toMatchObject({
        flows: [{ state: 'confirmed', context: { orderId: 'A7' } }],
        pending: {},
        status: 'idle',
      })
    },
  )

  test('an order that has expired goes, with the reason', async () => {
    const { client, instanceId, wait } = await placeOrder({ flows })
    wait(31 * 60_000)
    expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
    expect(client.getState()).toMatchObject({
      flows: [],
      errors: { '': { code: expect.stringMatching(/^INSTANCE_/) } },
    })
  })

  test('a sync keeps finished orders and removes expired ones', async () => {
    const { client, instanceId, payment, wait } = await placeOrder({ flows })
    payment.open()
    await client.send(instanceId, 'CONFIRM')
    await client.sync()
    expect(client.getState().flows).toMatchObject([{ state: 'confirmed' }])
    wait(31 * 60_000)
    await client.sync()
    expect(client.getState()).toMatchObject({ flows: [], messages: [] })
  })
})

const takeOrder = async ({ tools, write, runTool }: AgentTurn) => {
  write('One ')
  write('moment.')
  await tools.find(({ name }) => name === 'order_place')!.execute(latte)
  await runTool('search', { query: 'milk' }, () => ['oat'])
  write('Anything else?')
}

describe.each(['over HTTP', 'in the same process'])('an agent %s', (transport) => {
  test('talks, opens a Flow and uses a tool of its own', async () => {
    const server = createFlowServer({
      agent: { run: takeOrder },
      registry: createRegistry({
        name: 'cafe',
        version: '1.0.0',
        flows: [
          {
            flow: openOrderFlow,
            intent: defineIntent({ flow: openOrderFlow, examples: ['A latte'] }),
          },
          ...menuAndTracker,
        ],
      }),
    })
    const answer = createAgentHandler(server)
    const client =
      transport === 'over HTTP'
        ? createAgUiClient({ url, fetch: (target, init) => answer(new Request(target, init)) })
        : createAgUiClient({ agent: createLocalAgent(server) })
    await client.prompt('A latte')
    const { messages, toolCalls, flows, status, errors } = client.getState()
    expect(messages).toMatchObject([
      { role: 'user', text: 'A latte' },
      { role: 'assistant', text: 'One moment.' },
      { role: 'flow' },
      { role: 'assistant', text: 'Anything else?' },
    ])
    expect(toolCalls).toMatchObject([
      { name: 'order_place', status: 'done', messageId: messages[0]!.id },
      { name: 'search', input: { query: 'milk' }, status: 'done', result: ['oat'] },
    ])
    expect(flows).toMatchObject([{ state: 'review' }])
    expect({ status, errors }).toEqual({ status: 'idle', errors: {} })
  })
})
