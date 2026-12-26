/// <reference types="node" />
import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { HttpAgent, type AgentSubscriber } from '@ag-ui/client'
import type { ActivityMessage, Event, Message, RunAgentInput } from '@ag-ui/core'
import { EventSchemas } from '@ag-ui/core/schemas'
import type { ClientMessage, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  createAgentHandler,
  type AgentHandlerOptions,
  type FlowServer,
  type FlowServerOptions,
} from './index.ts'
import { createShopServer, customer, deferred, snapshotsIn, collect } from './testing/fixtures.ts'

type FetchHandler = (request: Request) => Promise<Response>

const running: Server[] = []

afterEach(async () => {
  for (const server of running.splice(0)) {
    server.closeAllConnections()
    // oxlint-disable-next-line no-await-in-loop
    await new Promise((resolve) => server.close(resolve))
  }
})

beforeEach(() => {
  // The AG-UI client logs every run that fails
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

/** Serves a fetch-style handler on a free port, as an application on Node would */
async function listen(handler: FetchHandler): Promise<string> {
  const server = createServer((incoming, outgoing) => {
    answer(handler, incoming, outgoing).catch((error: unknown) => outgoing.destroy(error as Error))
  })
  running.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/agent`
}

async function answer(handler: FetchHandler, incoming: IncomingMessage, outgoing: ServerResponse) {
  const connection = new AbortController()
  outgoing.on('close', () => connection.abort())
  const chunks: Uint8Array[] = []
  for await (const chunk of incoming) chunks.push(chunk as Uint8Array)
  const response = await handler(
    new Request(`http://${incoming.headers.host}${incoming.url}`, {
      method: incoming.method,
      headers: incoming.headers as Record<string, string>,
      body: incoming.method === 'POST' ? new Blob(chunks as BlobPart[]) : undefined,
      signal: connection.signal,
    }),
  )
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  const toConnection = new WritableStream<Uint8Array>({
    write: (chunk) => void outgoing.write(chunk),
  })
  await response.body?.pipeTo(toConnection, { signal: connection.signal })
  outgoing.end()
}

const threadId = 'thread-interop'
/** What the host application keeps in its agent, which is no business of IntentFlow */
const hostState = { theme: 'dark', intentflow: { note: 'belongs to the host' } }

async function serveShop({
  wrap = (flows) => flows,
  handler,
  ...options
}: Partial<FlowServerOptions> & {
  wrap?: (flows: FlowServer) => FlowServer
  handler?: AgentHandlerOptions
} = {}) {
  const shopServer = createShopServer(options)
  /** What broke a request or a run on the server */
  const faults: unknown[] = []
  const url = await listen(
    createAgentHandler(wrap(shopServer.flows), {
      resolveSession: (request) => {
        const userId = request.headers.get('x-user-id')
        return userId ? { ...customer, userId } : {}
      },
      onError: (error) => faults.push(error),
      ...handler,
    }),
  )
  const connect = (userId = customer.userId, thread = threadId) =>
    new HttpAgent({
      url,
      threadId: thread,
      headers: { 'x-user-id': userId },
      initialState: structuredClone(hostState),
    })
  /** The instances as the server holds them */
  const live = async () =>
    snapshotsIn(await collect(shopServer.flows.sync({ session: customer, threadId })))
  return { ...shopServer, faults, url, connect, live }
}

/** What a run told its subscribers; `end` is RUN_FINISHED or RUN_ERROR */
interface RunReport {
  errors: FlowErrorPayload[]
  snapshots: FlowSnapshot[]
  end: Event | undefined
  outcome: string | undefined
}

let eventCount = 0
const nextEventId = () => `event-${(eventCount += 1)}`

/** Runs the agent; fails the test when it rejects */
async function run(agent: HttpAgent, message?: ClientMessage): Promise<RunReport> {
  const report: RunReport = { errors: [], snapshots: [], end: undefined, outcome: undefined }
  const subscriber: AgentSubscriber = {
    onCustomEvent({ event }) {
      if (event.name === 'intentflow.error') report.errors.push(event.value as FlowErrorPayload)
    },
    onActivitySnapshotEvent({ event }) {
      report.snapshots.push(event.content as unknown as FlowSnapshot)
    },
    onRunFinishedEvent({ event, outcome }) {
      report.end = event
      report.outcome = outcome
    },
    onRunErrorEvent({ event }) {
      report.end = event
    },
  }
  await agent.runAgent(message && { forwardedProps: { intentflow: message } }, subscriber)
  return report
}

