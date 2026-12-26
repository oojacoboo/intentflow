import {
  defineFlow,
  FlowError,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  type EventUnion,
  type FlowPermissions,
  type FlowSnapshot,
  type Session,
} from '@intentflow/core'
import {
  createFlowServer,
  createMemoryStore,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowOutput,
  type FlowRegistration,
  type FlowServer,
} from '@intentflow/server'
import type { ElicitResult } from '@modelcontextprotocol/client'
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
  RESOURCE_URI_META_KEY,
} from '@modelcontextprotocol/ext-apps/server'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { describe, expect, test, vi } from 'vitest'
import { setup } from 'xstate'
import * as z from 'zod'
import { collect } from './answer.ts'
import {
  ada,
  createCoffeeShop,
  createGate,
  grace,
  manager,
  viewHtml,
} from './coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  connectInMemory,
  sessionFromToken,
  snapshotOf,
  textOf,
  threadFromToken,
  viewTokensOf,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import { createMcpServer, type McpServerOptions } from './index.ts'
import type { UiAnswer } from './ui-protocol.ts'

function createShop(options: Partial<McpServerOptions> = {}) {
  const shop = createCoffeeShop()
  const mcp = createMcpServer({
    flows: shop.flows,
    name: 'Coffee Shop',
    version: '1.0.0',
    resolveSession: sessionFromToken,
    view: { html: viewHtml },
    ...options,
  })
  return { ...shop, mcp, connect: (connection?: ConnectOptions) => connectHttp(mcp, connection) }
}

const accept = (): ElicitResult => ({ action: 'accept', content: { confirm: true } })

function uiEvent(
  instanceId: string,
  type: string,
  viewTokens: string[] | undefined,
  { eventId = 'click-1', ...payload }: { eventId?: string; [key: string]: unknown } = {},
) {
  return {
    ...(viewTokens && { viewTokens }),
    message: { type: 'event', eventId, instanceId, event: { type, ...payload } },
  }
}

const toBase64 = (text: string) =>
  text
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .slice(0, text.length - (text.length % 4 === 1 ? 1 : 0))

const uiAnswerOf = ({ structuredContent }: { structuredContent?: unknown }) =>
  structuredContent as UiAnswer

function build(intentId: string, options: Partial<McpServerOptions> = {}) {
  const flow = defineFlow({
    intentId,
    meta: { title: 'Flow', description: 'A Flow' },
    schema: z.object({}),
    machine: setup({}).createMachine({ initial: 'open', states: { open: {} } }),
  })
  const registry = createRegistry({
    name: 'shop',
    version: '1.0.0',
    flows: [{ flow, intent: defineIntent({ flow, examples: ['Open it'] }) }],
  })
  return createMcpServer({
    flows: createFlowServer({ registry }),
    name: 'shop',
    version: '1.0.0',
    resolveSession: () => ({}),
    ...options,
  })
}

function serveFlows(...registrations: FlowRegistration[]) {
  const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: registrations })
  const flows = createFlowServer({ registry })
  return createMcpServer({ flows, name: 'shop', version: '1.0.0', resolveSession: () => ada })
}

/** A Flow with one handler, and whether that is declared to only read */
function createStatus(intentId: string, readOnly?: boolean) {
  const flow = defineFlow({
    intentId,
    meta: { title: 'Status', description: 'How it stands' },
    schema: z.object({}),
    events: { REFRESH: null },
    machine: setup({ types: {} as { events: { type: 'REFRESH' } } }).createMachine({
      initial: 'open',
      states: { open: { on: { REFRESH: 'open' } } },
    }),
  })
  const refresh = vi.fn<() => void>()
  const handlers = defineEventHandlers({ flow, readOnly, handlers: { REFRESH: refresh } })
  return { flow, intent: defineIntent({ flow, examples: ['How is it?'] }), handlers, refresh }
}

/** A read-only Flow that can start a child from another state than the one it is in */
function createTracker() {
  const events = { REFRESH: null, CHANGE: null }
  const flow = defineFlow({
    intentId: 'status.track',
    meta: { title: 'Track', description: 'How it stands' },
    schema: z.object({}),
    events,
    machine: setup({
      types: {} as { events: EventUnion<typeof events> | { type: 'done.dismissed' } },
    }).createMachine({
      initial: 'watching',
      states: {
        watching: { on: { REFRESH: { target: 'watching', reenter: true }, CHANGE: 'changing' } },
        changing: {
          meta: { child: { intentId: 'reason.ask' } },
          on: { 'done.dismissed': 'watching' },
        },
      },
    }),
  })
  const refresh = vi.fn<() => void>()
  const handlers = defineEventHandlers({ flow, readOnly: true, handlers: { REFRESH: refresh } })
  return { flow, intent: defineIntent({ flow, examples: ['Track it'] }), handlers, refresh }
}

/** A Flow that asks for the reason in a child of its own as soon as it opens, and one that never opens */
function createRefund(permissions?: FlowPermissions) {
  const refund = vi.fn<() => void>()
  const flow = defineFlow({
    intentId: 'refund.run',
    meta: { title: 'Refund', description: 'Give the money back' },
    entities: z.object({ order: z.string().describe('Order number; it is on the receipt') }),
    schema: z.object({ order: z.string() }),
    internalEvents: { 'done.dismissed': null },
    permissions,
    machine: setup({ types: {} as { events: { type: 'done.dismissed' } } }).createMachine({
      initial: 'asking',
      states: {
        asking: {
          meta: { child: { intentId: 'reason.ask' } },
          on: { 'done.dismissed': 'refunded' },
        },
        refunded: {},
      },
    }),
  })
  const reason = defineFlow({
    intentId: 'reason.ask',
    meta: { title: 'Reason', description: 'Say why' },
    schema: z.object({}),
    machine: setup({}).createMachine({ initial: 'open', states: { open: {} } }),
  })
  const registrations: FlowRegistration[] = [
    {
      flow,
      intent: defineIntent({ flow, examples: ['Refund it'] }),
      handlers: defineEventHandlers({ flow, handlers: { 'done.dismissed': refund } }),
    },
    {
      flow: reason,
      intent: defineIntent({ flow: reason, examples: ['Why'] }),
      hydrator: defineHydrator({
        flow: reason,
        hydrate: () => {
          throw new FlowError('HYDRATION_FAILED', 'There is no reason today.')
        },
      }),
    },
  ]
  return { registrations, refund }
}

async function openOrderInView() {
  const shop = createShop()
  const client = await shop.connect({ session: ada })
  const opened = await call(client, 'order_place', { drink: 'latte' })
  const { instanceId } = snapshotOf(opened)
  const token = viewTokensOf(opened)[instanceId] ?? ''
  return { ...shop, client, instanceId, token }
}

async function openOrderForModel(connection: ConnectOptions, options?: Partial<McpServerOptions>) {
  const shop = createShop(options)
  const client = await shop.connect({ session: ada, ...connection })
  const { instanceId } = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
  const send = (event: string, rest: object = {}) =>
    call(client, 'flow_send_event', { instanceId, event, ...rest })
  return { ...shop, client, instanceId, send }
}

interface HandMadeCall {
  name: string
  input: object
  /** The rest of the parameters, such as an answer to a question */
  params?: object
  session?: Session
  thread?: string
}

/** Speaks the protocol by hand, to send what an honest host would not */
function speakByHand(mcp: ReturnType<typeof createMcpServer>) {
  const handler = createMcpHandler(mcp)
  return async ({ name, input, params, session = ada, thread }: HandMadeCall) => {
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: input,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
        },
        ...params,
      },
    }
    const response = await handler.fetch(
      new Request('http://shop.test/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/call',
          'mcp-name': name,
        },
        body: JSON.stringify(body),
      }),
      { authInfo: { token: 't', clientId: 'c', scopes: [], extra: { session, thread } } },
    )
    const text = await response.text()
    const json = text.startsWith('{') ? text : (/^data: (\{.*\})$/m.exec(text)?.[1] ?? '{}')
    return JSON.parse(json) as {
      result?: { resultType?: string; requestState?: string; structuredContent?: unknown }
    }
  }
}

/** Calls a tool that asks the user, and returns what the host sends back when they say yes */
async function askAndAccept(speak: ReturnType<typeof speakByHand>, asking: HandMadeCall) {
  const { result } = await speak(asking)
  expect(result?.resultType).toBe('input_required')
  return { requestState: result?.requestState ?? '', inputResponses: { confirm: accept() } }
}

