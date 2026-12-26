import type { ElicitResult } from '@modelcontextprotocol/client'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { ada, createCoffeeShop, viewHtml } from './coffee.test.fixture.ts'
import {
  connectHttp,
  sessionFromToken,
  withSureReading,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import { createMcpServer, type FlowMcpServerFactory, type McpServerOptions } from './index.ts'

/** The MCP server of a coffee shop */
export function createShop(options: Partial<McpServerOptions> = {}) {
  const shop = createCoffeeShop()
  const mcp = createMcpServer({
    registry: shop.registry,
    name: 'Coffee Shop',
    version: '1.0.0',
    resolveSession: sessionFromToken,
    view: { html: viewHtml },
    ...options,
  })
  return { ...shop, mcp, connect: (connection?: ConnectOptions) => connectHttp(mcp, connection) }
}

/** What the user answers when they agree */
export const accept = (): ElicitResult => ({ action: 'accept', content: { confirm: true } })

interface HandMadeCall {
  name: string
  input: object
  /** The rest of the parameters, such as an answer to a question */
  params?: object
  session?: { userId?: string }
}

/** Speaks the protocol by hand, to send what an honest host would not */
export function speakByHand(mcp: FlowMcpServerFactory) {
  const handler = createMcpHandler(mcp)
  return async ({ name, input, params, session = ada }: HandMadeCall) => {
    const body = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: withSureReading(name, input),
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
      { authInfo: { token: 't', clientId: 'c', scopes: [], extra: { session } } },
    )
    const text = await response.text()
    const json = text.startsWith('{') ? text : (/^data: (\{.*\})$/m.exec(text)?.[1] ?? '{}')
    const { result = {} } = JSON.parse(json) as { result?: SpokenResult }
    return result
  }
}

interface SpokenResult {
  resultType?: string
  requestState?: string
  inputRequests?: { confirm: { params: { message: string } } }
  isError?: boolean
  structuredContent?: { [key: string]: unknown; code?: string; state?: string }
  content?: { text: string }[]
}

/** What a host sends back with the same call when the user says yes */
export const yesTo = ({ requestState }: SpokenResult) => ({
  requestState,
  inputResponses: { confirm: accept() },
})