let messageCount = 0
function say(agent: HttpAgent, content: string): Promise<RunReport> {
  agent.addMessage({ id: `user-${(messageCount += 1)}`, role: 'user', content })
  return run(agent)
}

const act = (
  agent: HttpAgent,
  instanceId: string,
  event: { type: string } & Record<string, unknown>,
  eventId = nextEventId(),
) => run(agent, { type: 'event', eventId, instanceId, event })

const activitiesOf = ({ messages }: { messages: Message[] }) =>
  messages.filter((message): message is ActivityMessage => message.role === 'activity')

/** One activity for each live instance, with what the server holds; those that ended say so */
function checkActivities(agent: HttpAgent, live: FlowSnapshot[]): void {
  const activities = activitiesOf(agent)
  expect(activities.every(({ activityType }) => activityType === 'intentflow.flow')).toBe(true)
  expect(activities.every(({ id, content }) => id === content['instanceId'])).toBe(true)
  expect(new Set(activities.map(({ id }) => id)).size).toBe(activities.length)
  const shown = activities.filter(({ content }) => content['status'] !== 'dismissed')
  expect(shown).toEqual(
    live.map((snapshot) => ({
      id: snapshot.instanceId,
      role: 'activity',
      activityType: 'intentflow.flow',
      content: snapshot,
    })),
  )
  expect(agent.state).toEqual(hostState)
}

/** The code of a refusal that changes nothing and does not break the run */
async function refusalOf(attempt: Promise<RunReport>): Promise<string> {
  const { errors, outcome, snapshots } = await attempt
  expect(outcome).toBe('success')
  expect(snapshots).toEqual([])
  expect(errors).toHaveLength(1)
  return errors[0]!.code
}

