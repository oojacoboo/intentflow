import type { FlowSnapshot, Session } from '@intentflow/core'
import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type ClientCapabilities,
  type ElicitRequest,
  type ElicitResult,
} from '@modelcontextprotocol/client'
import { EXTENSION_ID, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { createMcpHandler } from '@modelcontextprotocol/server'
import type { FlowMcpServerFactory } from './mcp-server.ts'
import { VIEW_TOKENS_META_KEY } from './ui-protocol.ts'

export interface ConnectOptions {
  /** Who the access token belongs to; read by `sessionFromToken` */
  session?: Session
  /** The thread the access token is for; read by `threadFromToken` */
  thread?: string
  /** How the user answers a confirmation. Without it the host cannot ask */
  answer?: (request: ElicitRequest['params']) => ElicitResult | Promise<ElicitResult>
  /** Hears every answer of the server as the host receives it */
  onMessage?: (text: string) => void
  /** Whether the host has MCP Apps. Defaults to true */
  showsViews?: boolean
}

function createClient(
  { answer, showsViews = true }: ConnectOptions,
  mode: 'auto' | 'legacy',
): Client {
  const capabilities: ClientCapabilities = {
    ...(answer && { elicitation: { form: {} } }),
    ...(showsViews && { extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } } }),
  }
  const client = new Client(
    { name: 'test host', version: '1.0.0' },
    { capabilities, versionNegotiation: { mode } },
  )
  if (answer) client.setRequestHandler('elicitation/create', ({ params }) => answer(params))
  return client
}

/** A host that speaks the current revision over HTTP, without a socket */
export async function connectHttp(
  factory: FlowMcpServerFactory,
  options: ConnectOptions = {},
  mode: 'auto' | 'legacy' = 'auto',
): Promise<Client> {
  const handler = createMcpHandler(factory)
  const authInfo = {
    token: 'token',
    clientId: 'host',
    scopes: [],
    extra: { session: options.session ?? {}, thread: options.thread },
  }
  const client = createClient(options, mode)
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://shop.test/mcp'), {
      async fetch(url, init) {
        const response = await handler.fetch(new Request(url, init), { authInfo })
        if (!options.onMessage) return response
        const text = await response.text()
        options.onMessage(text)
        return new Response(text || null, response)
      },
    }),
  )
  return client
}

/** A host from before the current revision, on one lasting connection such as stdio */
export async function connectInMemory(
  factory: FlowMcpServerFactory,
  options: ConnectOptions = {},
): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const server = await factory()
  await server.connect(serverSide)
  const client = createClient(options, 'legacy')
  await client.connect(clientSide)
  return client
}

/** The `resolveSession` that goes with `connectHttp` */
export const sessionFromToken = ({ authInfo }: { authInfo?: { extra?: object } }): Session =>
  (authInfo?.extra as { session?: Session } | undefined)?.session ?? {}

/** The `resolveThread` that goes with `connectHttp` */
export const threadFromToken = ({ authInfo }: { authInfo?: { extra?: object } }) =>
  (authInfo?.extra as { thread?: string } | undefined)?.thread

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

export function viewTokensOf({ _meta }: CallToolResult): Record<string, string> {
  return (_meta?.[VIEW_TOKENS_META_KEY] ?? {}) as Record<string, string>
}
