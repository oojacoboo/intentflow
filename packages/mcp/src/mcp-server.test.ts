import {
  FlowError,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  type Session,
} from '@intentflow/core'
import { REPLACES_OVER_MCP, type FlowRegistry } from '@intentflow/core/runtime'
import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
  RESOURCE_URI_META_KEY,
} from '@modelcontextprotocol/ext-apps/server'
import { describe, expect, test, vi } from 'vitest'
import { ada, createCoffeeShop, grace, manager, viewHtml } from './coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  connectInMemory,
  sessionFromToken,
  snapshotOf,
  textOf,
  viewOf,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import { createEmpty, createRefund, createStatus, serveFlows } from './flows.test.fixture.ts'
import type { McpServerOptions } from './index.ts'
import { accept, createShop, speakByHand, yesTo } from './shop.test.fixture.ts'

const shownToUser =
  'If your host shows Flows, the user sees this one and acts on it there. You learn of that only from what the screen reports. Otherwise tell the user what it shows and what they can do.'
const notShownToUser =
  'The user does not see this. Tell them what it shows and what they can do, and send what they choose with `flow_send_event`.'

async function findSendEvent(options?: Partial<McpServerOptions>) {
  const { tools } = await (await createShop(options).connect()).listTools()
  return tools.find(({ name }) => name === 'flow_send_event')
}

describe('the server', () => {
  test('says how to work with Flows, in words of its own', async () => {
    const instructions = (await createShop().connect()).getInstructions()
    expect(instructions).toBe(
      `The tools of Coffee Shop open Flows: small screens for one task, such as an order. A result names the instanceId of its Flow, its state, and the events the user can send. Opening a Flow does not finish the task. Never say that something was done before the state of the Flow says so.

Before you open one, compare what the user asked for, part by part, with what the tool takes and what its description says. When every part has its place, open it at once. When a part has none, do not leave it out silently: work out what the user most likely wants it for, say that it is not offered, and offer the closest things that are. A result with NEEDS_CLARIFICATION means that nothing was opened and that the user has to be asked first.

The user can change a Flow on the screen without a word to you. Read what the screen last reported before you say how it stands or change it. To change it, call its tool again with the whole input as it should be now, and name the old one in "replaces". What the user chose on the screen is lost unless you give it again, in the input or as an event of flow_send_event. To do something in it for the user, call flow_send_event with the same input and the events in order. When the screen has reported that something is done, do not do it again.`,
    )
    // Claude Code cuts them there
    expect(instructions?.length).toBeLessThan(4096)
  })
})

