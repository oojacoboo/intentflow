import type { ElicitRequest, ElicitResult } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import {
  getToolUiResourceUri,
  isToolVisibilityAppOnly,
} from '@modelcontextprotocol/ext-apps/app-bridge'
import { describe, expect, test } from 'vitest'
import { readView } from './server.ts'
import { call, createHost, errorOf, openMcpServer, snapshotOf, textOf } from './testing.ts'

const latte = { lines: [{ item: 'latte', size: 'large' }] }
const accept = (): ElicitResult => ({ action: 'accept', content: { confirm: true } })

async function openOrder(answer?: (question: ElicitRequest['params']) => ElicitResult) {
  const { connect, shop } = openMcpServer()
  const client = await connect({ answer })
  const { instanceId } = snapshotOf(await call(client, 'order_place', latte))
  const send = (event: string, payload?: object) =>
    call(client, 'flow_send_event', { instanceId, event, payload })
  const read = async () => snapshotOf(await call(client, 'flow_get', { instanceId }))
  return { send, read, shop }
}

/** Sends a request by hand, with headers that the client would not send */
const ask = (headers: Record<string, string>) =>
  openMcpServer().app.request('http://localhost:4102/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', host: 'localhost:4102', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })

test('the host lists a tool for each Flow, and hides the one of the view from the model', async () => {
  const client = await openMcpServer().connect()
  const { tools } = await client.listTools()
  const forModel = tools.filter((tool) => !isToolVisibilityAppOnly(tool)).map(({ name }) => name)
  expect(forModel.toSorted()).toEqual([
    'find_usual_order',
    'flow_get',
    'flow_send_event',
    'menu_browse',
    'order_cancel',
    'order_place',
    'order_track',
  ])
  expect(tools.filter(isToolVisibilityAppOnly).map(({ name }) => name)).toEqual(['flow_ui_event'])
  const readOnly = tools.filter(({ annotations }) => annotations?.readOnlyHint)
  expect(readOnly.map(({ name }) => name).toSorted()).toEqual([
    'find_usual_order',
    'flow_get',
    'menu_browse',
    'order_track',
  ])
})

test('nothing meant for the keyword matcher reaches a model', async () => {
  const client = await openMcpServer().connect()
  expect(JSON.stringify(await client.listTools())).not.toContain('x-unread')
  expect(textOf(await call(client, 'order_place', latte))).not.toContain('x-unread')
})

test('the tool of a Flow leads to the page that shows it', async () => {
  const html = '<!doctype html><title>The View</title>'
  const client = await openMcpServer(html).connect()
  const { tools } = await client.listTools()
  const uri = getToolUiResourceUri(tools.find(({ name }) => name === 'order_place')!)
  const { contents } = await client.readResource({ uri: uri! })
  expect(contents).toMatchObject([{ uri, mimeType: 'text/html;profile=mcp-app', text: html }])
})

test('a tool call opens an order that the model can read again', async () => {
  const client = await openMcpServer().connect()
  const opened = await call(client, 'order_place', latte)
  const { instanceId } = snapshotOf(opened)
  expect(snapshotOf(opened)).toMatchObject({ intentId: 'order.place', state: 'reviewing' })
  expect(textOf(opened)).toContain(instanceId)
  expect(textOf(opened)).toContain('"name": "Latte"')

  const read = await call(client, 'flow_get', { instanceId })
  expect(snapshotOf(read)).toMatchObject({
    instanceId,
    revision: 1,
    context: { lines: [{ itemId: 'latte', size: 'large', quantity: 1 }] },
  })
})

describe('who confirms an order', () => {
  test('the model cannot place it where the host cannot ask the user', async () => {
    const { send, read, shop } = await openOrder()
    expect(errorOf(await send('CONFIRM'))).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(await read()).toMatchObject({ state: 'reviewing', revision: 1 })
    expect(shop.findOrder('alex')).toBeUndefined()
  })

  test('the user agrees to it', async () => {
    const questions: string[] = []
    const { send, shop } = await openOrder(({ message }) => {
      questions.push(message)
      return accept()
    })
    const placed = await send('CONFIRM')
    expect(snapshotOf(placed)).toMatchObject({ state: 'confirmed', status: 'done' })
    expect(shop.findOrder('alex')).toMatchObject({
      total: 525,
      lines: [{ itemId: 'latte', size: 'large' }],
    })
    expect(questions).toEqual([expect.stringMatching(/^Do "Confirm" in Place Order\?.*Latte/)])
  })

  test('the user says no', async () => {
    const { send, read, shop } = await openOrder(() => ({ action: 'decline' }))
    expect(textOf(await send('CONFIRM'))).toContain('did not confirm')
    expect(await read()).toMatchObject({ state: 'reviewing' })
    expect(shop.findOrder('alex')).toBeUndefined()
  })

  test('looking at an order needs nobody, cancelling it does', async () => {
    const { connect, shop } = openMcpServer()
    const buyer = await connect({ answer: accept })
    const order = snapshotOf(await call(buyer, 'order_place', latte))
    await call(buyer, 'flow_send_event', { instanceId: order.instanceId, event: 'CONFIRM' })

    const client = await connect()
    const tracked = snapshotOf(await call(client, 'order_track'))
    expect(tracked).toMatchObject({ intentId: 'order.track', state: 'following' })
    // Looks the order up again, in the Flow that is there
    const again = snapshotOf(await call(client, 'order_track'))
    expect(again).toMatchObject({ instanceId: tracked.instanceId, state: 'following' })

    const cancel = snapshotOf(await call(client, 'order_cancel'))
    const refused = await call(client, 'flow_send_event', {
      instanceId: cancel.instanceId,
      event: 'CONFIRM',
    })
    expect(errorOf(refused)).toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(shop.findOrder('alex')).toMatchObject({ status: 'received' })
  })
})

