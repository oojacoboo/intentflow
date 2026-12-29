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
import { McpServer, type RegisteredTool } from '@modelcontextprotocol/server'
import { describe, expect, test, vi } from 'vitest'
import { ada, createCoffeeShop, grace, manager, viewHtml } from './coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  connectInMemory,
  errorOf,
  sessionFromToken,
  snapshotOf,
  textOf,
  viewOf,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import { createEmpty, createRefund, createStatus, serveFlows } from './flows.test.fixture.ts'
import type { McpServerOptions } from './index.ts'
import { accept, createShop, speakByHand, yesTo } from './shop.test.fixture.ts'

const howToChange =
  'When the user asks for a change, call `order_place` again with the whole input as it should be now, and this instanceId in "replaces". For what that input has no field for, send the event with `flow_send_event`. What they do on a card you learn only from what it reports, so it can be further along than this.'
const oneLine =
  'Under the card, your whole text is one short line, twelve words at most, that tells the user what to do next there, or what came of it when nothing is left to do. It repeats nothing that is shown, asks nothing and offers nothing.'
const userTerms =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text. They do not know it as a card, a Flow or a tool, so never use those words.'
const userTermsForNews =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text. Never call it a card, a Flow or a tool.'
const inShort =
  'Speak to them as to a customer, of what they asked for, such as their order or their booking, and never of a card on the screen, a Flow or a tool.'
const onlyNews =
  'When a result names something for the user to hear, your text is that, in one sentence.'
const inCard = `Your part of this is done, and theirs is on the card. Anything else they asked for in the same message is yours to do or answer as usual. ${oneLine} ${userTerms}`
const perhapsInCard = `${howToChange}

Where your host shows this as a card, your part of this is done, and theirs is on the card. ${oneLine} Where your host shows none, or you do not know, tell the user briefly what stands above and what they can do. ${inShort} If they asked for something else as well, do or answer that.`
const notShownToUser =
  'The user does not see this. Tell them what it shows and what they can do, and send what they choose with `flow_send_event`.'

const canAnswer: ConnectOptions = { answer: accept }

/** The description of each tool, by its name */
async function describedIn(
  connection: ConnectOptions,
  options?: Partial<McpServerOptions>,
  mode?: 'auto' | 'legacy',
): Promise<Record<string, string | undefined>> {
  const { tools } = await (await connectHttp(createShop(options).mcp, connection, mode)).listTools()
  return Object.fromEntries(tools.map(({ name, description }) => [name, description]))
}

const instructionsWith = async (instructions?: string) =>
  (await createShop({ instructions }).connect()).getInstructions()

