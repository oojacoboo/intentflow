import { defineFlow, type FlowError, type Session } from '@intentflow/core'
import { createRegistry, defineIntent } from '@intentflow/core/runtime'
import type { CallToolResult } from '@modelcontextprotocol/client'
import { describe, expect, test, vi } from 'vitest'
import { createMachine } from 'xstate'
import * as z from 'zod'
import { ada, createGate, grace, manager, viewHtml } from './coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  connectInMemory,
  runAnswerOf,
  snapshotOf,
  viewOf,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import { createStatus, serveFlows } from './flows.test.fixture.ts'
import type { McpServerOptions } from './index.ts'
import { createOrders } from './orders.test.fixture.ts'
import { runForView } from './run-for-view.ts'
import { createShop } from './shop.test.fixture.ts'
import { runRequestSchema } from './ui-protocol.ts'

const onlyFromCard = 'This can no longer be used. Ask for it again in the chat.'

/** What a view sends for a press on the button of an order that it holds */
const press = (rest: object = {}) => ({
  type: 'handle',
  intentId: 'order.place',
  instanceId: 'order-1',
  event: { type: 'CONFIRM' },
  props: { drinks: ['latte'], quantity: 1, price: 4.5 },
  context: { orderId: null, note: null },
  state: 'paying',
  idempotencyKey: 'order-1:CONFIRM:0',
  ...rest,
})

async function openCard(connection: ConnectOptions = {}, options?: Partial<McpServerOptions>) {
  const shop = createShop(options)
  const client = await shop.connect({ session: ada, ...connection })
  const opened = await call(client, 'order_place', { drink: 'latte' })
  const token = viewOf(opened)?.token
  const run = (request: Record<string, unknown>) =>
    call(client, 'flow_ui_run', { viewToken: token, ...request })
  return { ...shop, client, token, run }
}

const expectRefused = (result: CallToolResult) => {
  expect(result.isError).toBeUndefined()
  expect(runAnswerOf(result).error).toMatchObject({
    code: 'PERMISSION_DENIED',
    message: onlyFromCard,
  })
}