describe('the menu for a model', () => {
  test('leads to an item and to its order, without a question to the user', async () => {
    const client = await openMcpServer().connect()
    const opened = await call(client, 'menu_browse')
    const { instanceId } = snapshotOf(opened)
    expect(textOf(opened)).toContain('Shows one item with its size, quantity and price')
    const send = (event: string, payload?: object) =>
      call(client, 'flow_send_event', { instanceId, event, payload })

    const shown = await send('SELECT_ITEM', { itemId: 'cappuccino', size: 'large' })
    expect(textOf(shown)).toContain('Takes the item as it is shown and closes the menu')
    await send('CHANGE_QUANTITY', { quantity: 2 })
    const taken = await send('CONFIRM')
    expect(snapshotOf(taken)).toMatchObject({ status: 'done', state: 'selected' })
    expect(textOf(taken)).toContain(
      'The user could go on with "Order This": `order_place` with `{"lines":[{"item":"cappuccino","quantity":2,"size":"large"}]}`',
    )
  })

  test('adds to the order that opened it once the user agrees', async () => {
    const questions: string[] = []
    const client = await openMcpServer().connect({
      answer: ({ message }) => {
        questions.push(message)
        return accept()
      },
    })
    const order = snapshotOf(await call(client, 'order_place', latte))
    const send = (instanceId: string, event: string, payload?: object) =>
      call(client, 'flow_send_event', { instanceId, event, payload })

    const opened = textOf(await send(order.instanceId, 'ADD_ITEM')).split('## Menu')[1]
    const menuId = /- instanceId: `(.+)`/.exec(opened ?? '')?.[1] ?? ''
    questions.length = 0
    await send(menuId, 'SELECT_ITEM', { itemId: 'cappuccino' })
    await send(menuId, 'CHANGE_SIZE', { size: 'small' })
    expect(questions).toEqual([])
    const taken = textOf(await send(menuId, 'CONFIRM'))
    expect(taken).toContain('Status: closed (completed)')
    // The item is in the order by now, so a model must not open another one for it
    expect(taken).not.toContain('Order This')
    expect(questions).toEqual([expect.stringMatching(/^Do "Confirm" in Menu\?/)])
    const { state, context } = snapshotOf(
      await call(client, 'flow_get', { instanceId: order.instanceId }),
    )
    expect(state).toBe('reviewing')
    expect(context['lines']).toMatchObject([
      { itemId: 'latte' },
      { itemId: 'cappuccino', size: 'small', quantity: 1 },
    ])
  })
})

test('another customer cannot read or confirm the order', async () => {
  const { connect, shop } = openMcpServer()
  const alex = await connect()
  const { instanceId } = snapshotOf(await call(alex, 'order_place', latte))

  const sam = await connect({ customer: 'sam', answer: accept })
  const missing = { code: 'INSTANCE_NOT_FOUND' }
  expect(errorOf(await call(sam, 'flow_get', { instanceId }))).toMatchObject(missing)
  const sent = await call(sam, 'flow_send_event', { instanceId, event: 'CONFIRM' })
  expect(errorOf(sent)).toMatchObject(missing)
  expect(shop.findOrder('sam')).toBeUndefined()
  expect(snapshotOf(await call(alex, 'flow_get', { instanceId }))).toMatchObject({ revision: 1 })
})

describe('over HTTP', () => {
  test('a website that the visitor has open is refused', async () => {
    expect((await ask({ origin: 'https://example.com' })).status).toBe(403)
    expect((await ask({ host: 'rebound.example.com' })).status).toBe(403)
  })

  test('nobody is served as an unknown customer', async () => {
    const response = await ask({ 'x-demo-user': 'nobody' })
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_REQUIRED' })
  })
})

test('the stdio server takes an order', { timeout: 20_000 }, async () => {
  const client = createHost({ answer: accept })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--conditions=@intentflow/source', 'mcp/stdio.ts'],
      cwd: new URL('..', import.meta.url).pathname,
      // Any page will do, as nobody looks at it here
      env: { MCP_VIEW_FILE: 'mcp/view/index.html' },
    }),
  )
  const { instanceId } = snapshotOf(await call(client, 'order_place', latte))
  const placed = await call(client, 'flow_send_event', { instanceId, event: 'CONFIRM' })
  expect(snapshotOf(placed)).toMatchObject({ state: 'confirmed' })
  await client.close()
})

test('a page that was not built is named, with the way to build it', async () => {
  await expect(readView('/nowhere/index.html')).rejects.toThrow(
    /\/nowhere\/index\.html\. Run "make build"/,
  )
})