async function askByHand() {
  const { mcp, charges, connect } = createShop()
  const client = await connect({ session: ada })
  const { instanceId } = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
  const speak = speakByHand(mcp)
  const send = (params: object, event = 'CONFIRM', session: Session = ada) =>
    speak({ name: 'flow_send_event', input: { instanceId, event }, params, session })
  const input = { instanceId, event: 'CONFIRM' }
  const answer = await askAndAccept(speak, { name: 'flow_send_event', input })
  return { send, ...answer, charges }
}

describe('the tool list', () => {
  test('has the Flows the session may use, and the tools to act in them', async () => {
    const { connect } = createShop()
    const names = async (session: Session) => {
      const { tools } = await (await connect({ session })).listTools()
      return tools.map(({ name }) => name)
    }
    const shared = ['flow_get', 'flow_send_event', 'flow_ui_event']
    expect(await names({})).toEqual(['order_place', 'menu_browse', 'order_track', ...shared])
    expect(await names(manager)).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
      'order_refund',
      ...shared,
    ])
  })

  test('describes a Flow with its entities and links it to the view', async () => {
    const client = await createShop().connect()
    const { tools } = await client.listTools()
    const order = tools.find(({ name }) => name === 'order_place')
    expect(order).toMatchObject({
      title: 'Place Order',
      description: expect.stringContaining('Order drinks for pickup'),
      inputSchema: {
        type: 'object',
        properties: {
          drink: { enum: ['latte', 'mocha', 'decaf'], description: 'What to drink' },
          quantity: { type: 'integer', minimum: 1, maximum: 10 },
        },
        required: ['drink'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { ui: { visibility: ['model'], resourceUri: expect.any(String) } },
    })
    const { _meta: links } = order ?? {}
    const uri = String(links?.[RESOURCE_URI_META_KEY])
    expect(uri).toMatch(/^ui:\/\/coffee-shop\/flow-[\da-f]{16}\.html$/)

    const { contents } = await client.readResource({ uri })
    expect(contents).toEqual([
      { uri, mimeType: RESOURCE_MIME_TYPE, text: viewHtml, _meta: { ui: {} } },
    ])
  })

  test('tells which tools only read', async () => {
    const { mcp } = createShop({ readOnlyFlows: ['order.track'] })
    const { tools } = await (await connectHttp(mcp)).listTools()
    const reading = tools.filter(({ annotations }) => annotations?.readOnlyHint)
    expect(reading.map(({ name }) => name)).toEqual(['menu_browse', 'order_track', 'flow_get'])
    const changing = tools.filter(({ annotations }) => annotations?.destructiveHint)
    expect(changing.map(({ name }) => name)).toEqual(['flow_send_event', 'flow_ui_event'])
  })

  test('hides the tool of the view from the model, and the others from the view', async () => {
    const { tools } = await (await createShop().connect()).listTools()
    const visibility = Object.fromEntries(
      tools.map(({ name, _meta }) => [
        name,
        (_meta?.ui as { visibility: string[] } | undefined)?.visibility,
      ]),
    )
    expect(visibility).toEqual({
      order_place: ['model'],
      menu_browse: ['model'],
      order_track: ['model'],
      flow_get: ['model'],
      flow_send_event: ['model'],
      flow_ui_event: ['app'],
    })
  })

  test('passes on what the view asks of the host', async () => {
    const csp = { resourceDomains: ['https://images.example.com'] }
    const client = await createShop({
      view: { html: viewHtml, csp, prefersBorder: true },
    }).connect()
    const { resources } = await client.listResources()
    const { contents } = await client.readResource({ uri: resources[0]?.uri ?? '' })
    expect(contents).toMatchObject([{ _meta: { ui: { csp, prefersBorder: true } } }])
  })

  test('without a view has no view tool, resource or token', async () => {
    const client = await createShop({ view: undefined }).connect()
    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).not.toContain('flow_ui_event')
    expect(tools[0]).toMatchObject({ _meta: { ui: { visibility: ['model'] } } })
    expect(JSON.stringify(tools)).not.toContain('resourceUri')
    const result = await call(client, 'order_place', { drink: 'latte' })
    expect(viewTokensOf(result)).toEqual({})
    expect(textOf(result)).toContain('The user does not see this.')
  })
})

describe('resources and prompts of the application', () => {
  test.each([
    ['over HTTP', connectHttp],
    ['on a lasting connection', connectInMemory],
  ])('can be added to the server the factory makes, %s', async (_, connect) => {
    const { mcp } = createShop({ resolveSession: () => ada })
    const client = await connect(async (context) => {
      const server = await mcp(context)
      server.registerResource('menu', 'menu://current', { mimeType: 'text/plain' }, ({ href }) => ({
        contents: [{ uri: href, text: 'Latte, Mocha' }],
      }))
      server.registerPrompt('usual', { description: 'Order your usual' }, () => ({
        messages: [{ role: 'user', content: { type: 'text', text: 'Order a latte' } }],
      }))
      return server
    })

    const { resources } = await client.listResources()
    expect(resources.map(({ uri }) => uri)).toEqual([
      expect.stringMatching(/^ui:/),
      'menu://current',
    ])
    expect(await client.readResource({ uri: 'menu://current' })).toMatchObject({
      contents: [{ uri: 'menu://current', text: 'Latte, Mocha' }],
    })
    expect((await client.listPrompts()).prompts.map(({ name }) => name)).toEqual(['usual'])
    expect(await client.getPrompt({ name: 'usual' })).toMatchObject({
      messages: [{ content: { text: 'Order a latte' } }],
    })
    expect(snapshotOf(await call(client, 'order_place', { drink: 'latte' })).status).toBe('active')
  })
})

describe('definitions that cannot be served', () => {
  test.each(['flow.get', 'flow.send_event', 'flow.send.event', 'flow.ui_event'])(
    'the intentId %s takes the name of a tool of the server',
    (intentId) => {
      expect(() => build(intentId)).toThrow(/is reserved for the MCP server/)
    },
  )

  test('an unknown read-only Flow, and a secret that is too short', () => {
    expect(() => build('shop.open', { readOnlyFlows: ['shop.opne'] })).toThrow(
      'Flow "shop.opne": readOnlyFlows: is not registered',
    )
    expect(() => build('shop.open', { secret: 'short' })).toThrow('at least 32 bytes')
    expect(() => build('shop.open')).not.toThrow()
  })

  test.each([null, '', 'User', 'always', true])(
    'a confirm option of %j, which must not pass for trust in the host',
    (confirm) => {
      expect(() => build('shop.open', { confirm: confirm as never })).toThrow(RangeError)
    },
  )
})

describe('opening a Flow', () => {
  test('returns the snapshot, a text for the model, and a token for the view', async () => {
    const client = await createShop().connect({ session: ada })
    const result = await call(client, 'order_place', { drink: 'latte', quantity: 2 })
    expect(result.isError).toBeUndefined()

    const snapshot = flowSnapshotSchema.parse(result.structuredContent)
    expect(snapshot).toMatchObject({
      intentId: 'order.place',
      state: 'review',
      events: ['ADD_ITEM', 'SET_NOTE', 'SET_QUANTITY', 'CONFIRM'],
      props: { drinks: ['<b>latte</b>'], quantity: 2 },
      // The host shows each call by itself
      displayMode: 'inline',
    })

    const text = textOf(result)
    expect(text).toContain('## Place Order')
    expect(text).toContain('State: `review`')
    expect(text).toContain(snapshot.instanceId)
    expect(text).toContain('- `CONFIRM`')
    expect(text).toMatch(/- `SET_NOTE` with the payload `\{.*"note".*\}`/)
    expect(text).toContain('"quantity": 2')
    expect(text).toContain('flow_get')

    const token = viewTokensOf(result)[snapshot.instanceId]
    expect(token).toBeTruthy()
    expect(JSON.stringify([result.content, result.structuredContent])).not.toContain(token)
    // Props can hold markup; the text for the model does not
    expect(text).not.toContain('<')
  })

  test('answers wrong entities with a tool error that says what is wrong', async () => {
    const client = await createShop().connect()
    const result = await call(client, 'order_place', { drink: 'tea', quantity: 50 })
    expect(result.isError).toBe(true)
    const error = flowErrorPayloadSchema.parse(result.structuredContent)
    expect(error.code).toBe('INVALID_ENTITIES')
    expect(textOf(result)).toMatch(/- drink: .*\n- quantity: /)
  })

  test('passes on why a Flow cannot open, and what to offer instead', async () => {
    const result = await call(await createShop().connect(), 'order_place', { drink: 'decaf' })
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'HYDRATION_FAILED', message: 'Decaf is sold out' },
    })
    expect(textOf(result)).toContain('The user could go on with "Menu": `menu_browse`.')
  })

  test('one Flow does not close another that is fullscreen elsewhere', async () => {
    const client = await createShop().connect({ session: ada })
    const first = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
    await call(client, 'order_place', { drink: 'mocha' })
    const { instanceId } = first
    expect(snapshotOf(await call(client, 'flow_get', { instanceId })).status).toBe('active')
  })

  test('refuses a user who lost access after the tools were listed', async () => {
    let session: Session = manager
    const { mcp } = createShop({ resolveSession: () => session })
    const client = await connectInMemory(mcp)
    session = ada
    const result = await call(client, 'order_refund')
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'PERMISSION_DENIED' },
    })
  })
})

