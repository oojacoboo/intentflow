import type { AddressInfo } from 'node:net'
import { serve, type ServerType } from '@hono/node-server'
import type { Client, ElicitRequest, ElicitResult } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import {
  getToolUiResourceUri,
  isToolVisibilityAppOnly,
} from '@modelcontextprotocol/ext-apps/app-bridge'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { openServer } from '../server/testing.ts'
import { DEMO_USER_HEADER } from '../shop/customer.ts'
import { menuText } from '../shop/menu-text.ts'
import { EXTRA_IDS } from '../shop/menu.ts'
import type { DraftLine } from '../shop/order.ts'
import { readView } from './server.ts'
import {
  call,
  callSurely,
  cardOf,
  createHost,
  errorOf,
  openMcpServer,
  snapshotOf,
  textOf,
  type HostOptions,
} from './testing.ts'

const latte = { lines: [{ item: 'latte', size: 'large' }] }
const notRunning = 'The shop is not running. Start it with `make start`.'

const accept = (): ElicitResult => ({ action: 'accept', content: { confirm: true } })

/** The shop with one customer in an MCP host, who can be asked, and what they were asked */
async function openShop({ answer = accept, ...options }: HostOptions & { customer?: string } = {}) {
  const server = openMcpServer()
  const questions: string[] = []
  const client = await server.connect({
    ...options,
    answer: (question: ElicitRequest['params']) => {
      questions.push(question.message)
      return answer(question)
    },
  })
  return { ...server, client, questions }
}

const confirm = (client: Client, input: object, rest: object = {}) =>
  callSurely(client, 'flow_send_event', {
    tool: 'order_place',
    input,
    events: [{ event: 'CONFIRM' }],
    ...rest,
  })

const linesOf = (context: Record<string, unknown>) => context['lines'] as DraftLine[]

/** Sends a request by hand, with headers that the client would not send */
const ask = (headers: Record<string, string>) =>
  openMcpServer().mcpApp.request('http://localhost:4102/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'localhost:4102', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })

/** Puts the shop's server on a port that is free */
async function listen({ app }: Pick<ReturnType<typeof openServer>, 'app'>) {
  let server: ServerType | undefined
  const { port } = await new Promise<AddressInfo>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, resolve)
  })
  const close = () => new Promise((closed) => server?.close(closed))
  return { url: `http://127.0.0.1:${port}`, close }
}

describe('what a host lists', () => {
  test('a tool for each Flow, and the one of the card only for the card', async () => {
    const client = await openMcpServer().connect()
    const { tools } = await client.listTools()
    const forModel = tools.filter((tool) => !isToolVisibilityAppOnly(tool)).map(({ name }) => name)
    expect(forModel.toSorted()).toEqual([
      'find_usual_order',
      'flow_send_event',
      'menu_browse',
      'order_cancel',
      'order_place',
      'order_track',
    ])
    expect(tools.filter(isToolVisibilityAppOnly).map(({ name }) => name)).toEqual(['flow_ui_run'])
    const readOnly = tools.filter(({ annotations }) => annotations?.readOnlyHint)
    expect(readOnly.map(({ name }) => name).toSorted()).toEqual([
      'find_usual_order',
      'menu_browse',
      'order_track',
    ])
  })

  // Claude Code cuts both at 4,096 characters, and before 2.1.296 at 2,048
  test('texts that no host cuts short, with the menu near the start', async () => {
    const client = await openMcpServer().connect()
    const instructions = client.getInstructions() ?? ''
    expect(instructions).toMatch(/^The tools of coffee-shop open Flows: /)
    expect(instructions.length).toBeLessThan(4096)

    const { tools } = await client.listTools()
    const { description = '' } = tools.find(({ name }) => name === 'order_place')!
    expect(description.length).toBeLessThan(4096)
    expect(description.slice(0, 2048)).toContain(menuText)
  })

  test('the page that shows the Flows', async () => {
    const html = '<!doctype html><title>The View</title>'
    const client = await openMcpServer(html).connect()
    const { tools } = await client.listTools()
    const uri = getToolUiResourceUri(tools.find(({ name }) => name === 'order_place')!)
    const { contents } = await client.readResource({ uri: uri! })
    expect(contents).toMatchObject([{ uri, mimeType: 'text/html;profile=mcp-app', text: html }])
  })
})