describe('flow_ui_run', () => {
  test('runs a handler with what the view holds', async () => {
    const { run, charges } = await openCard()
    const result = await run(press())
    expect(result.structuredContent).toEqual({
      result: { event: { type: 'SUCCESS', orderId: 'A1' } },
    })
    expect(charges).toEqual(['order-1:CONFIRM:0'])
  })

  test('answers null for a handler that says nothing', async () => {
    const reading = createStatus('status.read', true)
    const client = await connectHttp(serveFlows([reading], { view: { html: viewHtml } }))
    const { token } = viewOf(await call(client, 'status_read')) ?? {}
    const refresh = { intentId: 'status.read', event: { type: 'REFRESH' }, state: 'open' }
    const request = press({ viewToken: token, ...refresh, props: {}, context: {} })
    const result = await call(client, 'flow_ui_run', request)
    expect(result.structuredContent).toEqual({ result: null })
    expect(reading.refresh).toHaveBeenCalledTimes(1)
  })

  test('runs a hydrator, and says when by its own clock', async () => {
    const { run } = await openCard()
    const before = Date.now()
    const input = { type: 'hydrate', intentId: 'order.place', entities: { drink: 'mocha' } }
    const { result } = runAnswerOf(await run(input)) as { result: { openedAt: string } }
    expect(result).toMatchObject({ props: { drinks: ['<b>mocha</b>'], quantity: 1 } })
    expect(Date.parse(result.openedAt)).toBeGreaterThanOrEqual(before)
    expect(Date.parse(result.openedAt)).toBeLessThanOrEqual(Date.now())
  })

  test('passes on why a Flow cannot open, and what to open instead', async () => {
    const { run } = await openCard()
    const input = { type: 'hydrate', intentId: 'order.place', entities: { drink: 'decaf' } }
    expect(runAnswerOf(await run(input)).error).toMatchObject({
      code: 'HYDRATION_FAILED',
      message: 'Decaf is sold out',
      recovery: [{ type: 'invoke', label: 'Menu', intentId: 'menu.browse' }],
    })
  })

  test('checks the permissions and parses what the view sends', async () => {
    const { run, charges } = await openCard({}, { onError: () => {} })
    const errorOf = async (request: Record<string, unknown>) =>
      runAnswerOf(await run(request)).error.code
    const hydrate = { type: 'hydrate', entities: {} }
    expect(await errorOf({ ...hydrate, intentId: 'order.refund' })).toBe('PERMISSION_DENIED')
    expect(await errorOf({ ...hydrate, intentId: 'order.steal' })).toBe('FLOW_NOT_FOUND')
    expect(await errorOf({ ...hydrate, intentId: 'order.place', entities: { drink: 'tea' } })).toBe(
      'INVALID_ENTITIES',
    )
    const errorOfPress = (rest: object) => errorOf(press(rest))
    expect(await errorOfPress({ intentId: 'order.refund' })).toBe('PERMISSION_DENIED')
    expect(await errorOfPress({ event: { type: 'SET_QUANTITY', quantity: 'all' } })).toBe(
      'INVALID_PAYLOAD',
    )
    expect(await errorOfPress({ props: { price: 0 } })).toBe('INVALID_PROPS')
    expect(await errorOfPress({ idempotencyKey: undefined })).toBe('INVALID_MESSAGE')
    expect(await errorOf({ type: 'steal', intentId: 'order.place' })).toBe('INVALID_MESSAGE')
    // A forged request can name what no component sends, and give the end of a child any output
    expect(await errorOfPress({ event: { type: 'STEAL' } })).toBe('INVALID_EVENT')
    expect(await errorOfPress({ event: { type: 'SUCCESS', orderId: 'free' } })).toBe(
      'INVALID_EVENT',
    )
    expect(await errorOfPress({ event: { type: 'done.paid', output: {} } })).toBe('INVALID_EVENT')
    expect(await errorOfPress({ event: { type: 'done.selected', output: { drink: 7 } } })).toBe(
      'INVALID_PAYLOAD',
    )
    expect(charges).toEqual([])

    const { run: asManager } = await openCard({ session: manager })
    const refund = await asManager({ ...hydrate, intentId: 'order.refund' })
    expect(runAnswerOf(refund).result).toMatchObject({ props: {} })
  })

  test('is refused without the token of the view, and with the one of another user', async () => {
    const { client, connect, token, charges } = await openCard()
    for (const viewToken of [undefined, null, 7, '', 'made up', `${token}x`]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      expectRefused(await call(client, 'flow_ui_run', press({ viewToken })))
    }
    for (const session of [grace, {}]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const other = await connect({ session })
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      expectRefused(await call(other, 'flow_ui_run', press({ viewToken: token })))
    }
    expect(charges).toEqual([])
  })

  test('works for somebody who is not signed in, with a token of nobody', async () => {
    const { run, charges } = await openCard({ session: {} })
    await run(press())
    expect(charges).toHaveLength(1)
  })

  test.each([
    ['over HTTP', connectHttp],
    ['on a lasting connection', connectInMemory],
  ])('is refused for a client that states it has no views, %s', async (_where, connect) => {
    const { mcp, charges } = createShop({ resolveSession: () => ada })
    const opened = await call(await connect(mcp), 'order_place', { drink: 'latte' })
    const client = await connect(mcp, { showsViews: false })
    const { token } = viewOf(opened) ?? {}
    expectRefused(await call(client, 'flow_ui_run', press({ viewToken: token })))
    expect(charges).toEqual([])
  })

  test('works over HTTP on an older revision, where the client states nothing', async () => {
    const { mcp, charges } = createShop()
    const client = await connectHttp(mcp, { session: ada, showsViews: false }, 'legacy')
    const opened = await call(client, 'order_place', { drink: 'latte' })
    await call(client, 'flow_ui_run', press({ viewToken: viewOf(opened)?.token }))
    expect(charges).toHaveLength(1)
  })

  test('a card still works in another process with the same secret', async () => {
    const secret = 'a secret of at least thirty-two bytes'
    const { token } = await openCard({}, { secret })
    const other = createShop({ secret })
    const client = await other.connect({ session: ada })
    await call(client, 'flow_ui_run', press({ viewToken: token }))
    expect(other.charges).toHaveLength(1)

    const stranger = createShop()
    expectRefused(
      await call(
        await stranger.connect({ session: ada }),
        'flow_ui_run',
        press({ viewToken: token }),
      ),
    )
  })

  test('hides what broke, reports it once, and says that it can be tried again', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const { run, failures } = await openCard({}, { onError })
    failures.push(new Error('postgres://user:hunter2@db is down'))
    const result = await run(press())
    expect(result.isError).toBeUndefined()
    expect(runAnswerOf(result).error).toMatchObject({
      code: 'MUTATION_FAILED',
      message: 'Something went wrong. Please try again.',
    })
    expect(JSON.stringify(result)).not.toContain('hunter2')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  test('ends a handler that never settles', async () => {
    const options = { handlerTimeoutMs: 20, onError: () => {} }
    const { run, stock } = await openCard({}, options)
    stock.check = () => new Promise(() => {})
    const result = await run(press({ event: { type: 'SET_QUANTITY', quantity: 2 } }))
    expect(runAnswerOf(result).error).toMatchObject({
      code: 'TIMEOUT',
      message: 'This took too long. Please try again.',
    })
  })

  test('tells the application of one that finished after its time', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const { run, stock } = await openCard({}, { handlerTimeoutMs: 20, onError })
    const gate = createGate()
    stock.check = () => gate.opened
    await run(press({ event: { type: 'SET_QUANTITY', quantity: 2 } }))
    gate.open()
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(2))
    const name = 'Flow "order.place": the handler of SET_QUANTITY'
    expect(onError.mock.calls.map(([{ cause }]) => (cause as Error).message)).toEqual([
      `${name} did not finish within 20 ms`,
      `${name} finished after its 20 ms; its result is lost`,
    ])
  })

  test('runs nothing once the host has given up the call', async () => {
    const { registry, charges } = createShop()
    const request = runRequestSchema.parse(press())
    const options = { registry, session: ada, signal: AbortSignal.abort(), onError: () => {} }
    await expect(runForView(request, options)).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'The call was cancelled.',
    })
    expect(charges).toEqual([])
  })

  test('uses the session of the call', async () => {
    let session: Session = manager
    const { mcp } = createShop({ resolveSession: () => session })
    const client = await connectInMemory(mcp)
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(snapshotOf(opened).status).toBe('active')
    session = ada
    expectRefused(await call(client, 'flow_ui_run', press({ viewToken: viewOf(opened)?.token })))
  })
})

