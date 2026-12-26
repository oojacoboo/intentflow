import { FlowError, type FlowErrorOptions, type FlowSnapshot } from '@intentflow/core'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { FlowTransport, TransportOutput, TransportRequest } from './client.ts'
import { createFlowClient } from './flow-client.ts'
import { createGate } from './gate.test.fixture.ts'
import {
  confirmedOrder,
  orderFlow,
  orderSnapshot,
  processingOrder,
} from './order-flow.test.fixture.ts'

const flow = (changes?: Partial<FlowSnapshot>): TransportOutput => ({
  type: 'flow',
  snapshot: orderSnapshot(changes),
})

const failure = (
  code: ConstructorParameters<typeof FlowError>[0],
  message: string,
  options?: FlowErrorOptions,
): TransportOutput => ({
  type: 'error',
  error: new FlowError(code, message, options).toPayload(),
})

const eventIdOf = (request: TransportRequest) => ('eventId' in request ? request.eventId : '')

const unreachable = () => new FlowError('SERVICE_UNAVAILABLE', 'No connection')

/** A client that holds one order; the transport answers what follows */
function connect(transport: FlowTransport, options: Parameters<typeof createFlowClient>[1] = {}) {
  const requests: TransportRequest[] = []
  const connected = createFlowClient(
    (request, receive) => {
      requests.push(request)
      return transport(request, receive)
    },
    { snapshots: [orderSnapshot()], ...options },
  )
  return { ...connected, requests, types: () => requests.map(({ type }) => type) }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

test('a subscriber that throws disturbs neither the client nor the other subscribers', async () => {
  const reported = vi.fn<(error: unknown) => void>()
  vi.stubGlobal('reportError', reported)
  const { client, types } = connect(async () => {})
  const quota = new Error('Quota exceeded')
  client.subscribe(() => {
    throw quota
  })
  const statuses: string[] = []
  client.subscribe(() => statuses.push(client.getState().status))

  await client.prompt('One')
  await client.prompt('Two')
  vi.unstubAllGlobals()

  expect(types()).toEqual(['prompt', 'prompt'])
  expect(client.getState().status).toBe('idle')
  expect(statuses.at(-1)).toBe('idle')
  expect(reported).toHaveBeenCalledWith(quota)
})

describe('after a run that broke off', () => {
  test('an event the server had taken is asked about until its handler has finished', async () => {
    const handled = createGate()
    let sent = 0
    const { client, types, requests } = connect(async (request, receive) => {
      const ackEventIds = [eventIdOf(request)]
      if (request.type === 'sync') {
        receive(flow({ ...confirmedOrder, revision: 3 }))
        return
      }
      sent += 1
      if (sent === 1) {
        receive(flow({ ...processingOrder, revision: 2, ackEventIds }))
        throw unreachable()
      }
      await handled.opened
      receive(flow({ ...confirmedOrder, revision: 3, ackEventIds }))
    })
    const confirmed = client.send('order-1', 'CONFIRM')
    await vi.waitFor(() => expect(types()).toEqual(['event', 'event']))
    expect(client.getState()).toMatchObject({ status: 'running', flows: [processingOrder] })
    handled.open()

    // Whether the handler succeeded is in the state, not in the answer
    expect(await confirmed).toBe(false)
    expect(types()).toEqual(['event', 'event', 'sync'])
    expect(requests[1]).toEqual(requests[0])
    expect(client.getState()).toMatchObject({
      status: 'idle',
      flows: [confirmedOrder],
      errors: { '': { code: 'SERVICE_UNAVAILABLE' } },
      pending: {},
    })
  })

  test('an event that was applied before the first answer is found by its eventId', async () => {
    const applied: string[] = []
    const { client } = connect(async (request, receive) => {
      if (request.type === 'event' && !applied.includes(request.eventId)) {
        applied.push(request.eventId)
        throw unreachable()
      }
      const context = { ...orderSnapshot().context, quantity: 1 + applied.length }
      receive(flow({ revision: 1 + applied.length, context, ackEventIds: [...applied] }))
    })
    expect(await client.send('order-1', { type: 'SET_QUANTITY', quantity: 2 })).toBe(false)
    expect(applied).toHaveLength(1)
    expect(client.getState().flows).toMatchObject([{ revision: 2, context: { quantity: 2 } }])
  })

  test('an event that never arrived is not sent again', async () => {
    const { client, types } = connect(
      async (request, receive) => {
        if (request.type === 'event') throw unreachable()
        receive(flow())
      },
      { flows: [orderFlow] },
    )
    const sent = client.send('order-1', 'CONFIRM')
    expect(client.getState().flows).toMatchObject([processingOrder])
    expect(await sent).toBe(false)
    expect(types()).toEqual(['event', 'sync'])
    expect(client.getState().flows).toEqual([orderSnapshot()])
  })

  test('a Flow that was started before the first answer appears', async () => {
    const { client } = connect(
      async (request, receive) => {
        if (request.type === 'invoke') throw unreachable()
        receive(flow())
      },
      { snapshots: [] },
    )
    await client.invoke('order.place')
    expect(client.getState().flows).toEqual([orderSnapshot()])
  })

  test('nothing is repeated when there is still no connection', async () => {
    const { client, types } = connect(async () => {
      throw unreachable()
    })
    await client.send('order-1', 'CONFIRM')
    expect(types()).toEqual(['event', 'sync'])
    await client.sync()
    expect(types()).toEqual(['event', 'sync', 'sync'])
    expect(client.getState()).toMatchObject({ status: 'idle', flows: [{ state: 'review' }] })
  })
})

describe('an instance the server no longer has', () => {
  test.each(['INSTANCE_NOT_FOUND', 'INSTANCE_EXPIRED'] as const)(
    'goes when an event is answered with %s, and the user learns why',
    async (code) => {
      const { client } = connect(
        async (request, receive) => {
          receive(
            failure(code, 'Please start again', {
              instanceId: 'order-1',
              eventId: eventIdOf(request),
            }),
          )
        },
        { snapshots: [orderSnapshot({ displayMode: 'modal', dismissable: false })] },
      )
      expect(await client.send('order-1', 'CONFIRM')).toBe(false)
      expect(client.getState()).toMatchObject({ flows: [], pending: {} })
      expect(client.getState().errors).toMatchObject({ '': { message: 'Please start again' } })
    },
  )

  test('is not concluded from a handler that could not find something', async () => {
    const { client } = connect(async (request, receive) => {
      const eventId = eventIdOf(request)
      receive(flow({ ...processingOrder, revision: 2, ackEventIds: [eventId] }))
      receive(flow({ revision: 3, ackEventIds: [eventId] }))
      receive(failure('INSTANCE_NOT_FOUND', 'No cart', { instanceId: 'order-1', eventId }))
    })
    expect(await client.send('order-1', 'CONFIRM')).toBe(false)
    expect(client.getState()).toMatchObject({
      flows: [{ revision: 3 }],
      errors: { 'order-1': { message: 'No cart' } },
    })
  })

  test('goes when a sync leaves it out, and returns when a later one has it again', async () => {
    let isSignedIn = false
    const { client } = connect(
      async (_, receive) => {
        receive(flow({ instanceId: 'public-1' }))
        if (isSignedIn) receive(flow())
      },
      { snapshots: [orderSnapshot(), orderSnapshot({ instanceId: 'public-1' })] },
    )
    const live = () => client.getState().flows.map(({ instanceId }) => instanceId)
    await client.sync()
    expect(live()).toEqual(['public-1'])
    isSignedIn = true
    await client.sync()
    expect(live()).toEqual(['public-1', 'order-1'])
  })

  test('is one that was there before the sync', async () => {
    const connected = connect(async () => {
      connected.receive(flow({ instanceId: 'pushed-1' }))
    })
    await connected.client.sync()
    expect(connected.client.getState().flows).toMatchObject([{ instanceId: 'pushed-1' }])
  })

  test.each<[string, FlowTransport]>([
    ['was cancelled', async () => ({ isCancelled: true })],
    [
      'broke off',
      async () => {
        throw unreachable()
      },
    ],
    [
      'reported an error',
      async (_, receive) => receive(failure('SERVICE_UNAVAILABLE', 'The store is down')),
    ],
    [
      'could not be read',
      async (_, receive) => receive({ type: 'flow', snapshot: { ...orderSnapshot(), v: 2 } }),
    ],
  ])('is not concluded from a sync that %s', async (_, transport) => {
    const { client } = connect(transport)
    await client.sync()
    expect(client.getState().flows).toEqual([orderSnapshot()])
  })
})

test.each([undefined, [orderFlow]])(
  'an event queued behind one that is refused is not sent, and the refusal stays (flows: %#)',
  async (flows) => {
    const { client, types } = connect(
      async (request, receive) => {
        const action = { instanceId: 'order-1', eventId: eventIdOf(request) }
        receive(failure('MUTATION_FAILED', 'Card refused', action))
      },
      { flows },
    )
    const sends = [
      client.send('order-1', { type: 'SELECT_PAYMENT', id: 'cash' }),
      client.send('order-1', 'CONFIRM'),
    ]
    expect(await Promise.all(sends)).toEqual([false, false])
    expect(types()).toEqual(['event'])
    expect(client.getState()).toMatchObject({
      status: 'idle',
      flows: [orderSnapshot()],
      errors: { 'order-1': { message: 'Card refused' } },
      pending: {},
    })
    await client.send('order-1', { type: 'SELECT_PAYMENT', id: 'cash' })
    expect(types()).toEqual(['event', 'event'])
  },
)

test('a dismissal queued behind an event that is refused is still sent', async () => {
  const { client, types } = connect(async (request, receive) => {
    const eventId = eventIdOf(request)
    if (request.type === 'event') {
      receive(failure('MUTATION_FAILED', 'Card refused', { instanceId: 'order-1', eventId }))
    } else receive(flow({ revision: 2, status: 'dismissed', ackEventIds: [eventId] }))
  })
  await Promise.all([client.send('order-1', 'CONFIRM'), client.dismiss('order-1')])
  expect(types()).toEqual(['event', 'dismiss'])
  expect(client.getState().flows).toEqual([])
})

test("an error stays when a run that was already queued brings the Flow's next state", async () => {
  const { client } = connect(async (request, receive) => {
    if (request.type === 'event') {
      const action = { instanceId: 'order-1', eventId: request.eventId }
      receive(failure('MUTATION_FAILED', 'Card refused', action))
    } else receive(flow({ revision: client.getState().flows[0]!.revision + 1 }))
  })
  await Promise.all([client.send('order-1', 'CONFIRM'), client.sync()])
  expect(client.getState()).toMatchObject({
    flows: [{ revision: 2 }],
    errors: { 'order-1': { message: 'Card refused' } },
  })
  await client.sync()
  expect(client.getState().errors).toEqual({})
})

test.each<[string, TransportOutput]>([
  ['snapshot', { type: 'flow', snapshot: { ...orderSnapshot({ revision: 2 }), v: 2 } }],
  ['error', { type: 'error', error: { code: 'NOPE' } }],
  ['clarification', { type: 'clarify', clarify: { question: 'Which?' } }],
])('an unreadable %s is an error in production too', async (_, output) => {
  vi.stubEnv('NODE_ENV', 'production')
  const { client } = connect(async (_request, receive) => receive(output))
  await client.invoke('order.place')
  vi.unstubAllEnvs()
  expect(console.warn).not.toHaveBeenCalled()
  expect(client.getState().errors).toMatchObject({
    '': {
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. Please try again.',
      details: {
        issues: expect.arrayContaining([expect.objectContaining({ path: expect.any(String) })]),
        cause: expect.stringContaining('that is not valid'),
      },
    },
  })
})

test('a question the user has already moved on from is not asked', async () => {
  const { client } = connect(async (request, receive) => {
    if (request.type !== 'prompt') return
    if (request.text === 'One') receive({ type: 'clarify', clarify: { message: 'Which drink?' } })
    else receive({ type: 'message', id: 'm1', role: 'assistant', text: 'Here you go' })
  })
  await Promise.all([client.prompt('One'), client.prompt('Two')])
  expect(client.getState().clarification).toBeUndefined()

  // A sync is not something the user did
  await Promise.all([client.prompt('One'), client.sync()])
  expect(client.getState().clarification).toEqual({ message: 'Which drink?' })
})

test('a question about what the user asked before is not shown over a Flow that they opened since', async () => {
  const asked = createGate()
  const { client } = connect(async (request, receive) => {
    if (request.type === 'prompt') {
      await asked.opened
      receive({ type: 'clarify', clarify: { message: 'Which drink?' } })
    } else receive(flow({ revision: 2 }))
  })
  const prompted = client.prompt('A drink')
  await client.invoke('order.place')
  asked.open()
  await prompted
  expect(client.getState().clarification).toBeUndefined()
})

describe('what the server has not answered yet', () => {
  const twoFlows = { snapshots: [orderSnapshot(), orderSnapshot({ instanceId: 'menu-1' })] }

  test('goes along with everything the user does next, in whichever Flow it is', async () => {
    const answered = createGate()
    const { client, requests } = connect(async (request, receive) => {
      await answered.opened
      receive(flow({ revision: 2, ackEventIds: [eventIdOf(request)] }))
    }, twoFlows)
    const all = [
      client.send('menu-1', { type: 'SET_QUANTITY', quantity: 2 }),
      client.invoke('order.place'),
      client.send('order-1', 'CONFIRM'),
      client.dismiss('menu-1'),
      client.prompt('and pay'),
    ]
    answered.open()
    await Promise.all(all)
    const byType = (type: string) => requests.find((request) => request.type === type)
    const ids = ['event', 'invoke'].map((type) => eventIdOf(byType(type)!))
    const confirm = requests.findLast(({ type }) => type === 'event')!
    expect(requests[0]).not.toHaveProperty('pendingEventIds')
    expect(confirm).toMatchObject({ instanceId: 'order-1', pendingEventIds: ids })
    expect(byType('dismiss')).toMatchObject({ pendingEventIds: [...ids, eventIdOf(confirm)] })
    expect(byType('prompt')).toMatchObject({
      pendingEventIds: [...ids, eventIdOf(confirm), eventIdOf(byType('dismiss')!)],
    })
  })

  test('is over once it was answered, refused or lost', async () => {
    const { client, requests } = connect(async (request, receive) => {
      if (request.type === 'invoke') throw unreachable()
      const eventId = eventIdOf(request)
      if (request.type === 'event') {
        receive(failure('MUTATION_FAILED', 'Card refused', { instanceId: 'order-1', eventId }))
      }
    }, twoFlows)
    await client.send('order-1', 'CONFIRM')
    await client.invoke('order.place')
    await client.dismiss('menu-1')
    await client.prompt('and now?')
    expect(requests.at(-1)).toMatchObject({ type: 'prompt' })
    for (const request of requests) expect(request).not.toHaveProperty('pendingEventIds')
  })
})

const transcriptOf = ({ getState }: Pick<ReturnType<typeof connect>['client'], 'getState'>) =>
  getState().messages.map((message) =>
    message.role === 'flow' ? message.instanceId : `${message.role}: ${message.text}`,
  )
const say = (id: string, text: string): TransportOutput => ({
  type: 'message',
  id,
  role: 'assistant',
  text,
})

describe('prompts that follow each other fast', () => {
  test('each have their answer below them', async () => {
    const first = createGate()
    const { client } = connect(
      async (request, receive) => {
        if (request.type !== 'prompt') return
        const { text } = request
        receive(say(`${text}-1`, `${text} one`))
        if (text === 'A') {
          await first.opened
          receive(flow())
        }
        receive(say(`${text}-2`, `${text} two`))
      },
      { snapshots: [] },
    )
    const asked = [client.prompt('A'), client.prompt('B'), client.prompt('C')]
    await vi.waitFor(() => expect(transcriptOf(client)).toContain('assistant: A one'))
    // Those that wait stay at the end, where they were written
    expect(transcriptOf(client)).toEqual(['user: A', 'assistant: A one', 'user: B', 'user: C'])
    first.open()
    await Promise.all(asked)
    expect(transcriptOf(client)).toEqual([
      'user: A',
      'assistant: A one',
      'order-1',
      'assistant: A two',
      'user: B',
      'assistant: B one',
      'assistant: B two',
      'user: C',
      'assistant: C one',
      'assistant: C two',
    ])
  })

  test('are answered one at a time, and the client answers until the last is over', async () => {
    const gates = { A: createGate(), B: createGate() }
    const { client } = connect(async (request) => {
      if (request.type === 'prompt') await gates[request.text as 'A' | 'B'].opened
    })
    const [first, second] = [client.prompt('A'), client.prompt('B')]
    gates.A.open()
    await first
    expect(client.getState()).toMatchObject({ status: 'running', isAnswering: true })
    gates.B.open()
    await second
    expect(client.getState()).toMatchObject({ status: 'idle', isAnswering: false })
  })

  test('keep their order when one that waits is stopped', async () => {
    const clicked = createGate()
    const { client, requests } = connect(async (request, receive) => {
      if (request.type === 'event') {
        await clicked.opened
        receive(flow({ revision: 2, ackEventIds: [request.eventId] }))
      }
    })
    const sent = client.send('order-1', 'CONFIRM')
    const asked = ['A', 'B', 'C'].map((text) => client.prompt(text))
    await client.stop()
    await client.stop()
    clicked.open()
    await Promise.all([sent, ...asked])
    expect(requests.map((request) => ('text' in request ? request.text : request.type))).toEqual([
      'event',
      'C',
    ])
    expect(client.getState()).toMatchObject({ status: 'idle', isAnswering: false })
  })
})