describe('opening a Flow', () => {
  test('the menu leads to an item and to its order, without a question to the user', async () => {
    const { client, questions, requests } = await openShop()
    const opened = await callSurely(client, 'menu_browse', { category: 'tea' })
    expect(snapshotOf(opened)).toMatchObject({
      intentId: 'menu.browse',
      state: 'browsing',
      context: { category: 'tea' },
    })
    expect(textOf(opened)).toContain('Shows one item with its size, extras, quantity and price')

    const taken = await callSurely(client, 'flow_send_event', {
      tool: 'menu_browse',
      input: {},
      events: [
        { event: 'SELECT_ITEM', payload: { itemId: 'cappuccino', size: 'large' } },
        { event: 'ADD_EXTRA', payload: { extra: 'oat-milk' } },
        { event: 'CHANGE_QUANTITY', payload: { quantity: 2 } },
        { event: 'CONFIRM' },
      ],
    })
    expect(snapshotOf(taken)).toMatchObject({ status: 'done', state: 'selected' })
    expect(textOf(taken)).toContain(
      'The user could go on with "Order This": `order_place` with `{"lines":[{"item":"cappuccino","quantity":2,"size":"large","extras":["oat-milk"]}]}`',
    )
    expect(questions).toEqual([])
    expect(requests).toEqual([])
  })

  test('an order has the extras that were asked for', async () => {
    const { client, shop } = await openShop()
    const lines = [{ item: 'cappuccino', extras: ['extra-shot', 'honey'] }]
    const opened = await callSurely(client, 'order_place', { lines })
    const { intentId, instanceId, state, context } = snapshotOf(opened)
    expect({ intentId, state }).toEqual({ intentId: 'order.place', state: 'reviewing' })
    expect(linesOf(context)).toMatchObject([
      {
        itemId: 'cappuccino',
        size: 'medium',
        quantity: 1,
        extras: [
          { id: 'honey', price: 0 },
          { id: 'extra-shot', price: 100 },
        ],
      },
    ])
    expect(textOf(opened)).toContain(`instanceId: \`${instanceId}\``)
    expect(textOf(opened)).toContain('"id": "extra-shot"')
    // Opening it orders nothing
    expect(shop.findOrder('alex')).toBeUndefined()
  })

  test('nothing opens for what the shop does not have, or does not put into a pastry', async () => {
    const { client } = await openShop()
    const lines = [{ item: 'cappuccino' }]
    const input = { lines, unmatched: ['cinnamon'] }
    const unmatched = errorOf(await callSurely(client, 'order_place', input))
    expect(unmatched).toMatchObject({
      code: 'NEEDS_CLARIFICATION',
      message: expect.stringMatching(
        /^Nothing was opened, because "Place Order" has no place for: "cinnamon"\./,
      ),
    })
    const pastry = { lines: [{ item: 'croissant', extras: ['honey'] }] }
    const refused = await callSurely(client, 'order_place', pastry)
    expect(errorOf(refused)).toMatchObject({ code: 'INVALID_ENTITIES' })
    expect(textOf(refused)).toContain(
      'Extras go into drinks, so a Butter Croissant comes without honey.',
    )
  })

  test('a new card names the one it takes the place of, with the way to pay that was chosen there', async () => {
    const { client } = await openShop()
    const first = await callSurely(client, 'order_place', latte)
    expect(cardOf(first)).not.toHaveProperty('replaces')
    const { instanceId: replaces } = snapshotOf(first)

    const input = { ...latte, paymentMethodId: 'gift-card', replaces }
    const second = await callSurely(client, 'order_place', input)
    expect(snapshotOf(second).instanceId).not.toBe(replaces)
    expect(snapshotOf(second).context).toMatchObject({ paymentMethodId: 'gift-card' })
    expect(cardOf(second)).toMatchObject({ replaces, server: 'coffee-shop' })

    const { instanceId } = snapshotOf(second)
    const placed = await confirm(client, latte, { replaces: instanceId })
    expect(cardOf(placed)).toMatchObject({ replaces: instanceId })
  })
})

describe('the usual order', () => {
  test('is looked up and opened, with its extras', async () => {
    const { client, shop } = await openShop()
    const found = await call(client, 'find_usual_order')
    const usual = {
      lines: [
        { item: 'cappuccino', quantity: 1, size: 'medium', extras: ['honey'] },
        { item: 'croissant', quantity: 1 },
      ],
    }
    expect(found.structuredContent).toEqual(usual)
    expect(JSON.parse(textOf(found))).toEqual(usual)

    await confirm(client, usual)
    expect(shop.findOrder('alex')).toMatchObject({
      total: 825,
      lines: [{ itemId: 'cappuccino', extras: ['honey'] }, { itemId: 'croissant' }],
    })
  })

  test('is empty for a customer without one', async () => {
    const { client } = await openShop({ customer: 'sam' })
    expect((await call(client, 'find_usual_order')).structuredContent).toEqual({ lines: [] })
  })
})