describe('the server', () => {
  test('says how to work with Flows, in words of its own', async () => {
    const instructions = (await createShop().connect()).getInstructions()
    expect(instructions).toBe(
      `The tools of Coffee Shop open Flows: small screens for one task, such as an order. Where the user sees a Flow as a card, it shows them everything and they finish it there. Under the card, write one short line, or one sentence when a result names something for the user to hear. ${inShort} Where there is no card, your words are all the user has, so tell them what the Flow shows and what they can do. Each result says what holds for it.

A result names the instanceId of its Flow, its state, and the events it takes. Never say that something was done before the state of the Flow says so.

Before you open one, compare what the user asked for, part by part, with what the tool takes and what its description says. When every part has its place, open it at once. When a part has none, do not leave it out silently: work out what the user most likely wants it for, say that it is not offered, and offer the closest things that are. A result with NEEDS_CLARIFICATION means that nothing was opened and that the user has to be asked first.

The user can change a Flow on the screen without a word to you. Read what the screen last reported before you say how it stands or change it. To change it, call its tool again with the whole input as it should be now, and name the old one in "replaces". What the user chose on the screen is lost unless you give it again, in the input or as an event of flow_send_event. To do something in it for the user, call flow_send_event with the same input and the events in order. When the screen has reported that something is done, do not do it again.`,
    )
    // Claude Code cuts them at 4,096, and before 2.1.296 at 2,048. The application needs room for its own
    expect(instructions?.length).toBeLessThan(1750)
  })

  test('says nothing of a card or a screen where there is no view', async () => {
    const instructions = (await createShop({ view: undefined }).connect()).getInstructions()
    expect(instructions).toMatch(
      /^The tools of Coffee Shop open Flows: small screens for one task, such as an order\. Your words are all the user has, so tell them what the Flow shows and what they can do\. Each result says what holds for it\.\n/,
    )
    expect(instructions).toMatch(
      /\n\nTo change a Flow, call its tool again with the whole input as it should be now, and name the old one in "replaces"\. What was chosen in it since is lost unless you give it again, in the input or as an event of flow_send_event\. To do something in it for the user, call flow_send_event with the same input and the events in order\. When a result has said that something is done, do not do it again\.$/,
    )
    expect(instructions).not.toMatch(/card|on the screen|one short line|customer/)
  })

  test('puts the words of the application after its own, and nothing where there are none', async () => {
    const own = await instructionsWith()
    expect(await instructionsWith(' It closes at six.\n')).toBe(`${own}\n\nIt closes at six.`)
    expect(await instructionsWith(' ')).toBe(own)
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

  test('says of flow_send_event what it takes', async () => {
    const { tools } = await (await createShop().connect()).listTools()
    const tool = tools.find(({ name }) => name === 'flow_send_event')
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

  test('the tool of the view names each kind of work, or a host refuses it', async () => {
    const { tools } = await (await createShop().connect()).listTools()
    expect(tools.find(({ name }) => name === 'flow_ui_run')).toMatchObject({
      inputSchema: { properties: { type: { enum: ['hydrate', 'handle', 'read'] } } },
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
    const mcp = serveFlows([createEmpty('shop.close', { permissions: { roles: ['manager'] } })])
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

const lines = (...given: string[]) => given.join('\n')
const sendChanges = (whoCan: string) =>
  `Opens a Flow with changes that the user asked for in words and that the input of its own tool has no field for. The last step of a Flow, such as placing an order, is not among them: only the user can take it, with the button on the card${whoCan}. When they ask you for it, tell them that in one sentence. Give the tool and the whole input as for opening it, and the events in order. The result of an earlier call lists what is possible. Name the Flow that is shown now in "replaces".`

describe('what a tool says of itself', () => {
  const title = 'Place Order: Order drinks for pickup'
  const example = 'Example requests: Order a latte'
  const cardWhere = (where: string) =>
    `The user gets this as a card in the chat, which shows them everything. ${where} Your part is done when the card is there. ${oneLine} ${userTerms} ${onlyNews}`
  const theirsOnCard = cardWhere(
    'They change it there, and they take the last step there, which cannot be taken from the chat.',
  )
  const perhapsACard = `Where your host shows the result as a card, the card shows the user everything. ${oneLine} ${onlyNews} Where your host shows none, or you do not know, your words are all that the user has. ${inShort}`
  const sendWithoutCard =
    'Opens a Flow and does something in it that the user asked for in words, such as "place it". Give the tool and the whole input as for opening it, and the events in order. The result of an earlier call lists what is possible. Name the Flow that it goes on from in "replaces". If a result has said that it is done, do not do it again.'
  const sendEvents =
    'Opens a Flow and does something in it that the user asked for in words, such as "place it". Do not offer it for what a button on a card does. Give the tool and the whole input as for opening it, and the events in order. The result of an earlier call lists what is possible. Name the Flow that is shown now in "replaces". If the screen has reported that it is done, do not do it again.'
  const userIsAsked = 'The user is asked before anything that cannot be taken back.'

  test('beside a card is what the card does, and how little to write under it', async () => {
    expect(await describedIn({})).toMatchObject({
      order_place: lines(title, theirsOnCard, example),
      flow_send_event: lines(sendChanges(''), theirsOnCard),
    })
  })

  test('has the last step in the chat too where the host can ask the user, or is trusted', async () => {
    const onCard = cardWhere('They change it and finish it there.')
    expect(await describedIn(canAnswer)).toMatchObject({
      order_place: lines(title, onCard, example),
      flow_send_event: lines(`${sendEvents} ${userIsAsked}`, onCard),
    })
    expect(await describedIn({}, { confirm: 'trust-host' })).toMatchObject({
      order_place: lines(title, onCard, example),
      flow_send_event: lines(sendEvents, onCard),
    })
  })

  test('names no last step where there is none', async () => {
    const readOnlyFlows = ['order.place', 'order.track']
    const described = await describedIn({}, { readOnlyFlows })
    const onCard = cardWhere('They go on there.')
    expect(described.order_place).toBe(lines(title, onCard, example))
    expect(described.flow_send_event).toBe(lines(`${sendEvents} ${userIsAsked}`, onCard))
    // Of one Flow that only looks, among others
    expect((await describedIn({})).menu_browse).toContain(onCard)
  })

  test('without a card has nothing of one', async () => {
    const described = {
      order_place: lines(title, example),
      flow_send_event: `${sendWithoutCard} ${userIsAsked}`,
    }
    expect(await describedIn({ showsViews: false })).toMatchObject(described)
    expect(await describedIn({}, { view: undefined })).toMatchObject(described)
  })

  test('has both cases where the host does not tell', async () => {
    expect(await describedIn({ showsViews: false }, {}, 'legacy')).toMatchObject({
      order_place: lines(title, perhapsACard, example),
      flow_send_event: lines(
        sendChanges(' if your host shows one, and otherwise in the application itself'),
        perhapsACard,
      ),
    })
  })

  test('goes by the host on a lasting connection too, and leaves the tool of the view alone', async () => {
    const { mcp } = createShop({ resolveSession: () => ada })
    const listed = async (connection: ConnectOptions) =>
      (await (await connectInMemory(mcp, connection)).listTools()).tools
    const place = (tools: Awaited<ReturnType<typeof listed>>) =>
      tools.find(({ name }) => name === 'order_place')?.description
    expect(place(await listed({}))).toBe(lines(title, theirsOnCard, example))
    expect(place(await listed({ showsViews: false }))).toBe(lines(title, example))
    expect((await listed({})).find(({ name }) => name === 'flow_ui_run')?.description).toBe(
      'Used by the Flow that is shown to the user. Not for the model.',
    )
  })

  test('says it after what the Flow is for, however many lines that has', async () => {
    const trip = createEmpty('trip.plan', { description: 'Plan a trip.\n\nBring a passport.' })
    const client = await connectHttp(serveFlows([trip], { view: { html: viewHtml } }))
    const { tools } = await client.listTools()
    expect(tools.find(({ name }) => name === 'trip_plan')?.description).toBe(
      lines(
        'Flow: Plan a trip.\n\nBring a passport.',
        cardWhere('They go on there.'),
        'Example requests: Open it',
      ),
    )
  })

  test('keeps what the application makes of the description later', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool')
    const { mcp } = createShop({ resolveSession: () => ada })
    const client = await connectInMemory(async (context) => {
      const server = await mcp(context)
      const position = register.mock.calls.findIndex(([name]) => name === 'order_place')
      const tool = register.mock.results[position]?.value as RegisteredTool
      tool.update({ description: 'Only drinks\nNothing to eat' })
      return server
    })
    register.mockRestore()
    const { tools } = await client.listTools()
    expect(tools.find(({ name }) => name === 'order_place')?.description).toBe(
      lines('Only drinks', theirsOnCard, 'Nothing to eat'),
    )
  })

  test('leaves a tool that the application added as it is', async () => {
    const { mcp } = createShop({ resolveSession: () => ada })
    const client = await connectInMemory(async (context) => {
      const server = await mcp(context)
      server.registerTool('open_hours', { description: 'When it is open' }, () => ({ content: [] }))
      return server
    })
    const { tools } = await client.listTools()
    expect(tools.find(({ name }) => name === 'open_hours')?.description).toBe('When it is open')
  })
})

describe('opening a Flow', () => {
  test('returns the snapshot, a text for the model, and what the view needs', async () => {
    const client = await createShop().connect({ session: ada })
    const result = await call(client, 'order_place', { drink: 'latte', quantity: 2 })
    expect(result.isError).toBeUndefined()

    const snapshot = flowSnapshotSchema.parse(snapshotOf(result))
    const { instanceId } = snapshot
    expect(snapshot).toMatchObject({
      intentId: 'order.place',
      state: 'review',
      events: ['ADD_ITEM', 'SET_NOTE', 'SET_QUANTITY', 'CONFIRM'],
      props: { drinks: ['<b>latte</b>'], quantity: 2 },
      // The host shows each call by itself
      displayMode: 'inline',
    })

    expect(textOf(result)).toContain(`- instanceId \`${instanceId}\`, open`)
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
      leavesLastStep: true,
      server: 'Coffee Shop',
    })
    // A model reads these two
    expect(JSON.stringify(result.content)).not.toContain(view?.token)
    expect(result).not.toHaveProperty('structuredContent')
  })

  test('has the view leave the last step to the user only where nobody can ask them', async () => {
    const connections: [ConnectOptions, Partial<McpServerOptions>][] = [
      [canAnswer, {}],
      [{}, { confirm: 'trust-host' }],
    ]
    for (const [connection, options] of connections) {
      // oxlint-disable-next-line no-await-in-loop -- one host after the other
      const client = await createShop(options).connect(connection)
      // oxlint-disable-next-line no-await-in-loop
      const opened = await call(client, 'order_place', { drink: 'latte' })
      expect(viewOf(opened)).not.toHaveProperty('leavesLastStep')
    }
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
    expect(textOf(opened).endsWith(`\n\n${perhapsInCard}`)).toBe(true)
  })
})

const orderTwo = { drink: 'latte', quantity: 2 }
/** The data that nobody has said in words. Props can hold markup; the text for the model does not */
const data = `\`\`\`json
{
  "context": {
    "orderId": null,
    "note": null
  },
  "props": {
    "drinks": [
      "\\u003cb>latte\\u003c/b>"
    ],
    "quantity": 2,
    "price": 4.5
  }
}
\`\`\``
const onScreen =
  'The card "Place Order" is open on the user\'s screen. It shows them all of this, and they go on there.'
const someAreTheirs =
  'Some steps are theirs alone, with the buttons on the card: from the chat they cannot be taken.'
const onCard = (
  instanceId: string,
  contents: string,
  {
    events = '`SET_NOTE(note)`.\n- Theirs alone, on the card: `SET_QUANTITY`, `CONFIRM`',
    standing = `${onScreen} ${someAreTheirs}`,
  } = {},
) => `${standing}

What it holds, for when they write again:

${contents}

- instanceId \`${instanceId}\`, open, in the state \`review\`. What they do on it you learn only from what it reports, so it can be further along than this.
- For a change, call \`order_place\` with the whole input as it should be then, and this instanceId in "replaces".
- For a change which that input has no field for, \`flow_send_event\` takes: ${events}.`
/** ADD_ITEM opens the menu, which no call can do, and the two others need the yes of the user */
const inBrief = (instanceId: string, contents: string) => `## Place Order

- Status: open
- State: \`review\`
- instanceId: \`${instanceId}\`
- Events: \`SET_NOTE(note)\`
- Steps that are the user's alone, on the card if your host shows one, and otherwise in the application itself: \`SET_QUANTITY\`, \`CONFIRM\`

${contents}`
const inFull = (instanceId: string, contents: string) => `## Place Order

- Status: open
- State: \`review\`
- instanceId: \`${instanceId}\`

What the user can do next (events of this Flow):
- \`ADD_ITEM\`
- \`SET_NOTE\` with the payload \`{"type":"object","properties":{"note":{"type":"string"}},"required":["note"]}\`
- \`SET_QUANTITY\` with the payload \`{"type":"object","properties":{"quantity":{"type":"integer"}},"required":["quantity"]}\`
- \`CONFIRM\`

${contents}`
const dataForYou = `What the Flow holds, for you:\n${data}`
const itsData = `Its data:\n${data}`
const dataShown = `What the Flow shows:\n${data}`

describe('what a model reads of a Flow that it opened', () => {
  const showsNone = { showsViews: false }
  test.each<[string, ConnectOptions, 'auto' | 'legacy', (id: string) => string]>([
    ['shows cards', {}, 'auto', (id) => `${onCard(id, itsData)}\n\n${inCard}`],
    [
      'does not tell',
      showsNone,
      'legacy',
      (id) => `${inBrief(id, dataForYou)}\n\n${perhapsInCard}`,
    ],
    ['shows none', showsNone, 'auto', (id) => `${inFull(id, dataShown)}\n\n${notShownToUser}`],
  ])('in a host that %s', async (_, connection, mode, textFor) => {
    const client = await connectHttp(createShop().mcp, connection, mode)
    const result = await call(client, 'order_place', orderTwo)
    const { instanceId, props } = snapshotOf(result)
    expect(textOf(result)).toBe(textFor(instanceId))
    // Some hosts give their model what is there, and not the text
    expect(result).not.toHaveProperty('structuredContent')
    expect(props).toMatchObject({ quantity: 2, price: 4.5 })
  })

  test.each<[string, ConnectOptions, Partial<McpServerOptions>]>([
    ['can ask the user', canAnswer, {}],
    ['is trusted', {}, { confirm: 'trust-host' }],
  ])('in one that %s has every event that a call can send', async (_, connection, options) => {
    const client = await createShop(options).connect(connection)
    const result = await call(client, 'order_place', orderTwo)
    const events = '`SET_NOTE(note)`, `SET_QUANTITY(quantity)`, `CONFIRM`'
    const { instanceId } = snapshotOf(result)
    expect(textOf(result)).toBe(
      `${onCard(instanceId, itsData, { events, standing: onScreen })}\n\n${inCard}`,
    )
  })

  const ownWords = 'Two lattes, $9.00.\nThe way to pay: `visa`.'
  const describeForModel = () => ` ${ownWords} `
  test.each<[string, ConnectOptions, 'auto' | 'legacy', (id: string) => string]>([
    [
      'in place of the data, in a host that shows cards',
      {},
      'auto',
      (id) => `${onCard(id, ownWords)}\n\n${inCard}`,
    ],
    [
      'in place of the data, in one that does not tell',
      showsNone,
      'legacy',
      (id) => `${inBrief(id, ownWords)}\n\n${perhapsInCard}`,
    ],
    [
      'before the data, in one that shows none',
      showsNone,
      'auto',
      (id) => `${inFull(id, `${ownWords}\n\n${dataShown}`)}\n\n${notShownToUser}`,
    ],
  ])('has the words of the application %s', async (_, connection, mode, textFor) => {
    const client = await connectHttp(createShop({ describeForModel }).mcp, connection, mode)
    const result = await call(client, 'order_place', orderTwo)
    expect(textOf(result)).toBe(textFor(snapshotOf(result).instanceId))
  })

  test('is told to the application, which finds its words by it', async () => {
    const words = vi.fn<NonNullable<McpServerOptions['describeForModel']>>()
    const { mcp } = createShop({ describeForModel: words })
    const hosts = [
      await connectHttp(mcp),
      await connectHttp(mcp, showsNone, 'legacy'),
      await connectHttp(mcp, showsNone),
    ]
    // oxlint-disable-next-line no-await-in-loop -- one host after the other
    for (const client of hosts) await call(client, 'order_place', orderTwo)
    expect(words.mock.calls.map(([, about]) => about)).toEqual([
      { presentation: 'card' },
      { presentation: 'unknown' },
      { presentation: 'words' },
    ])
  })

  test.each<[string, ConnectOptions, 'auto' | 'legacy', (id: string) => string]>([
    [
      'the news beside a card',
      {},
      'auto',
      (id) =>
        `${onCard(id, 'Two lattes.')}\n\nOne thing is not as the user asked, and they are to hear it from you. The application says to them: "We make two at most."\n\nAnything else they asked for in the same message is yours to do or answer as usual. About the card, your whole text is that one thing, in one sentence. The card has the rest. ${userTermsForNews}`,
    ],
    [
      'the news where the host does not tell',
      showsNone,
      'legacy',
      (id) =>
        `${inBrief(id, 'Two lattes.')}\n\n${howToChange}\n\nNot as the user asked. The application says to them: "We make two at most." Tell them so.\n\nWhere your host shows this as a card, your whole text about it is that, in one sentence. Where your host shows none, or you do not know, tell the user briefly what stands above too. ${inShort} If they asked for something else as well, do or answer that.`,
    ],
    [
      'before the data without a card',
      showsNone,
      'auto',
      (id) =>
        `${inFull(id, `Two lattes.\n\nWe make two at most.\n\n${dataShown}`)}\n\n${notShownToUser}`,
    ],
  ])('has what is otherwise than asked as %s', async (_, connection, mode, textFor) => {
    const words = { text: 'Two lattes.', tellUser: 'We make two at most.' }
    const { mcp } = createShop({ describeForModel: () => words })
    const result = await call(await connectHttp(mcp, connection, mode), 'order_place', orderTwo)
    expect(textOf(result)).toBe(textFor(snapshotOf(result).instanceId))
  })

  test('beside a card has no "if", and invites to nothing', async () => {
    const client = await createShop().connect()
    const text = textOf(await call(client, 'order_place', orderTwo))
    for (const words of [
      'your host',
      'ell the user',
      'can do next',
      'could go on with',
      'Status:',
    ]) {
      expect(text).not.toContain(words)
    }
  })
})

describe('an error, told to the model', () => {
  const inOneSentence = `Tell the user that in one sentence, and nothing more about it. ${inShort} If they asked for something else as well, do or answer that.`

  test('of the application is one sentence where the user may see cards, and is there for the card', async () => {
    const { mcp } = createShop()
    for (const client of [
      await connectHttp(mcp),
      await connectHttp(mcp, { showsViews: false }, 'legacy'),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one host after the other
      const result = await call(client, 'order_place', { drink: 'decaf' })
      expect(textOf(result)).toBe(
        `**Decaf is sold out** (HYDRATION_FAILED)\n\nThe user could go on with "Menu": \`menu_browse\`.\n\n${inOneSentence}`,
      )
      expect(result.structuredContent).toMatchObject({ code: 'HYDRATION_FAILED' })
    }
  })

  test('leaves the rest to the model where there are no cards, and has nothing but the text', async () => {
    const client = await createShop().connect({ showsViews: false })
    const result = await call(client, 'order_place', { drink: 'decaf' })
    expect(textOf(result)).toBe(
      '**Decaf is sold out** (HYDRATION_FAILED)\n\nThe user could go on with "Menu": `menu_browse`.',
    )
    expect(result.isError).toBe(true)
    expect(result).not.toHaveProperty('structuredContent')
  })

  test('that the model made is for it to put right, and the user hears nothing of it', async () => {
    const client = await createShop().connect()
    const text = textOf(await call(client, 'order_place', { drink: 'tea' }))
    expect(
      text.endsWith(
        `\n\nPut this right with another call if you can, and write nothing about it then, unless you need something from the user. If you cannot, or if your call leaves out something that they asked for, tell them that in one sentence. ${inShort}`,
      ),
    ).toBe(true)
    expect(text).not.toContain(inOneSentence)
  })

  test('goes by the host too when it comes before the Flow is found', async () => {
    const { mcp } = createShop({
      onError: () => {},
      resolveSession: vi
        .fn<() => Session>(() => {
          throw new Error('No session')
        })
        .mockReturnValueOnce(ada)
        .mockReturnValueOnce(ada),
    })
    const seeing = await connectInMemory(mcp)
    const blind = await connectInMemory(mcp, { showsViews: false })
    const shown = await call(seeing, 'order_place', { drink: 'latte' })
    expect(textOf(shown)).toContain(inOneSentence)
    expect(shown.structuredContent).toMatchObject({ code: 'INTERNAL_ERROR' })
    const told = await call(blind, 'order_place', { drink: 'latte' })
    expect(textOf(told)).not.toContain(inOneSentence)
    expect(told).not.toHaveProperty('structuredContent')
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
    expect(errorOf(wrong).code).toBe('INVALID_ENTITIES')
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
    expect(result.isError).toBe(true)
    expect(errorOf(result)).toEqual({ code: 'MUTATION_FAILED', message: notSeen })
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
    expect(errorOf(refused).code).toBe('PERMISSION_DENIED')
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
    expect(errorOf(other)).toEqual({
      code: 'PERMISSION_DENIED',
      message:
        'The yes of the user is not valid any more, so nothing was done. Do not send it again unless they ask for it.',
    })
    const thief = await speak({ name: 'refund_run', input, params, session: grace })
    expect(errorOf(thief).code).toBe('PERMISSION_DENIED')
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
    expect(textOf(second).match(/The card "Place Order"/g)).toHaveLength(1)
  })
})

describe('faults', () => {
  test('a result that is too long for a host is sent, and reported', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const describeForModel = vi.fn<NonNullable<McpServerOptions['describeForModel']>>()
    const client = await createShop({ onError, describeForModel }).connect({ session: ada })
    const noted = (note: string) =>
      call(client, 'flow_send_event', {
        tool: 'order_place',
        input: { drink: 'latte' },
        events: [{ event: 'SET_NOTE', payload: { note } }],
      })
    expect(textOf(await noted('No sugar'))).toContain(oneLine)
    expect(onError).not.toHaveBeenCalled()
    describeForModel.mockClear()
    const long = 'x'.repeat(160_000)
    const result = await noted(long)
    expect(snapshotOf(result).context.note).toBe(long)
    // The host may show no card for it, and nobody would have said a word
    expect(describeForModel.mock.lastCall?.[1]).toEqual({ presentation: 'words' })
    expect(textOf(result)).not.toContain(oneLine)
    expect(textOf(result)).toContain(
      'Tell the user briefly what stands above and what they can do, because this is so long',
    )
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
    expect(result.isError).toBe(true)
    expect(errorOf(result).code).toBe('MUTATION_FAILED')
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