describe('a host that declares no MCP Apps', () => {
  test.each([
    ['over HTTP', connectHttp],
    ['on a lasting connection', connectInMemory],
  ])('%s gets no view tokens, and its model cannot pass for a view', async (_where, connect) => {
    const { mcp, charges } = createShop({ resolveSession: () => ada })
    const inView = await call(await connect(mcp), 'order_place', { drink: 'latte' })
    const tokens = Object.values(viewTokensOf(inView))
    expect(tokens).toHaveLength(1)

    const client = await connect(mcp, { showsViews: false })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(viewTokensOf(opened)).toEqual({})
    expect(textOf(opened)).toContain('The user does not see this.')

    const { instanceId } = snapshotOf(inView)
    const posing = await call(client, 'flow_ui_event', uiEvent(instanceId, 'CONFIRM', tokens))
    expect(uiAnswerOf(posing).errors[0]?.code).toBe('PERMISSION_DENIED')
    const sent = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(textOf(sent)).toContain('Tell them to do it in the application itself.')
    expect(charges).toEqual([])
  })

  test('still gets them on an older revision over HTTP, where the server cannot see it', async () => {
    const { mcp } = createShop()
    const client = await connectHttp(mcp, { session: ada, showsViews: false }, 'legacy')
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(Object.keys(viewTokensOf(opened))).toEqual([snapshotOf(opened).instanceId])
  })
})