describe('who places an order', () => {
  test('the user, who agrees to all of it', async () => {
    const { client, shop, questions } = await openShop()
    const lines = [{ item: 'latte', size: 'large', extras: ['oat-milk'] }]
    const placed = snapshotOf(
      await callSurely(client, 'flow_send_event', {
        tool: 'order_place',
        input: { lines },
        events: [{ event: 'SELECT_PAYMENT', payload: { id: 'gift-card' } }, { event: 'CONFIRM' }],
      }),
    )
    expect(placed).toMatchObject({
      state: 'confirmed',
      status: 'done',
      context: { receipt: { orderId: '1001', total: 600 } },
    })
    expect(shop.findOrder('alex')).toMatchObject({
      total: 600,
      paidWith: 'Gift Card',
      lines: [{ itemId: 'latte', size: 'large', extras: ['oat-milk'] }],
    })
    expect(questions).toEqual([
      'Do "Confirm" in Place Order? 1 × Latte, large, with oat milk. Total $6.00, paid with Gift Card.',
    ])
  })

  test('the user, who reads each line, the total and how it is paid', async () => {
    const { client, questions } = await openShop()
    await confirm(client, {
      lines: [{ item: 'espresso', size: 'large', extras: ['honey', 'oat-milk'] }],
    })
    expect(questions).toEqual([
      'Do "Confirm" in Place Order? 1 × Espresso, large, with honey and oat milk. Total $4.50, paid with Visa ending 4242.',
    ])
  })

  test('the user, also for an order of ten lines with every extra', async () => {
    const { client, shop, questions } = await openShop()
    const lines = ['small', 'medium', 'large'].flatMap((size) =>
      ['espresso', 'latte', 'cappuccino', 'cold-brew'].map((item) => ({
        item,
        size,
        quantity: 10,
        extras: EXTRA_IDS,
      })),
    )
    await confirm(client, { lines: lines.slice(0, 10) })
    expect(shop.findOrder('alex')?.lines).toHaveLength(10)
    expect(questions).toHaveLength(1)
    expect(questions[0]!.length).toBeLessThan(2000)
    expect(questions[0]!.match(/10 × /g)).toHaveLength(10)
  })

  test('nobody after a no', async () => {
    const { client, shop } = await openShop({ answer: () => ({ action: 'decline' }) })
    expect(errorOf(await confirm(client, latte))).toMatchObject({
      code: 'PERMISSION_DENIED',
      message:
        'The user did not confirm "Confirm", so nothing changed. Do not send it again unless they ask for it.',
    })
    expect(shop.findOrder('alex')).toBeUndefined()
  })

  test('the user in the card, where the host cannot ask', async () => {
    const { connect, shop } = openMcpServer()
    const left = await confirm(await connect(), latte)
    expect(snapshotOf(left)).toMatchObject({ state: 'reviewing', status: 'active' })
    expect(textOf(left)).toContain('Only the user can do this last step.')
    expect(shop.findOrder('alex')).toBeUndefined()

    const blind = await connect({ showsViews: false })
    expect(errorOf(await confirm(blind, latte)).message).toBe(
      'Only the user can do this, and this host cannot ask them to confirm it. Tell them to do it in the application itself.',
    )
    expect(shop.findOrder('alex')).toBeUndefined()
  })

  test('the user too when it is cancelled, while anybody may look at it', async () => {
    const { connect, client, shop, questions } = await openShop()
    await confirm(client, latte)
    questions.length = 0

    const silent = await connect()
    const tracked = snapshotOf(await callSurely(silent, 'order_track'))
    expect(tracked).toMatchObject({ intentId: 'order.track', state: 'following' })
    const refreshing = { tool: 'order_track', input: {}, events: [{ event: 'REFRESH' }] }
    const refreshed = snapshotOf(await callSurely(silent, 'flow_send_event', refreshing))
    expect(refreshed).toMatchObject({ state: 'following', props: { order: { id: '1001' } } })

    const cancelling = {
      tool: 'order_cancel',
      input: { orderId: '1001' },
      events: [{ event: 'CONFIRM' }],
    }
    const left = snapshotOf(await callSurely(silent, 'flow_send_event', cancelling))
    expect(left).toMatchObject({ state: 'confirming' })
    expect(shop.findOrder('alex')).toMatchObject({ status: 'received' })

    const cancelled = snapshotOf(await callSurely(client, 'flow_send_event', cancelling))
    expect(cancelled).toMatchObject({ state: 'cancelled' })
    expect(shop.findOrder('alex')).toMatchObject({ status: 'cancelled' })
    expect(questions).toHaveLength(1)
  })
})

