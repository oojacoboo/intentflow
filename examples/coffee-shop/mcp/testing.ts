import type { FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import type { FlowRecord } from '@intentflow/core/runtime'
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type ClientCapabilities,
  type ElicitRequest,
  type ElicitResult,
} from '@modelcontextprotocol/client'
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { openServer, shopUrl } from '../server/testing.ts'
import { DEMO_USER_HEADER } from '../shop/customer.ts'
import { createMcpApp } from './app.ts'
import { createCoffeeShopMcp } from './server.ts'

export interface HostOptions {
  /** How the user answers when the server asks them to confirm. Without it, the host cannot ask */
  answer?: (question: ElicitRequest['params']) => ElicitResult
  /** Defaults to true */
  showsViews?: boolean
}

/** An MCP host with the capabilities of Claude: it shows views, and asks the user where the test answers */
export function createHost({ answer, showsViews = true }: HostOptions = {}): Client {
  const capabilities: ClientCapabilities = {
    ...(showsViews && { extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } } }),
    ...(answer && { elicitation: { form: {} } }),
  }
  const client = new Client(
    { name: 'test host', version: '1.0.0' },
    { capabilities, versionNegotiation: { mode: 'auto' } },
  )
  if (answer) client.setRequestHandler('elicitation/create', ({ params }) => answer(params))
  return client
}

/** The MCP server as it runs over HTTP, and the shop that it asks, without a socket for either */
export function openMcpServer(viewHtml = '<!doctype html><title>View</title>') {
  const server = openServer()
  const mcpApp = createMcpApp(createCoffeeShopMcp({ viewHtml, shopUrl, fetch: server.fetch }))
  const url = new URL('http://localhost:4102/mcp')

  return {
    ...server,
    mcpApp,
    connect: async ({
      customer = 'alex',
      ...options
    }: HostOptions & { customer?: string } = {}) => {
      const client = createHost(options)
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { host: url.host, [DEMO_USER_HEADER]: customer } },
          fetch: async (input, init) => mcpApp.request(input, init),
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

/** Calls a tool as a model does that is sure of it and leaves nothing out, unless the input says something else */
export const callSurely = (
  client: Client,
  name: string,
  input: Record<string, unknown> = {},
): Promise<CallToolResult> => call(client, name, { unmatched: [], ...input, confidence: 1 })

export function textOf({ content }: CallToolResult): string {
  return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

export function snapshotOf({ _meta }: CallToolResult): FlowSnapshot {
  return _meta?.['ing.intentflow/flow'] as FlowSnapshot
}

/** The error that a card gets. A host without cards has only the text */
export function errorOf({ isError, structuredContent }: CallToolResult): FlowErrorPayload {
  if (!isError) throw new Error(`Not an error: ${JSON.stringify(structuredContent)}`)
  return structuredContent as unknown as FlowErrorPayload
}

/** What a result gives the card and hides from the model */
export interface CardMeta {
  token: string
  records: FlowRecord[]
  server: string
  replaces?: string
}

export function cardOf({ _meta }: CallToolResult): CardMeta {
  return _meta?.['ing.intentflow/view'] as CardMeta
}