async function openOrder() {
  const { registry, orders, readings } = createOrders()
  const mcp = createShop({ registry })
  const client = await mcp.connect({ session: ada })
  const { token } = viewOf(await call(client, 'order_show', { orderId: '1001' })) ?? {}
  const run = async (request: object) =>
    (await call(client, 'flow_ui_run', { viewToken: token, ...request })).structuredContent
  return { run, orders, readings, client }
}

describe('flow_ui_run for a record', () => {
  const read = { type: 'read', intentId: 'order.show', id: '1001' }

  test('reads one that the API has now, and says when it has none', async () => {
    const { run, orders, readings } = await openOrder()
    expect(readings).toEqual([])
    orders.set('1001', { id: '1001', status: 'ready' })
    expect(await run(read)).toEqual({ result: { value: { id: '1001', status: 'ready' } } })
    expect(await run({ ...read, id: '7' })).toEqual({ result: {} })
    expect(readings).toEqual(['1001', '7'])
  })

  test('reads nothing without a token, an id or a Flow that has records', async () => {
    const { run, readings, client } = await openOrder()
    const refused = await call(client, 'flow_ui_run', read)
    expect(runAnswerOf(refused).error).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(await run({ ...read, id: '' })).toMatchObject({ error: { code: 'INVALID_MESSAGE' } })
    expect(await run({ ...read, intentId: 'order.steal' })).toMatchObject({
      error: { code: 'FLOW_NOT_FOUND' },
    })
    expect(readings).toEqual([])
  })

  test('reads as the caller, within the time of a handler', async () => {
    const invoice = vi.fn<() => unknown>(() => 'secret')
    const flow = defineFlow({
      intentId: 'invoice.show',
      meta: { title: 'Invoice', description: 'Shows an invoice' },
      schema: z.object({ invoice: z.string().optional() }),
      permissions: { roles: ['manager'] },
      machine: createMachine({ initial: 'open', states: { open: {} } }),
      about: { record: 'invoice', id: () => '7' },
    })
    const registry = createRegistry({
      name: 'shop',
      version: '1.0.0',
      flows: [{ flow, intent: defineIntent({ flow, examples: ['Show the invoice'] }) }],
      readers: { invoice },
    })
    const request = runRequestSchema.parse({ type: 'read', intentId: 'invoice.show', id: '7' })
    const options = { registry, signal: new AbortController().signal, onError: () => {} }
    await expect(runForView(request, { ...options, session: ada })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(invoice).not.toHaveBeenCalled()
    expect(await runForView(request, { ...options, session: manager })).toEqual({ value: 'secret' })

    invoice.mockReturnValue(new Promise(() => {}))
    const late = runForView(request, { ...options, session: manager, handlerTimeoutMs: 20 })
    await expect(late).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})