describe('an order with an old price', () => {
  const message = 'The prices have changed, and the order now costs $5.25. Please look at it again.'

  test('goes back to the model with the price of now, and the next try places it', async () => {
    const { client, app, shop, network } = await openShop()
    // As one MCP server would send it that has the menu of yesterday
    network.current = async (request, send) => {
      if (request.method !== 'POST') return send()
      const order = (await request.json()) as object
      const { url, method, headers } = request
      const body = JSON.stringify({ ...order, total: 425 })
      return app.fetch(new Request(url, { method, headers, body }))
    }
    const repriced = await confirm(client, latte)
    expect(snapshotOf(repriced)).toMatchObject({
      state: 'reviewing',
      context: { notice: message, receipt: null },
    })
    expect(textOf(repriced)).toContain(message)
    expect(shop.findOrder('alex')).toBeUndefined()

    network.current = (_request, send) => send()
    await confirm(client, latte, { replaces: snapshotOf(repriced).instanceId })
    expect(shop.findOrder('alex')).toMatchObject({ id: '1001', total: 525 })
  })

  test('goes back to a card that is open since yesterday', async () => {
    const { client, shop, questions } = await openShop()
    const opened = await callSurely(client, 'order_place', latte)
    const { instanceId, intentId, props, context } = snapshotOf(opened)
    const press = async (lines: readonly DraftLine[], tryNumber: number) => {
      const { structuredContent } = await call(client, 'flow_ui_run', {
        viewToken: cardOf(opened).token,
        type: 'handle',
        intentId,
        instanceId,
        event: { type: 'CONFIRM' },
        props,
        context: { ...context, lines },
        state: 'processing',
        idempotencyKey: `${instanceId}:CONFIRM:${tryNumber}`,
      })
      return (structuredContent as { result: { event: { lines: DraftLine[] } } }).result.event
    }
    const cheaper = linesOf(context).map((line) => ({
      ...line,
      sizes: line.sizes.map(({ size, price }) => ({ size, price: price - 100 })),
    }))
    const repriced = await press(cheaper, 0)
    expect(repriced).toEqual({ type: 'REPRICED', lines: linesOf(context), message })
    expect(shop.findOrder('alex')).toBeUndefined()

    const placed = await press(repriced.lines, 1)
    expect(placed).toMatchObject({ type: 'SUCCESS', orderId: '1001', total: 525 })
    // The press in the card is the yes
    expect(questions).toEqual([])
  })
})

test('two callers of one server have their own customer', async () => {
  const { connect, shop, requests } = openMcpServer()
  const alex = await connect({ answer: accept })
  const sam = await connect({ customer: 'sam', answer: accept })
  const payingWith = async (client: Client) => {
    const { props } = snapshotOf(await callSurely(client, 'order_place', latte))
    return (props['paymentMethods'] as { id: string }[]).map(({ id }) => id)
  }
  expect(await payingWith(sam)).toEqual(['amex-1005'])
  expect(await payingWith(alex)).toContain('visa-4242')
  expect(requests.map(({ headers }) => headers.get(DEMO_USER_HEADER))).toEqual(['sam', 'alex'])

  await confirm(alex, latte)
  expect(shop.findOrder('sam')).toBeUndefined()
  for (const tool of ['order_track', 'order_cancel']) {
    // oxlint-disable-next-line no-await-in-loop
    const refused = await callSurely(sam, tool, { orderId: '1001' })
    expect(errorOf(refused).message).toBe('You have no order 1001.')
  }

  // The card of one is of no use to the other
  const { token } = cardOf(await callSurely(alex, 'order_place', latte))
  const hydrating = { type: 'hydrate', intentId: 'order.place', entities: latte }
  const run = async (client: Client) =>
    (await call(client, 'flow_ui_run', { viewToken: token, ...hydrating })).structuredContent
  expect(await run(sam)).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
  expect(await run(alex)).toMatchObject({ result: { props: { lines: [{ itemId: 'latte' }] } } })
})

