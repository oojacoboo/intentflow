import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createMcpServer, type McpServerOptions } from '@intentflow/mcp'
import {
  Client,
  InMemoryTransport,
  type CallToolRequest,
  type CallToolResult,
  type ElicitRequest,
} from '@modelcontextprotocol/client'
import { chromium, expect, type Page } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { refuseNodeModules } from './refuse-node-modules.ts'
import { createShop } from './registry.ts'

/** Connects a host that asks its user, who says yes. `questions` has what they were asked */
async function connect(options: Partial<McpServerOptions> = {}) {
  const keys: string[] = []
  const createServer = createMcpServer({
    registry: () => createShop((key) => keys.push(key)),
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession: () => ({ userId: 'ada' }),
    ...options,
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const server = await createServer()
  await server.connect(serverSide)
  const capabilities = {
    elicitation: { form: {} },
    extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
  }
  const client = new Client({ name: 'test host', version: '1.0.0' }, { capabilities })
  const questions: string[] = []
  client.setRequestHandler('elicitation/create', ({ params }: ElicitRequest) => {
    questions.push(params.message)
    return { action: 'accept', content: { confirm: true } }
  })
  await client.connect(clientSide)
  return { client, keys, questions }
}

const reading = { unmatched: [], confidence: 1 }

/** The Flow of a result, as a program reads it */
const snapshotOf = ({ _meta }: CallToolResult) =>
  _meta?.['ing.intentflow/flow'] as { props: object; context: object }

test('an MCP client lists the tools, opens a Flow and orders in one', async (context) => {
  const { client, keys, questions } = await connect()
  context.after(() => client.close())
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map(({ name }) => name),
    ['order_place', 'flow_send_event'],
  )
  const opened = await client.callTool({
    name: 'order_place',
    arguments: { drink: 'mocha', ...reading },
  })
  assert.notEqual(opened.isError, true)
  assert.deepEqual(snapshotOf(opened).props, {
    drink: 'mocha',
    price: 4.5,
  })

  const ordered = await client.callTool({
    name: 'flow_send_event',
    arguments: {
      tool: 'order_place',
      input: { drink: 'mocha' },
      events: [{ event: 'SELECT_SIZE', payload: { size: 'large' } }, { event: 'CONFIRM' }],
      ...reading,
    },
  })
  assert.deepEqual(snapshotOf(ordered).context, {
    size: 'large',
    orderId: 'A7',
  })
  assert.deepEqual(questions, [
    'Do "Confirm" in Place Order? It currently shows drink: "mocha", price: 4.5, size: "large".',
  ])
  assert.equal(keys.length, 1)
})

/** Bundles the view into one page, as a host loads it */
async function buildView(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [react(), refuseNodeModules],
    build: { write: false, rolldownOptions: { input: 'view.tsx' } },
  })
  assert('output' in result)
  const chunks = result.output.filter((output) => output.type === 'chunk')
  assert.equal(chunks.length, 1)
  const code = chunks[0]?.code.replaceAll('</script', String.raw`<\/script`)
  return `<!doctype html><div id="root"></div><script type="module">${code}</script>`
}

interface Host {
  /** Gives the result of the tool call that the view is for */
  openCard: () => Promise<CallToolResult>
  callTool: (params: CallToolRequest['params']) => Promise<CallToolResult>
}

/** Shows a view in a sandbox, and answers it as the specification of MCP Apps asks a host to */
async function openHost(context: TestContext, html: string, answers: Host): Promise<Page> {
  const browser = await chromium.launch()
  context.after(() => browser.close())
  const page = await browser.newPage()
  await page.exposeFunction('openCard', answers.openCard)
  await page.exposeFunction('callTool', answers.callTool)
  await page.evaluate((view) => {
    interface Message {
      id?: number
      method?: string
      params?: unknown
    }
    const host = globalThis as unknown as Record<string, (params?: unknown) => Promise<unknown>>
    const frame = document.createElement('iframe')
    const send = (message: object) =>
      frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
    const answer = async ({ id, method, params }: Message) => {
      if (method === 'ui/initialize') {
        const result = {
          protocolVersion: '2026-01-26',
          hostInfo: { name: 'test host', version: '1.0.0' },
          hostCapabilities: { serverTools: {} },
          hostContext: {},
        }
        send({ id, result })
      }
      if (method === 'ui/notifications/initialized') {
        send({ method: 'ui/notifications/tool-result', params: await host.openCard?.() })
      }
      if (method === 'tools/call') send({ id, result: await host.callTool?.(params) })
    }
    window.addEventListener('message', ({ data }: MessageEvent<Message>) => void answer(data))
    frame.sandbox.add('allow-scripts')
    frame.srcdoc = view
    document.body.append(frame)
  }, html)
  return page
}

test('the view runs the Flow in a sandbox in Chromium, and orders through the host', async (context) => {
  const html = await buildView()
  const { client, keys } = await connect({ view: { html } })
  context.after(() => client.close())
  const { resources } = await client.listResources()
  const { contents } = await client.readResource({ uri: resources[0]?.uri ?? '' })
  const [resource] = contents
  assert(resource && 'text' in resource)
  assert.equal(resource.text, html)

  const calls: string[] = []
  const page = await openHost(context, resource.text, {
    openCard: () =>
      client.callTool({ name: 'order_place', arguments: { drink: 'mocha', ...reading } }),
    callTool(params) {
      calls.push(params.name)
      return client.callTool(params)
    },
  })
  const view = page.frameLocator('iframe')
  await expect(view.getByText('State: review, size: small, order: none')).toBeVisible()
  await view.getByRole('button', { name: 'Large' }).click()
  await expect(view.getByText('State: review, size: large, order: none')).toBeVisible()
  assert.deepEqual(calls, [])
  await view.getByRole('button', { name: 'Place Order' }).click()
  await expect(view.getByText('State: done, size: large, order: A7')).toBeVisible()
  assert.deepEqual(calls, ['flow_ui_run'])
  assert.equal(keys.length, 1)
})
