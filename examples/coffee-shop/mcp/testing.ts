import type { FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type ClientCapabilities,
  type ElicitRequest,
  type ElicitResult,
} from '@modelcontextprotocol/client'
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { createCoffeeShopFlows } from '../server/registry.ts'
import { DEMO_USER_HEADER } from '../server/session.ts'
import { createShop } from '../shop/shop.ts'
import { createMcpApp } from './app.ts'
import { createCoffeeShopMcp } from './server.ts'

export interface HostOptions {
  /** How the user answers when the server asks them to confirm. Without it, the host cannot ask */
  answer?: (question: ElicitRequest['params']) => ElicitResult
}

/** An MCP host with the capabilities of Claude: it shows views, and asks the user where the test answers */
export function createHost({ answer }: HostOptions = {}): Client {
  const capabilities: ClientCapabilities = {
    extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
    ...(answer && { elicitation: { form: {} } }),
  }
  const client = new Client(
    { name: 'test host', version: '1.0.0' },
    { capabilities, versionNegotiation: { mode: 'auto' } },
  )
  if (answer) client.setRequestHandler('elicitation/create', ({ params }) => answer(params))
  return client
}

/** The MCP server as it runs over HTTP, without a socket */
export function openMcpServer(viewHtml = '<!doctype html><title>View</title>') {
  const shop = createShop({ paymentDelay: 0 })
  const app = createMcpApp(
    createCoffeeShopMcp({ viewHtml, flows: createCoffeeShopFlows({ shop }) }),
  )
  const url = new URL('http://localhost:4102/mcp')

  return {
    app,
    shop,
    connect: async ({
      customer = 'alex',
      ...options
    }: HostOptions & { customer?: string } = {}) => {
      const client = createHost(options)
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { host: url.host, [DEMO_USER_HEADER]: customer } },
          fetch: async (input, init) => app.request(input, init),
        }),
      )
      return client
    },
  }
}

export function call(
  client: Client,
  name: string,
  input: Record<string, unknown> = {},
): Promise<CallToolResult> {
  return client.callTool({ name, arguments: input })
}

export function textOf({ content }: CallToolResult): string {
  return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

export function snapshotOf({ structuredContent }: CallToolResult): FlowSnapshot {
  return structuredContent as unknown as FlowSnapshot
}

export function errorOf({ isError, structuredContent }: CallToolResult): FlowErrorPayload {
  if (!isError) throw new Error(`Not an error: ${JSON.stringify(structuredContent)}`)
  return structuredContent as unknown as FlowErrorPayload
}