describe('ownership', () => {
  test('an instance of another user is as unknown as one that never was', async () => {
    const { connect, charges } = createShop({ confirm: 'trust-host' })
    const hostOfAda = await connect({ session: ada })
    const hostOfGrace = await connect({ session: grace })
    const opened = await call(hostOfAda, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const tokens = Object.values(viewTokensOf(opened))

    const denied = [
      await call(hostOfGrace, 'flow_get', { instanceId }),
      await call(hostOfGrace, 'flow_send_event', { instanceId, event: 'CONFIRM' }),
      await call(hostOfGrace, 'flow_get', { instanceId: 'never-was' }),
      await call(await connect(), 'flow_get', { instanceId }),
    ]
    for (const result of denied) {
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { code: 'INSTANCE_NOT_FOUND' },
      })
    }
    // The view token is no use to somebody else either
    const stolen = await call(hostOfGrace, 'flow_ui_event', uiEvent(instanceId, 'CONFIRM', tokens))
    expect(uiAnswerOf(stolen).errors[0]?.code).toBe('PERMISSION_DENIED')
    expect(charges).toEqual([])

    const again = await call(await connect({ session: ada }), 'flow_get', { instanceId })
    expect(snapshotOf(again)).toMatchObject({ instanceId, state: 'review' })
  })

  test('an anonymous caller needs the thread that came with the Flow', async () => {
    const { connect, charges } = createShop({ confirm: 'trust-host' })
    const client = await connect()
    const opened = await call(client, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const thread = /- thread: `(.+)`/.exec(textOf(opened))?.[1]
    expect(thread).toMatch(/^mcp_anonymous_/)

    const other = await call(client, 'order_place', { drink: 'mocha' })
    const otherThread = /- thread: `(.+)`/.exec(textOf(other))?.[1]
    expect(otherThread).not.toBe(thread)
    for (const wrong of [undefined, otherThread, 'mcp_ada']) {
      const denied = await call(client, 'flow_get', { instanceId, thread: wrong })
      expect(denied.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
    }
    const read = await call(client, 'flow_get', { instanceId, thread })
    expect(snapshotOf(read).state).toBe('review')
    const sent = await call(client, 'flow_send_event', { instanceId, thread, event: 'CONFIRM' })
    expect(snapshotOf(sent).state).toBe('placed')
    expect(charges).toHaveLength(1)
  })

  test('a signed-in user is not told a thread', async () => {
    const client = await createShop().connect({ session: ada })
    expect(textOf(await call(client, 'order_place', { drink: 'latte' }))).not.toContain('thread')
  })

  test('processes that share a store and a secret serve the same user', async () => {
    const store = createMemoryStore()
    const secret = 'a secret of at least thirty-two bytes'
    const serve = (withSecret?: string) =>
      connectHttp(
        createMcpServer({
          flows: createCoffeeShop({ store }).flows,
          name: 'shop',
          version: '1.0.0',
          resolveSession: sessionFromToken,
          view: { html: viewHtml },
          secret: withSecret,
        }),
        { session: ada },
      )
    const opened = await call(await serve(secret), 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const other = await serve(secret)
    expect(snapshotOf(await call(other, 'flow_get', { instanceId })).state).toBe('review')
    const clicked = await call(
      other,
      'flow_ui_event',
      uiEvent(instanceId, 'CONFIRM', Object.values(viewTokensOf(opened))),
    )
    expect(uiAnswerOf(clicked).snapshots[0]?.state).toBe('placed')

    const without = await call(await serve(), 'flow_get', { instanceId })
    expect(without.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
  })
})

describe('a caller that the application placed in a thread', () => {
  const placing = { resolveThread: threadFromToken }
  const inTab = { session: ada, thread: 'tab-1' }

  test('opens its Flows there, and acts on those that others opened there', async () => {
    const { connect, flows } = createShop(placing)
    const client = await connect({ ...inTab, showsViews: false })
    const stop = new AbortController()
    const seen = flows.watch({ threadId: 'tab-1', session: ada, signal: stop.signal })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    stop.abort()
    expect((await collect(seen)).snapshots).toEqual([snapshotOf(opened)])
    expect(textOf(opened)).toContain('The application may show this to the user')
    expect(textOf(opened)).not.toContain('tab-1')

    const invoked = flows.invoke({ intentId: 'menu.browse', threadId: 'tab-1', session: ada })
    const [menu] = (await collect(invoked)).snapshots
    const read = await call(client, 'flow_get', { instanceId: menu?.instanceId })
    expect(snapshotOf(read)).toMatchObject({ intentId: 'menu.browse', status: 'active' })

    const input = { instanceId, event: 'SET_NOTE', payload: { note: 'No sugar' } }
    const noted = await call(client, 'flow_send_event', input)
    expect(snapshotOf(noted).context.note).toBe('No sugar')
    const refused = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(refused.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
  })

  test('is the only one there: no session, name or token leads to it', async () => {
    const { connect, charges } = createShop({ ...placing, confirm: 'trust-host' })
    const client = await connect(inTab)
    const opened = await call(client, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const tokens = Object.values(viewTokensOf(opened))
    const click = uiEvent(instanceId, 'CONFIRM', tokens)
    const others: ConnectOptions[] = [
      { session: ada },
      { session: ada, thread: 'tab-2' },
      { thread: 'tab-2' },
      {},
    ]
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- one caller after the other
      const stranger = await connect(other)
      // oxlint-disable-next-line no-await-in-loop
      const read = await call(stranger, 'flow_get', { instanceId, thread: 'tab-1' })
      expect(read.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
      const input = { instanceId, thread: 'tab-1', event: 'CONFIRM' }
      // oxlint-disable-next-line no-await-in-loop
      const sent = await call(stranger, 'flow_send_event', input)
      expect(sent.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
      // oxlint-disable-next-line no-await-in-loop
      const clicked = await call(stranger, 'flow_ui_event', click)
      expect(uiAnswerOf(clicked).errors[0]?.code).toBe('PERMISSION_DENIED')
    }

    // Placed in the same thread, somebody else still does not get what belongs to a user
    const guest = await connect({ session: grace, thread: 'tab-1' })
    const denied = await call(guest, 'flow_get', { instanceId })
    expect(denied.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
    expect(uiAnswerOf(await call(guest, 'flow_ui_event', click)).errors[0]?.code).toBe(
      'INSTANCE_NOT_FOUND',
    )
    expect(charges).toEqual([])

    const clicked = await call(client, 'flow_ui_event', click)
    expect(uiAnswerOf(clicked).snapshots[0]?.state).toBe('placed')
  })

  test('cannot get out of it, not even to its own Flows elsewhere', async () => {
    const { connect, charges } = createShop({ ...placing, confirm: 'trust-host' })
    const elsewhere: [ConnectOptions, ConnectOptions][] = [
      [{ session: ada }, inTab],
      [{}, { thread: 'tab-1' }],
      [{ session: ada, thread: 'tab-2' }, inTab],
    ]
    for (const [before, placed] of elsewhere) {
      // oxlint-disable-next-line no-await-in-loop -- one caller after the other
      const opened = await call(await connect(before), 'order_place', { drink: 'latte' })
      const { instanceId } = snapshotOf(opened)
      const thread = /- thread: `(.+)`/.exec(textOf(opened))?.[1] ?? before.thread
      // oxlint-disable-next-line no-await-in-loop
      const client = await connect(placed)
      // oxlint-disable-next-line no-await-in-loop
      const read = await call(client, 'flow_get', { instanceId, thread })
      expect(read.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
      const input = { instanceId, thread, event: 'CONFIRM' }
      // oxlint-disable-next-line no-await-in-loop
      const sent = await call(client, 'flow_send_event', input)
      expect(sent.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
      const click = uiEvent(instanceId, 'CONFIRM', Object.values(viewTokensOf(opened)))
      // oxlint-disable-next-line no-await-in-loop
      const clicked = await call(client, 'flow_ui_event', click)
      expect(uiAnswerOf(clicked).errors[0]?.code).toBe('PERMISSION_DENIED')
    }
    expect(charges).toEqual([])
  })

  test('needs no thread name when nobody is signed in, and is not told one', async () => {
    const client = await createShop(placing).connect({ thread: 'tab-1' })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(textOf(opened)).not.toContain('thread')
    const { instanceId } = snapshotOf(opened)
    expect(snapshotOf(await call(client, 'flow_get', { instanceId })).state).toBe('review')
  })

  test.each(['', null, 7, 'mcp_anonymous_1'])(
    'does nothing when the application names the thread %j',
    async (thread) => {
      const onError = vi.fn<(error: FlowError) => void>()
      const invoke = vi.fn<FlowServer['invoke']>()
      const { flows } = createCoffeeShop()
      const resolveThread = () => thread as string
      const client = await createShop({
        flows: { ...flows, invoke },
        resolveThread,
        onError,
      }).connect({ session: ada })
      const result = await call(client, 'order_place', { drink: 'latte' })
      expect(result.structuredContent).toMatchObject({ code: 'INTERNAL_ERROR' })
      expect(JSON.stringify(result)).not.toContain('resolveThread')
      expect(invoke).not.toHaveBeenCalled()
      expect(onError.mock.calls[0]?.[0].cause).toMatchObject({
        message: expect.stringMatching(/^resolveThread must return undefined, or a text/),
      })
    },
  )

  test('is not told its name, not even in what is sealed for the view and the user', async () => {
    const { mcp } = createShop(placing)
    const sealed: string[] = []
    const client = await connectHttp(mcp, {
      ...inTab,
      thread: 'secret-tab-thread',
      answer: accept,
      onMessage: (text) => sealed.push(text),
    })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const placed = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(snapshotOf(placed).state).toBe('placed')

    const received = sealed.join('\n')
    expect(received).toContain('requestState')
    const parts = received.match(/[\w-]{16,}/g) ?? []
    const readable = [received, ...parts.map((part) => atob(toBase64(part)))].join('\n')
    // The parts can be read, so the name would be found
    expect(readable).toContain(`"instanceId":"${instanceId}"`)
    expect(readable).not.toContain('secret-tab-thread')
  })

  test('is placed anew for each call, and what fails there is reported', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const resolveThread = vi.fn<NonNullable<McpServerOptions['resolveThread']>>(() => 'tab-1')
    const { mcp } = createShop({ resolveSession: () => ada, resolveThread, onError })
    const client = await connectInMemory(mcp)
    await client.listTools()
    expect(resolveThread).not.toHaveBeenCalled()
    const { instanceId } = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
    resolveThread.mockResolvedValueOnce('tab-2')
    const moved = await call(client, 'flow_get', { instanceId })
    expect(moved.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
    resolveThread.mockRejectedValueOnce(new Error('redis://user:hunter2@cache is down'))
    const failed = await call(client, 'flow_get', { instanceId })
    expect(failed.structuredContent).toMatchObject({ code: 'INTERNAL_ERROR' })
    expect(JSON.stringify(failed)).not.toContain('hunter2')
    expect(onError).toHaveBeenCalledTimes(1)
    expect(resolveThread).toHaveBeenCalledTimes(3)
  })
})

describe('an event from the view', () => {
  test('with its token is what the user did, and is applied once', async () => {
    const { client, instanceId, token, charges } = await openOrderInView()
    const click = uiEvent(instanceId, 'CONFIRM', [token])
    const result = await call(client, 'flow_ui_event', click)
    expect(result.isError).toBeUndefined()
    expect(uiAnswerOf(result)).toMatchObject({
      snapshots: [{ instanceId, state: 'placed', context: { orderId: 'A1' } }],
      errors: [],
    })
    expect(textOf(result)).toContain('Status: finished')
    expect(textOf(result)).toContain('The user could go on with "Track It": `order_track`.')

    const repeated = await call(client, 'flow_ui_event', click)
    expect(uiAnswerOf(repeated).snapshots[0]).toMatchObject({
      state: 'placed',
      ackEventIds: ['click-1'],
    })
    expect(charges).toHaveLength(1)
  })

  test('counts as the work of the user, not as the answer of an agent that is silent', async () => {
    let act: (() => Promise<unknown>) | undefined
    const run = async () => {
      await act?.()
    }
    const { flows } = createCoffeeShop({ agent: { run } })
    const mcp = createMcpServer({
      flows,
      name: 'Coffee Shop',
      version: '1.0.0',
      resolveSession: sessionFromToken,
      resolveThread: threadFromToken,
      view: { html: viewHtml },
    })
    const client = await connectHttp(mcp, { session: ada, thread: 'tab-1' })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const tokens = Object.values(viewTokensOf(opened))
    const promptWhile = async (doing: () => Promise<unknown>) => {
      act = doing
      const input = { text: 'hello', session: ada, threadId: 'tab-1' }
      const outputs: FlowOutput[] = []
      for await (const output of flows.prompt(input)) outputs.push(output)
      expect(outputs.map(({ type }) => type)).toContain('flow')
      return outputs.flatMap((output) => (output.type === 'text' ? [output.text] : []))
    }
    const note = { note: 'no sugar' }
    expect(
      await promptWhile(() =>
        call(client, 'flow_ui_event', uiEvent(instanceId, 'SET_NOTE', tokens, note)),
      ),
    ).toEqual([expect.stringContaining('Sorry')])
    // The agent itself, through its MCP client
    const sent = { instanceId, event: 'SET_NOTE', payload: note }
    expect(await promptWhile(() => call(client, 'flow_send_event', sent))).toEqual([])
  })

  test('without a token, with a forged one, or with the one of another Flow is refused', async () => {
    const { client, instanceId, token, charges } = await openOrderInView()
    const other = await call(client, 'order_place', { drink: 'mocha' })
    const [body, signature] = token.split('.')
    const claims = { instanceId, threadId: 'mcp_ada' }
    for (const tokens of [
      undefined,
      [],
      [''],
      [instanceId],
      [`${body}.${signature?.toLowerCase()}`],
      [`${btoa(JSON.stringify(claims)).replaceAll('=', '')}.${signature}`],
      Object.values(viewTokensOf(other)),
    ]) {
      const result = await call(client, 'flow_ui_event', uiEvent(instanceId, 'CONFIRM', tokens))
      expect(result.isError).toBe(true)
      expect(uiAnswerOf(result)).toEqual({
        snapshots: [],
        errors: [
          expect.objectContaining({ code: 'PERMISSION_DENIED', instanceId, eventId: 'click-1' }),
        ],
      })
    }
    expect(charges).toEqual([])
  })

  test('reports a handler that failed, with the state the Flow went back to', async () => {
    const { client, instanceId, token, failures } = await openOrderInView()
    failures.push(new FlowError('MUTATION_FAILED', 'Your card was <b>declined</b>'))
    const result = await call(client, 'flow_ui_event', uiEvent(instanceId, 'CONFIRM', [token]))
    expect(result.isError).toBe(true)
    expect(uiAnswerOf(result)).toMatchObject({
      snapshots: [{ instanceId, state: 'review' }],
      errors: [{ code: 'MUTATION_FAILED', instanceId, eventId: 'click-1' }],
    })
    expect(textOf(result)).toContain('Your card was &lt;b>declined')
  })

  test('brings the tokens of the Flows it opened', async () => {
    const { client, instanceId, token } = await openOrderInView()
    const adding = await call(client, 'flow_ui_event', uiEvent(instanceId, 'ADD_ITEM', [token]))
    const child = uiAnswerOf(adding).snapshots.find(({ intentId }) => intentId === 'menu.browse')
    const childId = child?.instanceId ?? ''
    const tokens = Object.values(viewTokensOf(adding))
    expect(tokens).toHaveLength(2)

    const chosen = await call(
      client,
      'flow_ui_event',
      uiEvent(childId, 'SELECT', tokens, { eventId: 'click-2', drink: 'mocha' }),
    )
    expect(uiAnswerOf(chosen).snapshots).toMatchObject([
      { instanceId: childId, status: 'dismissed' },
      { instanceId, state: 'review', props: { drinks: ['<b>latte</b>', 'mocha'] } },
    ])
  })

  test('a sync has the Flows the view shows and those below them, not the rest of the thread', async () => {
    const { client, instanceId, token } = await openOrderInView()
    await call(client, 'order_place', { drink: 'mocha' })
    await call(client, 'flow_ui_event', uiEvent(instanceId, 'ADD_ITEM', [token]))
    const result = await call(client, 'flow_ui_event', {
      viewTokens: [token],
      message: { type: 'sync' },
    })
    const { snapshots } = uiAnswerOf(result)
    expect(snapshots.map(({ intentId }) => intentId)).toEqual(['order.place', 'menu.browse'])
    expect(snapshots[1]?.parentInstanceId).toBe(instanceId)
    expect(Object.keys(viewTokensOf(result))).toHaveLength(2)

    const refused = await call(client, 'flow_ui_event', { message: { type: 'sync' } })
    expect(uiAnswerOf(refused).errors[0]?.code).toBe('PERMISSION_DENIED')
  })

  test('does not wait for what runs in another Flow, and neither does the model', async () => {
    const { client, instanceId, token, stock } = await openOrderInView()
    const gate = createGate()
    const check = vi.spyOn(stock, 'check').mockReturnValue(gate.opened)
    const changing = call(
      client,
      'flow_ui_event',
      uiEvent(instanceId, 'SET_QUANTITY', [token], { quantity: 3 }),
    )
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    const other = await call(client, 'order_place', { drink: 'mocha' })
    const { instanceId: otherId } = snapshotOf(other)
    const synced = await call(client, 'flow_ui_event', {
      viewTokens: Object.values(viewTokensOf(other)),
      message: { type: 'sync' },
    })
    expect(uiAnswerOf(synced).snapshots.map((snapshot) => snapshot.instanceId)).toEqual([otherId])
    const read = await call(client, 'flow_get', { instanceId: otherId })
    expect(snapshotOf(read).instanceId).toBe(otherId)

    gate.open()
    expect(uiAnswerOf(await changing).snapshots[0]?.props).toMatchObject({ quantity: 3 })
  })

  test('changes only what the view shows, and answers with how it is now', async () => {
    const { client, instanceId, token, charges } = await openOrderInView()
    const note = { instanceId, event: 'SET_NOTE', payload: { note: 'No sugar' } }
    await call(client, 'flow_send_event', note)
    const press = (eventId: string, seen: object, type = 'event') =>
      call(client, 'flow_ui_event', {
        viewTokens: [token],
        message: {
          type,
          eventId,
          instanceId,
          ...(type === 'event' && { event: { type: 'CONFIRM' } }),
          ...seen,
        },
      })
    for (const type of ['event', 'dismiss']) {
      // oxlint-disable-next-line no-await-in-loop
      const refused = uiAnswerOf(await press(`${type}-1`, { expectedRevision: 1 }, type))
      expect(refused.errors).toMatchObject([{ code: 'STATE_CONFLICT', instanceId }])
      expect(refused.snapshots).toMatchObject([
        { instanceId, state: 'review', revision: 2, context: { note: 'No sugar' } },
      ])
    }
    expect(charges).toEqual([])
    const paid = uiAnswerOf(await press('event-2', { expectedRevision: 2 }))
    expect(paid.errors ?? []).toEqual([])
    expect(paid.snapshots).toMatchObject([{ state: 'placed' }])
    expect(charges).toHaveLength(1)
  })

  test('can close a Flow and open the next one', async () => {
    const { client, instanceId, token } = await openOrderInView()
    const next = await call(client, 'flow_ui_event', {
      viewTokens: [token],
      message: { type: 'invoke', eventId: 'click-1', intentId: 'order.track' },
    })
    const [tracking] = uiAnswerOf(next).snapshots
    expect(tracking).toMatchObject({ intentId: 'order.track', state: 'watching' })
    expect(viewTokensOf(next)[tracking?.instanceId ?? '']).toBeTruthy()

    const closed = await call(client, 'flow_ui_event', {
      viewTokens: [token],
      message: { type: 'dismiss', eventId: 'click-2', instanceId },
    })
    expect(uiAnswerOf(closed).snapshots).toMatchObject([{ instanceId, status: 'dismissed' }])
    expect(viewTokensOf(closed)).toEqual({})
  })
})

describe('opening a Flow that opens another one at once', () => {
  const input = { order: 'A1' }

  test('waits for the user, because it can run a handler', async () => {
    const { registrations, refund } = createRefund()
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(() => {
      expect(refund).not.toHaveBeenCalled()
      return accept()
    })
    const client = await connectHttp(serveFlows(...registrations), { answer })
    const opened = await call(client, 'refund_run', input)
    expect(answer.mock.calls[0]?.[0].message).toBe(
      'Open Refund, with order number "A1"? This can change something as soon as it opens.',
    )
    expect(snapshotOf(opened)).toMatchObject({ state: 'refunded', props: input })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test.each<[string, ConnectOptions['answer'], string]>([
    ['the host cannot ask', undefined, 'this host cannot ask them'],
    ['the user says no', () => ({ action: 'decline' }), 'The user did not confirm this'],
    ['nobody answers', () => ({ action: 'cancel' }), 'closed without an answer'],
  ])('does nothing when %s', async (_, answer, reason) => {
    const { registrations, refund } = createRefund()
    const client = await connectHttp(serveFlows(...registrations), { answer })
    const result = await call(client, 'refund_run', input)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(textOf(result)).toContain(reason)
    expect(refund).not.toHaveBeenCalled()
  })

  test('opens in the thread that the anonymous user agreed to', async () => {
    const { registrations, refund } = createRefund()
    const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: registrations })
    const flows = createFlowServer({ registry })
    const mcp = createMcpServer({
      flows,
      name: 'shop',
      version: '1.0.0',
      resolveSession: () => ({}),
    })
    const client = await connectHttp(mcp, { answer: accept })
    const opened = await call(client, 'refund_run', input)
    const thread = /- thread: `(.+)`/.exec(textOf(opened))?.[1]
    const { instanceId } = snapshotOf(opened)
    const read = await call(client, 'flow_get', { instanceId, thread })
    expect(snapshotOf(read).state).toBe('refunded')
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test('asks nothing for input that is wrong, or when the host is trusted', async () => {
    const { registrations, refund } = createRefund()
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const client = await connectHttp(serveFlows(...registrations), { answer })
    const wrong = await call(client, 'refund_run', {})
    expect(wrong.structuredContent).toMatchObject({ code: 'INVALID_ENTITIES' })
    expect(refund).not.toHaveBeenCalled()

    const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: registrations })
    const trusting = createMcpServer({
      flows: createFlowServer({ registry }),
      name: 'shop',
      version: '1.0.0',
      resolveSession: () => ada,
      confirm: 'trust-host',
    })
    await call(await connectHttp(trusting, { answer }), 'refund_run', input)
    expect(refund).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()
  })

  test('asks nothing of a user who may not open it any more', async () => {
    const { registrations, refund } = createRefund({ roles: ['manager'] })
    const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: registrations })
    let session: Session = manager
    const mcp = createMcpServer({
      flows: createFlowServer({ registry }),
      name: 'shop',
      version: '1.0.0',
      resolveSession: () => session,
    })
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const client = await connectInMemory(mcp, { answer })
    session = ada
    const refused = await call(client, 'refund_run', input)
    expect(refused.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(textOf(refused)).not.toContain('confirm')
    expect(answer).not.toHaveBeenCalled()

    session = manager
    await call(client, 'refund_run', input)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test('is not called a tool that only reads', async () => {
    const { registrations } = createRefund()
    const client = await connectHttp(serveFlows(...registrations, createTracker()))
    const { tools } = await client.listTools()
    const hints = tools.map(({ name, annotations }) => [name, annotations])
    expect(hints).toContainEqual(['refund_run', { readOnlyHint: false, destructiveHint: true }])
    expect(hints).toContainEqual(['status_track', { readOnlyHint: true, destructiveHint: false }])
  })
})

describe('an event from the model', () => {
  test('is applied once the user confirms it', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { send, charges } = await openOrderForModel({ answer })
    const result = await send('CONFIRM')
    expect(result.isError).toBeUndefined()
    expect(flowSnapshotSchema.parse(result.structuredContent).state).toBe('placed')
    expect(charges).toHaveLength(1)
    expect(viewTokensOf(result)).toEqual({})

    expect(answer).toHaveBeenCalledTimes(1)
    const question = answer.mock.calls[0]?.[0]
    expect(question?.message).toBe(
      'Do "Confirm" in Place Order? It currently shows drinks ("<b>latte</b>"), quantity: 1.',
    )
    expect(question).toMatchObject({
      requestedSchema: { properties: { confirm: { type: 'boolean', title: 'Yes, go ahead' } } },
    })
  })

  test.each<[string, ElicitResult]>([
    ['declines', { action: 'decline' }],
    ['leaves the box empty', { action: 'accept', content: {} }],
    ['says no', { action: 'accept', content: { confirm: false } }],
  ])('changes nothing when the user %s', async (_what, response) => {
    const { send, charges } = await openOrderForModel({ answer: () => response })
    const result = await send('CONFIRM')
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({ state: 'review', revision: 1 })
    expect(textOf(result)).toContain('The user did not confirm "Confirm", so nothing changed.')
    expect(charges).toEqual([])
  })

  test('is not a no of the user when the host closed the question itself', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(() => ({ action: 'cancel' }))
    const { send, charges } = await openOrderForModel({ answer })
    const result = await send('CONFIRM')
    expect(answer).toHaveBeenCalledTimes(1)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(textOf(result)).toContain('Only the user can do this.')
    expect(textOf(result)).toContain('Ask them to use the Flow that is shown to them')
    expect(textOf(result)).not.toContain('did not confirm')
    expect(textOf(result)).toContain('State: `review`')
    expect(charges).toEqual([])
  })

  test('is not a no either where the user has no Flow before them', async () => {
    const { mcp, charges } = createShop({ view: undefined })
    const client = await connectHttp(mcp, { session: ada, answer: () => ({ action: 'cancel' }) })
    const { instanceId } = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
    const result = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(result.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(textOf(result)).toContain('closed without an answer, so nothing changed')
    expect(textOf(result)).not.toContain('did not confirm')
    expect(charges).toEqual([])
  })

  test('is refused where the host cannot ask the user', async () => {
    const { send, charges } = await openOrderForModel({})
    const result = await send('CONFIRM')
    expect(result.isError).toBe(true)
    expect(flowErrorPayloadSchema.parse(result.structuredContent).code).toBe('PERMISSION_DENIED')
    expect(textOf(result)).toContain('Ask them to use the Flow that is shown to them')
    expect(textOf(result)).toContain('State: `review`')
    expect(charges).toEqual([])
  })

  test('is refused on an older revision over HTTP, where the server cannot see what the host can', async () => {
    const { mcp, charges } = createShop({ view: undefined })
    const client = await connectHttp(mcp, { session: ada, answer: accept }, 'legacy')
    const { instanceId } = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
    const result = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(result.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(textOf(result)).toContain('Tell them to do it in the application itself.')
    expect(charges).toEqual([])
  })

  test('is confirmed on an older revision over a lasting connection', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { mcp, charges } = createShop({ resolveSession: () => ada })
    const client = await connectInMemory(mcp, { answer })
    const { instanceId } = snapshotOf(await call(client, 'order_place', { drink: 'latte' }))
    const result = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(snapshotOf(result).state).toBe('placed')
    expect(answer).toHaveBeenCalledTimes(1)
    expect(charges).toHaveLength(1)
  })

  test('needs no confirmation when the host is trusted', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { send, charges } = await openOrderForModel({ answer }, { confirm: 'trust-host' })
    expect(snapshotOf(await send('CONFIRM')).state).toBe('placed')
    expect(charges).toHaveLength(1)
    expect(answer).not.toHaveBeenCalled()
  })

  test('needs no confirmation in a Flow that is read-only', async () => {
    const { mcp } = createShop({ readOnlyFlows: ['order.track'] })
    const client = await connectHttp(mcp, { session: ada })
    const menu = snapshotOf(await call(client, 'menu_browse'))
    const selected = await call(client, 'flow_send_event', {
      instanceId: menu.instanceId,
      event: 'SELECT',
      payload: { drink: 'mocha' },
    })
    expect(snapshotOf(selected)).toMatchObject({ state: 'selected', output: { drink: 'mocha' } })

    const tracking = snapshotOf(await call(client, 'order_track'))
    const refreshed = await call(client, 'flow_send_event', {
      instanceId: tracking.instanceId,
      event: 'REFRESH',
    })
    expect(snapshotOf(refreshed).props).toEqual({ progress: 'ready' })
  })

  test('needs no confirmation when no handler runs, in a Flow that has some', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { send, charges } = await openOrderForModel({ answer })
    const noted = await send('SET_NOTE', { payload: { note: 'No sugar' } })
    expect(noted.isError).toBeUndefined()
    expect(snapshotOf(noted)).toMatchObject({ state: 'review', context: { note: 'No sugar' } })
    expect(answer).not.toHaveBeenCalled()

    await send('SET_QUANTITY', { payload: { quantity: 2 } })
    expect(answer).toHaveBeenCalledTimes(1)
    await send('CONFIRM')
    expect(answer).toHaveBeenCalledTimes(2)
    expect(charges).toHaveLength(1)
  })

  test('that runs no handler also goes through in a host that cannot ask', async () => {
    const { send } = await openOrderForModel({})
    const noted = await send('SET_NOTE', { payload: { note: 'No sugar' } })
    expect(snapshotOf(noted).context.note).toBe('No sugar')
    const refused = await send('SET_QUANTITY', { payload: { quantity: 2 } })
    expect(refused.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
  })

  test('that runs no handler is not applied to a Flow that changed since it was read', async () => {
    const gate = createGate()
    const { flows, stock } = createCoffeeShop()
    const send = vi.fn<FlowServer['send']>((input) => flows.send(input))
    const client = await createShop({ flows: { ...flows, send } }).connect({ session: ada })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    const { instanceId } = snapshotOf(opened)
    const check = vi.spyOn(stock, 'check').mockReturnValue(gate.opened)
    const tokens = Object.values(viewTokensOf(opened))
    const quantity = uiEvent(instanceId, 'SET_QUANTITY', tokens, { quantity: 3 })
    const changing = call(client, 'flow_ui_event', quantity)
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    const input = { instanceId, event: 'SET_NOTE', payload: { note: 'No sugar' } }
    const noting = call(client, 'flow_send_event', input)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    gate.open()
    await changing
    const result = await noting
    expect(result.structuredContent).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(textOf(result)).toContain('"quantity": 3')
    expect(textOf(result)).not.toContain('No sugar')
  })

  test('needs no confirmation in a Flow whose handlers are declared to only read', async () => {
    const reading = createStatus('status.read', true)
    const acting = createStatus('status.act')
    const client = await connectHttp(serveFlows(reading, acting))
    const { tools } = await client.listTools()
    expect(tools.map(({ name, annotations }) => [name, annotations?.readOnlyHint])).toEqual(
      expect.arrayContaining([
        ['status_read', true],
        ['status_act', false],
      ]),
    )

    const refresh = async (tool: string) => {
      const { instanceId } = snapshotOf(await call(client, tool))
      return call(client, 'flow_send_event', { instanceId, event: 'REFRESH' })
    }
    expect((await refresh('status_read')).isError).toBeUndefined()
    expect(reading.refresh).toHaveBeenCalledTimes(1)
    expect((await refresh('status_act')).structuredContent).toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(acting.refresh).not.toHaveBeenCalled()
  })

  test('needs no confirmation when only another event of a read-only Flow can start a child', async () => {
    const tracker = createTracker()
    // The handler that a child could reach
    const { registrations, refund } = createRefund()
    const client = await connectHttp(serveFlows(tracker, ...registrations))
    const { instanceId } = snapshotOf(await call(client, 'status_track'))
    const send = (event: string) => call(client, 'flow_send_event', { instanceId, event })
    expect((await send('REFRESH')).isError).toBeUndefined()
    expect(tracker.refresh).toHaveBeenCalledTimes(1)
    expect((await send('CHANGE')).structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(refund).not.toHaveBeenCalled()
  })

  test('is not applied when the user says no and it has no consequences any more', async () => {
    const events = { NEXT: null, SKIP: null }
    const tour = defineFlow({
      intentId: 'tour.take',
      meta: { title: 'Tour', description: 'Look around' },
      schema: z.object({}),
      events,
      internalEvents: { 'done.dismissed': null },
      machine: setup({
        types: {} as { events: EventUnion<typeof events> | { type: 'done.dismissed' } },
      }).createMachine({
        initial: 'first',
        states: {
          // Here it starts a Flow whose end runs the handler, and later it only turns the page
          first: { on: { NEXT: 'helped', SKIP: 'second' } },
          helped: {
            meta: { child: { intentId: 'tour.help' } },
            on: { 'done.dismissed': 'second' },
          },
          second: { on: { NEXT: 'third' } },
          third: {},
        },
      }),
    })
    const help = defineFlow({
      intentId: 'tour.help',
      meta: { title: 'Help', description: 'Get help' },
      schema: z.object({}),
      machine: setup({}).createMachine({ initial: 'open', states: { open: {} } }),
    })
    const mcp = serveFlows(
      {
        flow: tour,
        intent: defineIntent({ flow: tour, examples: ['Look around'] }),
        handlers: defineEventHandlers({ flow: tour, handlers: { 'done.dismissed': () => {} } }),
      },
      { flow: help, intent: defineIntent({ flow: help, examples: ['Help'] }) },
    )
    const forUser = await connectHttp(mcp)
    let instanceId = ''
    const client = await connectHttp(mcp, {
      answer: async () => {
        await call(forUser, 'flow_send_event', { instanceId, event: 'SKIP' })
        return { action: 'decline' }
      },
    })
    ;({ instanceId } = snapshotOf(await call(client, 'tour_take')))
    const declined = await call(client, 'flow_send_event', { instanceId, event: 'NEXT' })
    expect(textOf(declined)).toContain('The user did not confirm "Next", so nothing changed.')
    expect(snapshotOf(declined).state).toBe('second')

    // Asked for now, it needs no question
    const next = await call(client, 'flow_send_event', { instanceId, event: 'NEXT' })
    expect(snapshotOf(next).state).toBe('third')
  })

  test('needs one when the end of a child Flow runs a handler of its parent', async () => {
    const { client, instanceId, token } = await openOrderInView()
    const adding = await call(client, 'flow_ui_event', uiEvent(instanceId, 'ADD_ITEM', [token]))
    const child = uiAnswerOf(adding).snapshots.find(({ intentId }) => intentId === 'menu.browse')
    const chosen = await call(client, 'flow_send_event', {
      instanceId: child?.instanceId,
      event: 'SELECT',
      payload: { drink: 'mocha' },
    })
    expect(chosen.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    const order = snapshotOf(await call(client, 'flow_get', { instanceId }))
    expect(order).toMatchObject({ state: 'choosing', props: { drinks: ['<b>latte</b>'] } })
  })

  test('needs one in a read-only Flow whose parent acts on how it ends', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { client, instanceId, send } = await openOrderForModel({ answer })
    const adding = await send('ADD_ITEM')
    expect(textOf(adding)).toContain('## Menu')
    const childId = /- instanceId: `(.+)`/.exec(textOf(adding).split('## Menu')[1] ?? '')?.[1]

    // The model finds the child again through its parent
    const read = await call(client, 'flow_get', { instanceId })
    expect(snapshotOf(read).instanceId).toBe(instanceId)
    expect(textOf(read)).toContain(childId)

    const chosen = await call(client, 'flow_send_event', {
      instanceId: childId,
      event: 'SELECT',
      payload: { drink: 'mocha' },
    })
    expect(answer).toHaveBeenCalledTimes(2)
    expect(textOf(chosen)).toContain('State: `review`')
    const after = snapshotOf(await call(client, 'flow_get', { instanceId }))
    expect(after.props).toMatchObject({ drinks: ['<b>latte</b>', 'mocha'] })
  })

  test('is not put to the user when the Flow would refuse it', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { send } = await openOrderForModel({ answer })
    const unknown = await send('SUCCESS', { payload: { orderId: 'free' } })
    expect(unknown.structuredContent).toMatchObject({ code: 'INVALID_EVENT' })
    expect(textOf(unknown)).toContain('- `CONFIRM`')
    const incomplete = await send('SET_NOTE')
    expect(incomplete.structuredContent).toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(textOf(incomplete)).toContain('- note: ')
    expect(answer).not.toHaveBeenCalled()

    await send('CONFIRM')
    const late = await send('CONFIRM')
    expect(late.structuredContent).toMatchObject({ code: 'INVALID_TRANSITION' })
    expect(answer).toHaveBeenCalledTimes(1)
  })

  test('is not applied when the Flow changed while the user was asked', async () => {
    const { client, instanceId, charges, connect } = await openOrderForModel({
      answer: async () => {
        const opened = await connect({ session: ada, answer: accept })
        const input = { instanceId, event: 'SET_NOTE', payload: { note: 'No sugar' } }
        await call(opened, 'flow_send_event', input)
        return accept()
      },
    })
    const result = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    expect(result.structuredContent).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(charges).toEqual([])
  })

  test('is not applied to what a handler that was still at work made of the Flow', async () => {
    const gate = createGate()
    const { mcp, stock, charges } = createShop()
    const inView = await connectHttp(mcp, { session: ada })
    const opened = await call(inView, 'order_place', { drink: 'latte', quantity: 1 })
    const { instanceId } = snapshotOf(opened)
    const check = vi.spyOn(stock, 'check').mockReturnValue(gate.opened)
    const changing = call(
      inView,
      'flow_ui_event',
      uiEvent(instanceId, 'SET_QUANTITY', Object.values(viewTokensOf(opened)), { quantity: 100 }),
    )
    await vi.waitFor(() => expect(check).toHaveBeenCalled())
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(() => {
      // The handler ends while the event the user agreed to waits for its turn
      setTimeout(gate.open, 50)
      return accept()
    })
    const forModel = await connectHttp(mcp, { session: ada, answer })
    const result = await call(forModel, 'flow_send_event', { instanceId, event: 'CONFIRM' })
    await changing
    expect(answer.mock.calls[0]?.[0].message).toContain('quantity: 1.')
    expect(result.structuredContent).toMatchObject({ code: 'STATE_CONFLICT' })
    expect(textOf(result)).toContain('"quantity": 100')
    expect(charges).toEqual([])
  })

  test('is a new one each time, whatever id the model gives it', async () => {
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const { send, charges, failures } = await openOrderForModel({ answer })
    await send('SET_NOTE', { payload: { note: 'No sugar' }, eventId: '1' })
    failures.push(new FlowError('MUTATION_FAILED', 'Your card was declined'))
    const failed = await send('CONFIRM', { eventId: '1' })
    expect(failed.structuredContent).toMatchObject({ code: 'MUTATION_FAILED' })
    expect(snapshotOf(await send('CONFIRM', { eventId: '1' })).state).toBe('placed')
    // The note runs no handler, so only the two payments are asked about
    expect(answer).toHaveBeenCalledTimes(2)
    expect(charges).toHaveLength(1)
  })

  test('is refused when it has more in it than the user can be shown', async () => {
    const events = { TAG: z.object({ tags: z.array(z.string()) }) }
    const flow = defineFlow({
      intentId: 'photo.tag',
      meta: { title: 'Tag Photo', description: 'Tag a photo' },
      schema: z.object({}),
      events,
      machine: setup({ types: {} as { events: EventUnion<typeof events> } }).createMachine({
        initial: 'open',
        states: { open: { on: { TAG: 'tagged' } }, tagged: { type: 'final' } },
      }),
    })
    const tag = vi.fn<() => void>()
    const registry = createRegistry({
      name: 'photos',
      version: '1.0.0',
      flows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Tag it'] }),
          handlers: defineEventHandlers({ flow, handlers: { TAG: tag } }),
        },
      ],
    })
    const mcp = createMcpServer({
      flows: createFlowServer({ registry }),
      name: 'photos',
      version: '1.0.0',
      resolveSession: () => ada,
    })
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const client = await connectHttp(mcp, { answer })
    const { instanceId } = snapshotOf(await call(client, 'photo_tag'))
    const send = (count: number) =>
      call(client, 'flow_send_event', {
        instanceId,
        event: 'TAG',
        payload: { tags: Array.from({ length: count }, (_, index) => `tag ${index}`) },
      })
    expect((await send(1000)).structuredContent).toMatchObject({ code: 'INVALID_PAYLOAD' })
    expect(answer).not.toHaveBeenCalled()
    expect(tag).not.toHaveBeenCalled()
    expect(snapshotOf(await send(2)).state).toBe('tagged')
  })

  test('reports a handler that failed, with the state the Flow went back to', async () => {
    const { send, failures } = await openOrderForModel({}, { confirm: 'trust-host' })
    failures.push(new Error('the payment provider password is hunter2'))
    const result = await send('CONFIRM')
    expect(result.structuredContent).toMatchObject({ code: 'MUTATION_FAILED' })
    expect(textOf(result)).toContain('Place Order did not work. Please try again.')
    expect(textOf(result)).toContain('State: `review`')
    expect(JSON.stringify(result)).not.toContain('hunter2')
  })
})

describe('an answer to a confirmation', () => {
  test('that comes twice is applied once', async () => {
    const { send, requestState, inputResponses, charges } = await askByHand()
    const first = await send({ requestState, inputResponses })
    expect(first.result?.structuredContent).toMatchObject({ state: 'placed' })
    const second = await send({ requestState, inputResponses })
    expect(second.result?.structuredContent).toEqual(first.result?.structuredContent)
    expect(charges).toHaveLength(1)
  })

  test('to no question, or to another one, is refused', async () => {
    const { send, requestState, inputResponses, charges } = await askByHand()
    const refused = [
      await send({ inputResponses }),
      await send({ inputResponses, requestState: `${requestState}x` }),
      await send({ inputResponses, requestState }, 'ADD_ITEM'),
    ]
    for (const { result } of refused) {
      expect(result?.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    }
    const { result } = await send({ inputResponses, requestState }, 'CONFIRM', grace)
    expect(result?.structuredContent).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
    expect(charges).toEqual([])
  })

  test('about opening a Flow that comes twice opens one, in the thread of the question', async () => {
    const { registrations, refund } = createRefund()
    const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: registrations })
    // Each call of an anonymous user would start in a thread of its own
    const mcp = createMcpServer({
      flows: createFlowServer({ registry }),
      name: 'shop',
      version: '1.0.0',
      resolveSession: () => ({}),
    })
    const speak = speakByHand(mcp)
    const opening = { name: 'refund_run', input: { order: 'A1' } }
    const params = await askAndAccept(speak, opening)
    const first = await speak({ ...opening, params })
    const second = await speak({ ...opening, params })
    const { instanceId } = first.result!.structuredContent as FlowSnapshot
    expect(second.result?.structuredContent).toMatchObject({ instanceId, state: 'refunded' })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test('about opening a Flow is refused in another thread, for another user and for other input', async () => {
    const { registrations, refund } = createRefund()
    const registry = createRegistry({ name: 'shop', version: '1.0.0', flows: registrations })
    const mcp = createMcpServer({
      flows: createFlowServer({ registry }),
      name: 'shop',
      version: '1.0.0',
      resolveSession: sessionFromToken,
      resolveThread: threadFromToken,
    })
    const speak = speakByHand(mcp)
    const opening = { name: 'refund_run', input: { order: 'A1' }, thread: 'tab-1' }
    const params = await askAndAccept(speak, opening)
    const others: HandMadeCall[] = [
      { ...opening, thread: 'tab-2' },
      { ...opening, thread: undefined },
      { ...opening, thread: undefined, session: grace },
      { ...opening, thread: undefined, session: {} },
      { ...opening, input: { order: 'B2' } },
    ]
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- one caller after the other
      const { result } = await speak({ ...other, params })
      expect(result?.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    }
    expect(refund).not.toHaveBeenCalled()
    await speak({ ...opening, params })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test('that takes more than ten minutes is refused', async () => {
    const { send, requestState, inputResponses, charges } = await askByHand()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000)
    const { result } = await send({ requestState, inputResponses })
    expect(result?.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(charges).toEqual([])
  })
})

describe('sessions', () => {
  test('are resolved once for an HTTP request, and for each call on a lasting connection', async () => {
    const resolveSession = vi.fn<McpServerOptions['resolveSession']>(() => ada)
    const { mcp } = createShop({ resolveSession })
    const clients = [await connectHttp(mcp), await connectHttp(mcp, {}, 'legacy')]
    for (const client of clients) {
      resolveSession.mockClear()
      // oxlint-disable-next-line no-await-in-loop -- the calls are counted one by one
      await call(client, 'order_track')
      expect(resolveSession).toHaveBeenCalledTimes(1)
      expect(resolveSession).toHaveBeenCalledWith({
        authInfo: expect.objectContaining({ clientId: 'host' }),
        request: expect.any(Request),
      })
    }

    const lasting = await connectInMemory(mcp)
    resolveSession.mockClear()
    await call(lasting, 'order_track')
    await call(lasting, 'order_track')
    expect(resolveSession).toHaveBeenCalledTimes(2)
  })

  test('a result that is too long for a host is sent, and reported', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const { send } = await openOrderForModel({}, { confirm: 'trust-host', onError })
    const short = await send('SET_NOTE', { payload: { note: 'No sugar' } })
    expect(short.isError).toBeUndefined()
    expect(onError).not.toHaveBeenCalled()
    const note = 'x'.repeat(160_000)
    expect(snapshotOf(await send('SET_NOTE', { payload: { note } })).context.note).toBe(note)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0].cause).toMatchObject({
      message: expect.stringMatching(/^Flow "order\.place": the tool result has \d+ characters/),
    })
  })

  test('what breaks in a tool is reported, and hidden from the model', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const store = createMemoryStore()
    const mcp = createMcpServer({
      flows: createCoffeeShop({ store }).flows,
      name: 'shop',
      version: '1.0.0',
      resolveSession: () => ada,
      onError,
    })
    vi.spyOn(store, 'get').mockRejectedValue(new Error('redis://user:hunter2@cache is down'))
    const result = await call(await connectHttp(mcp), 'flow_get', { instanceId: 'x' })
    expect(result).toMatchObject({ isError: true, structuredContent: { code: 'INTERNAL_ERROR' } })
    expect(JSON.stringify(result)).not.toContain('hunter2')
    expect(onError).toHaveBeenCalledWith(expect.any(FlowError))
  })
})

test('the extension that hosts declare is the one the view is made for', () => {
  expect(EXTENSION_ID).toBe('io.modelcontextprotocol/ui')
})