describe('a stock HttpAgent', () => {
  test('orders by prompt, event and handler, and finds the Flows again after a reload', async () => {
    const { connect, live, shop } = await serveShop()
    const agent = connect()

    const opened = await say(agent, 'Order a large latte')
    expect(opened).toMatchObject({ errors: [], outcome: 'success' })
    expect(agent.messages.map(({ role }) => role)).toEqual([
      'user',
      'assistant',
      'activity',
      'tool',
    ])
    const [order] = await live()
    expect(order).toMatchObject({ intentId: 'order.place', state: 'review', revision: 1 })
    checkActivities(agent, [order!])
    const { instanceId } = order!

    const picked = await act(agent, instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })
    expect(picked.snapshots).toMatchObject([{ revision: 2, context: { paymentId: 'cash' } }])
    checkActivities(agent, await live())

    // The words of the user, with the whole history of the agent, reach the same instance
    const resized = await say(agent, 'make it small')
    expect(resized.snapshots).toMatchObject([{ instanceId, revision: 3 }])
    expect(await live()).toMatchObject([{ context: { size: 'small', paymentId: 'cash' } }])
    checkActivities(agent, await live())

    const confirmed = await act(agent, instanceId, { type: 'CONFIRM' })
    expect(confirmed.snapshots.map(({ state, revision }) => [state, revision])).toEqual([
      ['processing', 4],
      ['confirmed', 5],
    ])
    expect(shop.placed).toMatchObject([{ paymentId: 'cash' }])
    checkActivities(agent, await live())

    await run(agent, {
      type: 'invoke',
      eventId: nextEventId(),
      ...confirmed.snapshots[1]!.followUp!,
    })
    expect(await live()).toMatchObject([
      { intentId: 'order.place', status: 'done' },
      { intentId: 'order.track', props: { orderId: 'order-1' } },
    ])
    checkActivities(agent, await live())

    const reloaded = connect()
    expect(await run(reloaded, { type: 'sync' })).toMatchObject({ errors: [], outcome: 'success' })
    expect(reloaded.messages).toHaveLength(2)
    checkActivities(reloaded, await live())
  })

  test('sees a child Flow open and end, and its parent change', async () => {
    const { connect, live } = await serveShop()
    const agent = connect()
    await say(agent, 'Order a large latte')
    const [order] = await live()
    await act(agent, order!.instanceId, { type: 'ADD_ITEM' })
    const [, menu] = await live()
    expect(menu).toMatchObject({ intentId: 'menu.browse', parentInstanceId: order!.instanceId })
    checkActivities(agent, await live())

    const reloaded = connect()
    await run(reloaded, { type: 'sync' })
    checkActivities(reloaded, await live())

    const chosen = await act(reloaded, menu!.instanceId, { type: 'SELECT', drinkId: 'espresso' })
    expect(chosen.errors).toEqual([])
    expect(await live()).toMatchObject([
      { state: 'review', props: { drinks: [{ id: 'latte' }, { id: 'espresso' }] } },
    ])
    checkActivities(reloaded, await live())
    expect(activitiesOf(reloaded)).toHaveLength(2)
  })

  test('is told when a mutation fails, and has the Flow as it was', async () => {
    const { connect, live, shop } = await serveShop()
    const agent = connect()
    await say(agent, 'Order a large latte')
    const [order] = await live()
    shop.confirm = () => {
      throw new Error('card 4111 declined by gateway')
    }
    const eventId = nextEventId()
    const failed = await act(agent, order!.instanceId, { type: 'CONFIRM' }, eventId)
    expect(failed.outcome).toBe('success')
    expect(failed.errors).toEqual([
      expect.objectContaining({
        code: 'MUTATION_FAILED',
        instanceId: order!.instanceId,
        eventId,
        recoverable: true,
      }),
    ])
    expect(JSON.stringify(failed)).not.toContain('4111')
    expect(await live()).toMatchObject([{ state: 'review', context: order!.context }])
    checkActivities(agent, await live())
  })

  test('cannot forge an event, reach into another thread or act for somebody else', async () => {
    const { connect, live, shop } = await serveShop()
    const agent = connect()
    await say(agent, 'Order a large latte')
    const before = await live()
    const { instanceId } = before[0]!

    const success = { type: 'SUCCESS', orderId: 'free-coffee' }
    expect(await refusalOf(act(agent, instanceId, success))).toBe('INVALID_EVENT')
    expect(await refusalOf(act(agent, instanceId, { type: 'done.selected' }))).toBe('INVALID_EVENT')
    expect(await refusalOf(act(agent, instanceId, { type: 'xstate.init' }))).toBe('INVALID_EVENT')
    expect(await refusalOf(act(agent, instanceId, { type: 'SELECT_PAYMENT', id: 7 }))).toBe(
      'INVALID_PAYLOAD',
    )
    const confirm = { type: 'CONFIRM' }
    expect(await refusalOf(act(connect('mallory'), instanceId, confirm))).toBe('INSTANCE_NOT_FOUND')
    expect(await refusalOf(act(connect('ada', 'thread-other'), instanceId, confirm))).toBe(
      'INSTANCE_NOT_FOUND',
    )
    expect(shop.placed).toEqual([])
    expect(await live()).toEqual(before)
    checkActivities(agent, before)

    // An event that the state does not take answers with that state
    const early = await act(agent, instanceId, { type: 'RETRY' })
    expect(early.errors).toMatchObject([{ code: 'INVALID_TRANSITION' }])
    expect(early.snapshots).toEqual(before)

    const stranger = connect('mallory')
    await run(stranger, { type: 'sync' })
    expect(stranger.messages).toEqual([])
  })

  test('closes a Flow, which a reload does not bring back', async () => {
    const { connect, live } = await serveShop()
    const agent = connect()
    await say(agent, 'Order a large latte')
    const [order] = await live()
    const { instanceId } = order!
    const closed = await run(agent, { type: 'dismiss', eventId: nextEventId(), instanceId })
    expect(closed).toMatchObject({ errors: [], outcome: 'success' })
    expect(await live()).toEqual([])
    checkActivities(agent, [])
    expect(activitiesOf(agent)).toMatchObject([
      { id: instanceId, content: { status: 'dismissed', dismissReason: 'cancelled', events: [] } },
    ])

    const reloaded = connect()
    await run(reloaded, { type: 'sync' })
    expect(reloaded.messages).toEqual([])
  })

  test('gets each snapshot when it is made, over comments that keep the connection open', async () => {
    const { connect, live, shop } = await serveShop({ handler: { keepAliveMs: 5 } })
    const agent = connect()
    await say(agent, 'Order a large latte')
    const [order] = await live()
    const payment = deferred()
    shop.confirm = () => payment.promise
    const confirming = act(agent, order!.instanceId, { type: 'CONFIRM' })
    await vi.waitFor(() =>
      expect(activitiesOf(agent)).toMatchObject([{ content: { state: 'processing' } }]),
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    payment.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    expect(await confirming).toMatchObject({ errors: [], outcome: 'success' })
    checkActivities(agent, await live())
    expect(activitiesOf(agent)).toMatchObject([{ content: { state: 'confirmed' } }])
  })

  test('pays once when a payment is sent twice or the connection is lost', async () => {
    const { connect, live, shop, faults, errors } = await serveShop()
    const agent = connect()
    await say(agent, 'Order a large latte')
    const [order] = await live()
    const { instanceId } = order!
    const payment = deferred()
    shop.confirm = () => payment.promise

    const eventId = nextEventId()
    const lost = act(agent, instanceId, { type: 'CONFIRM' }, eventId)
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    agent.abortRun()
    expect((await lost).end).toMatchObject({ type: 'RUN_ERROR', code: 'abort' })

    const reloaded = connect()
    const otherTab = connect()
    const repeats = [
      act(reloaded, instanceId, { type: 'CONFIRM' }, eventId),
      act(otherTab, instanceId, { type: 'CONFIRM' }),
    ]
    payment.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    const [repeated, second] = await Promise.all(repeats)
    expect(repeated).toMatchObject({ errors: [], snapshots: [{ state: 'confirmed' }] })
    expect(second).toMatchObject({
      errors: [{ code: 'INVALID_TRANSITION' }],
      snapshots: [{ state: 'confirmed' }],
    })
    expect(shop.placed).toHaveLength(1)
    expect([...faults, ...errors]).toEqual([])
    checkActivities(reloaded, await live())
    checkActivities(otherTab, await live())
  })

  test('learns after a reload how a payment ended that was under way', async () => {
    const { connect, live, shop } = await serveShop()
    const agent = connect()
    await say(agent, 'Order a large latte')
    const [order] = await live()
    const payment = deferred()
    shop.confirm = () => payment.promise
    const left = act(agent, order!.instanceId, { type: 'CONFIRM' })
    await vi.waitFor(() => expect(shop.placed).toHaveLength(1))
    agent.abortRun()
    await left

    const reloaded = connect()
    const syncing = run(reloaded, { type: 'sync' })
    await vi.waitFor(() =>
      expect(activitiesOf(reloaded)).toMatchObject([{ content: { state: 'processing' } }]),
    )
    payment.resolve({ event: { type: 'SUCCESS', orderId: 'order-1' } })
    expect(await syncing).toMatchObject({ errors: [], outcome: 'success' })
    expect(activitiesOf(reloaded)).toMatchObject([{ content: { state: 'confirmed' } }])
    checkActivities(reloaded, await live())
  })

  test('rejects only what the endpoint refuses, and works on after it', async () => {
    const { connect, live } = await serveShop()
    const agent = connect()
    await expect(run(agent, { type: 'jump' } as never)).rejects.toMatchObject({
      status: 400,
      payload: { code: 'INVALID_MESSAGE', category: 'validation' },
    })
    expect(await live()).toEqual([])
    await say(agent, 'Order a large latte')
    expect(await live()).toHaveLength(1)
    checkActivities(agent, await live())
  })

  test('resolves when a run fails as a whole, and keeps what it had', async () => {
    let isBroken = false
    const { connect, live, faults } = await serveShop({
      wrap: (flows) => ({
        ...flows,
        async *sync(input) {
          if (isBroken) throw new Error('db at 10.0.0.1 is gone')
          yield* flows.sync(input)
        },
      }),
    })
    const agent = connect()
    await say(agent, 'Order a large latte')
    isBroken = true
    const { end } = await run(agent, { type: 'sync' })
    expect(end).toMatchObject({
      type: 'RUN_ERROR',
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. Please try again.',
    })
    expect(faults).toEqual([expect.objectContaining({ message: 'db at 10.0.0.1 is gone' })])
    checkActivities(agent, await live())

    isBroken = false
    expect(await run(agent, { type: 'sync' })).toMatchObject({ errors: [], outcome: 'success' })
    checkActivities(agent, await live())
  })
})