describe('the tool list', () => {
  test('the tools are those that the caller may use', async () => {
    const { connect } = createShop()
    const listFor = async (session: Session) =>
      (await (await connect({ session })).listTools()).tools
    const shared = ['flow_send_event', 'flow_ui_run']
    const names = (tools: Awaited<ReturnType<typeof listFor>>) => tools.map(({ name }) => name)
    const everyone = await listFor({})
    expect(names(everyone)).toEqual(['order_place', 'menu_browse', 'order_track', ...shared])
    const managers = await listFor(manager)
    const flows = ['order_place', 'menu_browse', 'order_track', 'order_refund']
    expect(names(managers)).toEqual([...flows, ...shared])
    // The same goes for the Flows that it can send events in
    expect(managers.find(({ name }) => name === 'flow_send_event')).toMatchObject({
      inputSchema: { properties: { tool: { enum: flows } } },
    })
    expect(JSON.stringify(everyone)).not.toContain('order_refund')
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
          replaces: { type: 'string', description: REPLACES_OVER_MCP },
        },
        required: ['unmatched', 'drink', 'confidence'],
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      _meta: { ui: { visibility: ['model'], resourceUri: expect.any(String) } },
    })
    const fields = Object.keys(order?.inputSchema.properties ?? {})
    expect(fields).toEqual(['unmatched', 'drink', 'quantity', 'replaces', 'confidence'])

    const { _meta: links } = order ?? {}
    const uri = String(links?.[RESOURCE_URI_META_KEY])
    expect(uri).toMatch(/^ui:\/\/coffee-shop\/flow-[\da-f]{16}\.html$/)
    const { contents } = await client.readResource({ uri })
    expect(contents).toEqual([
      { uri, mimeType: RESOURCE_MIME_TYPE, text: viewHtml, _meta: { ui: {} } },
    ])
  })

  test('says of flow_send_event what it takes, and that the user is asked', async () => {
    const tool = await findSendEvent()
    const description =
      'Opens a Flow and does something in it for the user, such as confirming an order they have agreed to. Give the tool and the whole input as for opening it, and the events in order. The result of an earlier call lists what is possible. Name the Flow that is shown now in "replaces". If the screen has reported that it is done, do not do it again.'
    expect(tool?.description).toBe(
      `${description} The user is asked before anything that cannot be taken back.`,
    )
    expect(tool?.inputSchema).toMatchObject({
      properties: {
        input: { type: 'object' },
        events: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: { properties: { event: { type: 'string' }, payload: { type: 'object' } } },
        },
        replaces: { description: REPLACES_OVER_MCP },
      },
      required: ['unmatched', 'tool', 'input', 'events', 'confidence'],
    })
    // Its result is a Flow too
    expect(tool).toMatchObject({
      _meta: { ui: { visibility: ['model'], resourceUri: expect.any(String) } },
    })
    expect((await findSendEvent({ confirm: 'trust-host' }))?.description).toBe(description)
  })

  test('tells which tools only read', async () => {
    const { mcp } = createShop({ readOnlyFlows: ['order.track'] })
    const { tools } = await (await connectHttp(mcp)).listTools()
    const reading = tools.filter(({ annotations }) => annotations?.readOnlyHint)
    expect(reading.map(({ name }) => name)).toEqual(['menu_browse', 'order_track'])
    const changing = tools.filter(({ annotations }) => annotations?.destructiveHint)
    expect(changing.map(({ name }) => name)).toEqual(['flow_send_event', 'flow_ui_run'])

    const { registrations } = createRefund()
    const declared = serveFlows([...registrations, createStatus('status.read', true)])
    const { tools: others } = await (await connectHttp(declared)).listTools()
    const hints = others.map(({ name, annotations }) => [name, annotations])
    // It can run a handler as soon as it opens
    expect(hints).toContainEqual(['refund_run', { readOnlyHint: false, destructiveHint: true }])
    expect(hints).toContainEqual(['status_read', { readOnlyHint: true, destructiveHint: false }])
  })

  test('flow_ui_run is not offered to the model, and the others not to the view', async () => {
    const { tools } = await (await createShop().connect()).listTools()
    const visibility = tools.map(({ name, _meta }) => [
      name,
      (_meta?.ui as { visibility: string[] } | undefined)?.visibility,
    ])
    expect(Object.fromEntries(visibility)).toEqual({
      order_place: ['model'],
      menu_browse: ['model'],
      order_track: ['model'],
      flow_send_event: ['model'],
      flow_ui_run: ['app'],
    })
  })

  test('passes on what the view asks of the host', async () => {
    const csp = { resourceDomains: ['https://images.example.com'] }
    const view = { html: viewHtml, csp, prefersBorder: true }
    const client = await createShop({ view }).connect()
    const { resources } = await client.listResources()
    const { contents } = await client.readResource({ uri: resources[0]?.uri ?? '' })
    expect(contents).toMatchObject([{ _meta: { ui: { csp, prefersBorder: true } } }])
  })

  test('without a view has no view tool, resource or token', async () => {
    const client = await createShop({ view: undefined }).connect()
    const { tools } = await client.listTools()
    expect(tools.map(({ name }) => name)).not.toContain('flow_ui_run')
    expect(tools[0]).toMatchObject({ _meta: { ui: { visibility: ['model'] } } })
    expect(JSON.stringify(tools)).not.toContain('resourceUri')
    const result = await call(client, 'order_place', { drink: 'latte' })
    expect(viewOf(result)).toBeUndefined()
    expect(textOf(result).endsWith(`\n\n${notShownToUser}`)).toBe(true)
  })

  test('without a Flow for the caller has nothing to send events in', async () => {
    const mcp = serveFlows([createEmpty('shop.close', { roles: ['manager'] })])
    const client = await connectHttp(async (context) => {
      const server = await mcp(context)
      server.registerTool('hours', {}, () => ({ content: [] }))
      return server
    })
    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(['hours'])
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
    const uris = resources.map(({ uri }) => uri)
    expect(uris).toEqual([expect.stringMatching(/^ui:/), 'menu://current'])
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

const serve = (intentId: string, options?: Partial<McpServerOptions>) =>
  serveFlows([createEmpty(intentId)], options)

describe('options that cannot be served', () => {
  test.each(['flow.send_event', 'flow.send.event', 'flow.ui_run'])(
    'the intentId %s takes the name of a tool of the server',
    (intentId) => {
      expect(() => serve(intentId)).toThrow(/is reserved for the MCP server/)
    },
  )

  test('an unknown read-only Flow, a secret that is too short, and limits that are none', () => {
    expect(() => serve('shop.open', { readOnlyFlows: ['shop.opne'] })).toThrow(
      'Flow "shop.opne": readOnlyFlows: is not registered',
    )
    expect(() => serve('shop.open', { secret: 'short' })).toThrow('at least 32 bytes')
    expect(() => serve('shop.open', { minimumConfidence: 50 })).toThrow(RangeError)
    expect(() => serve('shop.open', { handlerTimeoutMs: -1 })).toThrow(RangeError)
    expect(() => serve('shop.open')).not.toThrow()
  })

  test('are refused with the first caller when a function makes the registry', async () => {
    const { registry } = createCoffeeShop()
    const unknown = createShop({ registry: () => registry, readOnlyFlows: ['shop.opne'] })
    await expect(unknown.mcp()).rejects.toThrow('readOnlyFlows: is not registered')
  })

  test.each([null, '', 'User', 'always', true])(
    'a confirm option of %j, which must not pass for trust in the host',
    (confirm) => {
      expect(() => serve('shop.open', { confirm: confirm as never })).toThrow(RangeError)
    },
  )
})

describe('opening a Flow', () => {
  test('returns the snapshot, a text for the model, and what the view needs', async () => {
    const client = await createShop().connect({ session: ada })
    const result = await call(client, 'order_place', { drink: 'latte', quantity: 2 })
    expect(result.isError).toBeUndefined()

    const snapshot = flowSnapshotSchema.parse(result.structuredContent)
    const { instanceId } = snapshot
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
    expect(text).toContain(`- instanceId: \`${instanceId}\``)
    expect(text).toContain('- `CONFIRM`')
    expect(text).toMatch(/- `SET_NOTE` with the payload `\{.*"note".*\}`/)
    expect(text).toContain('"quantity": 2')
    expect(text.endsWith(`\n\n${shownToUser}`)).toBe(true)
    // Props can hold markup; the text for the model does not
    expect(text).not.toContain('<')

    const view = viewOf(result)
    expect(view).toEqual({
      token: expect.any(String),
      records: [expect.objectContaining({ instanceId, displayMode: 'inline', answered: {} })],
      handles: {
        'order.place': ['CONFIRM', 'SET_QUANTITY', 'done.selected'],
        'menu.browse': [],
        'order.track': ['REFRESH'],
      },
      readOnly: ['menu.browse'],
      server: 'Coffee Shop',
    })
    // The model reads these two
    const forModel = JSON.stringify([result.content, result.structuredContent])
    expect(forModel).not.toContain(view?.token)
  })

  test('hands on what it replaces and the conversation, and leaves both out otherwise', async () => {
    const client = await createShop().connect({ session: ada })
    const input = { drink: 'latte', replaces: 'flow-1' }
    const result = await call(client, 'order_place', input, { 'openai/session': 'chat-1' })
    // Nobody here holds the other Flow, so nobody can tell whether there is one
    expect(result.isError).toBeUndefined()
    expect(viewOf(result)).toMatchObject({ replaces: 'flow-1', session: 'chat-1' })
    const alone = viewOf(await call(client, 'order_place', { drink: 'latte' }))
    expect(alone).not.toHaveProperty('replaces')
    expect(alone).not.toHaveProperty('session')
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
  ])('%s gets nothing for a view', async (_where, connect) => {
    const { mcp } = createShop({ resolveSession: () => ada })
    const client = await connect(mcp, { showsViews: false })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(viewOf(opened)).toBeUndefined()
    expect(textOf(opened).endsWith(`\n\n${notShownToUser}`)).toBe(true)
  })

  test('still gets it on an older revision over HTTP, where the server cannot see it', async () => {
    const { mcp } = createShop()
    const client = await connectHttp(mcp, { session: ada, showsViews: false }, 'legacy')
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(viewOf(opened)?.token).toEqual(expect.any(String))
    expect(textOf(opened).endsWith(`\n\n${shownToUser}`)).toBe(true)
  })
})

const notSeen =
  'It could not be seen whether this went through. Do not send it again. Tell the user to check it in the application first.'

describe('opening a Flow that opens another one at once', () => {
  const input = { order: 'A1' }

  test('waits for the user, because it can run a handler', async () => {
    const { registrations, refund } = createRefund()
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(() => {
      expect(refund).not.toHaveBeenCalled()
      return accept()
    })
    const client = await connectHttp(serveFlows(registrations), { answer })
    const opened = await call(client, 'refund_run', input)
    expect(answer.mock.calls[0]?.[0].message).toBe(
      // The amount is the default, which the model did not say
      'Open Refund, with order number "A1", amount 500? This can change something as soon as it opens.',
    )
    expect(snapshotOf(opened)).toMatchObject({ state: 'refunded', props: input })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test.each<[string, ConnectOptions['answer'], string]>([
    [
      'the host cannot ask',
      undefined,
      'Only the user can open this, because it can change something as soon as it opens, and this host cannot ask them to confirm it. Tell them to do it in the application itself.',
    ],
    [
      'the user says no',
      () => ({ action: 'decline' }),
      'The user did not confirm this, so nothing was opened. Do not call it again unless they ask for it.',
    ],
    [
      'nobody answers',
      () => ({ action: 'cancel' }),
      'Only the user can open this, and the question to them was closed without an answer, so nothing was opened. Tell them that it still needs their yes, and do not call it again unless they ask for it.',
    ],
  ])('does nothing when %s', async (_, answer, message) => {
    const { registrations, refund } = createRefund()
    const client = await connectHttp(serveFlows(registrations), { answer })
    const result = await call(client, 'refund_run', input)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({ code: 'PERMISSION_DENIED', message })
    expect(textOf(result)).toBe(`**${message}** (PERMISSION_DENIED)`)
    expect(refund).not.toHaveBeenCalled()
  })

  test('is treated as a host that cannot ask when the question does not fit', async () => {
    const { registrations, refund } = createRefund()
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const client = await connectHttp(serveFlows(registrations), { answer })
    const result = await call(client, 'refund_run', { order: 'A'.repeat(4000) })
    expect(textOf(result)).toContain('this host cannot ask them to confirm it')
    expect(answer).not.toHaveBeenCalled()
    expect(refund).not.toHaveBeenCalled()
  })

  test('asks nothing for input that is wrong, or when the host is trusted', async () => {
    const { registrations, refund } = createRefund()
    const answer = vi.fn<NonNullable<ConnectOptions['answer']>>(accept)
    const client = await connectHttp(serveFlows(registrations), { answer })
    const wrong = await call(client, 'refund_run', {})
    expect(wrong.structuredContent).toMatchObject({ code: 'INVALID_ENTITIES' })
    expect(refund).not.toHaveBeenCalled()

    const trusting = serveFlows(registrations, { confirm: 'trust-host' })
    await call(await connectHttp(trusting, { answer }), 'refund_run', input)
    expect(refund).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()
  })

  test('with trust-host one that is sent twice has one key', async () => {
    const { registrations, refund } = createRefund()
    const client = await connectHttp(serveFlows(registrations, { confirm: 'trust-host' }))
    await call(client, 'refund_run', { ...input, replaces: 'flow-1' })
    await call(client, 'refund_run', { ...input, replaces: 'flow-1' })
    await call(client, 'refund_run', { ...input, replaces: 'flow-2' })
    const keys = refund.mock.calls.map(([key]) => key)
    expect(keys[1]).toBe(keys[0])
    expect(keys[2]).not.toBe(keys[0])
  })

  test('has the model send it to the application when its handler gave no answer', async () => {
    const { registrations, refund } = createRefund()
    refund.mockRejectedValueOnce(new Error('No route to the API'))
    const onError = vi.fn<(error: FlowError) => void>()
    const client = await connectHttp(serveFlows(registrations, { confirm: 'trust-host', onError }))
    const result = await call(client, 'refund_run', input)
    expect(refund).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'MUTATION_FAILED', message: notSeen },
    })
    expect(onError).toHaveBeenCalledTimes(1)
  })

  test('asks nothing of a user who may not open it any more', async () => {
    const { registrations, refund } = createRefund({ roles: ['manager'] })
    let session: Session = manager
    const mcp = serveFlows(registrations, { resolveSession: () => session })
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

  test('has one key for a yes that arrives twice, and takes it for no other input', async () => {
    const { registrations, refund } = createRefund()
    const speak = speakByHand(serveFlows(registrations, { resolveSession: sessionFromToken }))
    const params = yesTo(await speak({ name: 'refund_run', input }))
    await speak({ name: 'refund_run', input, params })
    await speak({ name: 'refund_run', input, params })
    const [first, second] = refund.mock.calls
    expect(first).toBeDefined()
    expect(second).toEqual(first)

    const other = await speak({ name: 'refund_run', input: { order: 'A2' }, params })
    expect(other.structuredContent).toMatchObject({
      code: 'PERMISSION_DENIED',
      message: 'The confirmation is not valid any more.',
    })
    const thief = await speak({ name: 'refund_run', input, params, session: grace })
    expect(thief.structuredContent?.code).toBe('PERMISSION_DENIED')
    expect(refund).toHaveBeenCalledTimes(2)
  })
})

describe('the caller', () => {
  test('is resolved once for an HTTP request, and for each call on a lasting connection', async () => {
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

  test('every call makes its own registry and leaves nothing behind', async () => {
    const made: ReturnType<typeof createCoffeeShop>[] = []
    const makeRegistry = vi.fn<(caller: object) => FlowRegistry>(() => {
      const shop = createCoffeeShop()
      made.push(shop)
      return shop.registry
    })
    const { mcp } = createShop({ registry: makeRegistry, confirm: 'trust-host' })
    const client = await connectHttp(mcp, { session: ada })
    makeRegistry.mockClear()
    made.length = 0
    const input = { drink: 'latte' }
    const event = { tool: 'order_place', input, events: [{ event: 'CONFIRM' }] }
    const first = await call(client, 'flow_send_event', event)
    const second = await call(client, 'flow_send_event', event)
    expect(makeRegistry).toHaveBeenCalledTimes(2)
    expect(makeRegistry).toHaveBeenCalledWith({
      authInfo: expect.objectContaining({ extra: { session: ada } }),
      request: expect.any(Request),
    })
    expect(made.map(({ charges }) => charges.length)).toEqual([1, 1])
    // Each was built from its own call, and has only itself in the result
    expect(snapshotOf(second).instanceId).not.toBe(snapshotOf(first).instanceId)
    expect(textOf(second).match(/## Place Order/g)).toHaveLength(1)
  })
})

describe('faults', () => {
  test('a result that is too long for a host is sent, and reported', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const client = await createShop({ onError }).connect({ session: ada })
    const note = async (text: string) =>
      snapshotOf(
        await call(client, 'flow_send_event', {
          tool: 'order_place',
          input: { drink: 'latte' },
          events: [{ event: 'SET_NOTE', payload: { note: text } }],
        }),
      ).context.note
    expect(await note('No sugar')).toBe('No sugar')
    expect(onError).not.toHaveBeenCalled()
    const long = 'x'.repeat(160_000)
    expect(await note(long)).toBe(long)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0].cause).toMatchObject({
      message: expect.stringMatching(/^Flow "order\.place": the tool result has \d+ characters/),
    })
  })

  test('what breaks in a tool is reported once, and hidden from the model', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const { connect, failures } = createShop({ confirm: 'trust-host', onError })
    failures.push(new Error('postgres://user:hunter2@db is down'))
    const client = await connect({ session: ada, showsViews: false })
    const result = await call(client, 'flow_send_event', {
      tool: 'order_place',
      input: { drink: 'latte' },
      events: [{ event: 'CONFIRM' }],
    })
    expect(result).toMatchObject({ isError: true, structuredContent: { code: 'MUTATION_FAILED' } })
    expect(JSON.stringify(result)).not.toContain('hunter2')
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(expect.any(FlowError))
  })

  test('a session that cannot be resolved is a tool error, and reported', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const resolveSession = vi.fn<() => Session>(() => ada)
    const { mcp } = createShop({ resolveSession, onError })
    const client = await connectInMemory(mcp)
    resolveSession.mockImplementation(() => {
      throw new Error('redis://user:hunter2@cache is down')
    })
    const opened = await call(client, 'order_place', { drink: 'latte' })
    expect(opened).toMatchObject({ isError: true, structuredContent: { code: 'INTERNAL_ERROR' } })
    const run = await call(client, 'flow_ui_run', {})
    expect(run.isError).toBeUndefined()
    expect(run.structuredContent).toMatchObject({ error: { code: 'INTERNAL_ERROR' } })
    expect(JSON.stringify([opened, run])).not.toContain('hunter2')
    expect(onError).toHaveBeenCalledTimes(2)
  })
})

test('the extension that hosts declare is the one the view is made for', () => {
  expect(EXTENSION_ID).toBe('io.modelcontextprotocol/ui')
})