describe('a shop that is not there', () => {
  test('is named by every tool that asks it, with the way to start it', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client, network } = await openShop()
    network.current = () => Promise.reject(new TypeError('fetch failed'))
    const asked = [
      await callSurely(client, 'order_place', latte),
      await callSurely(client, 'order_track'),
      await callSurely(client, 'order_cancel'),
      await call(client, 'find_usual_order'),
    ]
    for (const result of asked) {
      expect(result.isError).toBe(true)
      expect(textOf(result)).toContain(notRunning)
    }

    expect(report).toHaveBeenCalled()
  })

  test('leaves the card, and claims nothing, when it stops before the last step', async () => {
    const { client, network, shop } = await openShop()
    await confirm(client, latte)
    network.current = (request, send) =>
      request.method === 'POST' ? Promise.reject(new TypeError('fetch failed')) : send()
    const cancelling = { tool: 'order_cancel', input: {}, events: [{ event: 'CONFIRM' }] }
    for (const result of [
      await confirm(client, latte),
      await callSurely(client, 'flow_send_event', cancelling),
    ]) {
      // The request may have arrived, so the next press in the card has the same key
      expect(result.isError).toBeUndefined()
      expect(textOf(result)).toContain('It could not be seen whether this went through.')
      const { instanceId } = snapshotOf(result)
      expect(cardOf(result).records).toMatchObject([
        { instanceId, status: 'active', answered: {}, unfinished: 'CONFIRM' },
      ])
    }
    expect(shop.findOrder('alex')).toMatchObject({ id: '1001', status: 'received' })
  })

  test('is not blamed for a fault of a shop that runs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client, network } = await openShop()
    network.current = async () => new Response('Bad Gateway', { status: 502 })
    expect(errorOf(await callSurely(client, 'order_place', latte)).message).toBe(
      'The shop cannot be reached. Please try again.',
    )
  })
})

describe('over HTTP', () => {
  test('a website that the visitor has open is refused', async () => {
    expect((await ask({ origin: 'https://example.com' })).status).toBe(403)
    expect((await ask({ host: 'rebound.example.com' })).status).toBe(403)
  })

  test('nobody is served as an unknown customer', async () => {
    const response = await ask({ [DEMO_USER_HEADER]: 'nobody' })
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_REQUIRED' })
  })
})

describe('over stdio', { timeout: 60_000 }, () => {
  const closing: (() => Promise<unknown>)[] = []
  afterEach(async () => {
    await Promise.all(closing.splice(0).map((close) => close()))
  })

  async function startStdio(env: Record<string, string>, nodeOptions: string[] = []) {
    const client = createHost({ answer: accept })
    closing.push(() => client.close())
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--conditions=@intentflow/source', ...nodeOptions, 'mcp/stdio.ts'],
        cwd: new URL('..', import.meta.url).pathname,
        // Any page will do, as nobody looks at it here
        env: { MCP_VIEW_FILE: 'mcp/view/index.html', ...env },
        stderr: 'ignore',
      }),
    )
    return client
  }

  test('orders in the shop that runs at SHOP_URL, under the name of the server at /mcp', async () => {
    const server = openServer()
    const { url, close } = await listen(server)
    closing.push(close)
    const client = await startStdio({ SHOP_URL: url })
    const overHttp = await openMcpServer().connect()
    expect(client.getServerVersion()).toEqual({ name: 'coffee-shop', version: '1.0.0' })
    expect(overHttp.getServerVersion()).toEqual(client.getServerVersion())

    const placed = await confirm(client, latte)
    expect(snapshotOf(placed)).toMatchObject({ state: 'confirmed' })
    expect(server.shop.findOrder('alex')).toMatchObject({ id: '1001', total: 525 })
  })

  test('says that the shop is not running', async () => {
    const { url, close } = await listen(openServer())
    await close()
    const client = await startStdio({ SHOP_URL: url })
    expect(errorOf(await callSurely(client, 'order_place', latte)).message).toBe(notRunning)
  })

  test('asks the container of the shop when nothing else is said', async () => {
    const customer = { id: 'alex', firstName: 'Alex', paymentMethods: [], usualOrder: [] }
    // A stand-in for the network: only this address has a shop
    const network = `globalThis.fetch = async (url) => {
      if (url !== 'http://server:4101/api/customer') throw new TypeError(url)
      return Response.json(${JSON.stringify(customer)})
    }`
    const client = await startStdio({}, [
      `--import=data:text/javascript,${encodeURIComponent(network)}`,
    ])
    expect((await call(client, 'find_usual_order')).structuredContent).toEqual({ lines: [] })
  })
})

test('a page that was not built is named, with the way to build it', async () => {
  await expect(readView('/nowhere/index.html')).rejects.toThrow(
    /\/nowhere\/index\.html\. Run "make build"/,
  )
})