const post = (url: string, body: string, contentType = 'application/json') =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': contentType, 'x-user-id': customer.userId },
    body,
  })

const inputOf = (more: Partial<RunAgentInput>): RunAgentInput => ({
  threadId,
  runId: 'run-1',
  messages: [],
  tools: [],
  context: [],
  ...more,
})

/** Reads the stream by hand: one `data:` line of JSON and an empty line for each event */
async function read(response: Response): Promise<Event[]> {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/event-stream')
  const text = await response.text()
  expect(text.endsWith('\n\n')).toBe(true)
  return text
    .slice(0, -2)
    .split('\n\n')
    .map((frame) => {
      expect(frame).toMatch(/^data: \{[^\n]*\}$/)
      const event = JSON.parse(frame.slice('data: '.length)) as Event
      // The validators strip what the protocol does not know, so equality means nothing is extra
      expect(EventSchemas.parse(event)).toEqual(event)
      return event
    })
}

describe('the wire', () => {
  test('carries a prompt and an event as valid AG-UI events, in order', async () => {
    const { url, live } = await serveShop()
    const messages: Message[] = [{ id: 'user-1', role: 'user', content: 'Order a large latte' }]
    const opened = await read(await post(url, JSON.stringify(inputOf({ messages }))))
    expect(opened.map(({ type }) => type)).toEqual([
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
    expect(opened[0]).toEqual({
      type: 'RUN_STARTED',
      threadId,
      runId: 'run-1',
      protocolVersion: '1.0',
    })
    const [order] = await live()
    const { instanceId } = order!
    expect(opened[8]).toEqual({
      type: 'ACTIVITY_SNAPSHOT',
      messageId: instanceId,
      activityType: 'intentflow.flow',
      content: order,
      replace: true,
    })

    const send = async (runId: string, event: { type: string }) => {
      const intentflow = { type: 'event', eventId: runId, instanceId, event }
      const input = inputOf({ runId, forwardedProps: { intentflow } })
      return read(await post(url, JSON.stringify(input)))
    }
    const confirmed = await send('run-2', { type: 'CONFIRM' })
    expect(confirmed).toEqual([
      expect.objectContaining({ type: 'RUN_STARTED', runId: 'run-2' }),
      expect.objectContaining({ content: expect.objectContaining({ state: 'processing' }) }),
      { type: 'STEP_STARTED', stepName: 'handle' },
      { type: 'STEP_FINISHED', stepName: 'handle' },
      expect.objectContaining({ content: expect.objectContaining({ state: 'confirmed' }) }),
      { type: 'RUN_FINISHED', threadId, runId: 'run-2', outcome: { type: 'success' } },
    ])

    const refused = await send('run-3', { type: 'SUCCESS' })
    expect(refused).toEqual([
      expect.objectContaining({ type: 'RUN_STARTED' }),
      {
        type: 'CUSTOM',
        name: 'intentflow.error',
        value: expect.objectContaining({ code: 'INVALID_EVENT', eventId: 'run-3', instanceId }),
      },
      expect.objectContaining({ type: 'RUN_FINISHED' }),
    ])
  })

  test('refuses a bad body with a 4xx status and an error payload, not a stream', async () => {
    const { url } = await serveShop()
    const refusals = await Promise.all([
      post(url, '{"threadId":'),
      post(url, '{}'),
      post(url, JSON.stringify(inputOf({}))),
      post(url, JSON.stringify(inputOf({ forwardedProps: { intentflow: { type: 'event' } } }))),
      post(url, JSON.stringify(inputOf({})), 'text/plain'),
      fetch(url),
    ])
    expect(refusals.map(({ status }) => status)).toEqual([400, 400, 400, 400, 415, 405])
    const payloads = await Promise.all(refusals.map((response) => response.json()))
    for (const payload of payloads) expect(payload).toMatchObject({ code: 'INVALID_MESSAGE' })
  })
})
