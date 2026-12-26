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
import { RUN_TOOL, VIEW_META_KEY, type RunAnswer, type ViewMeta } from './ui-protocol.ts'

export interface ConnectOptions {
  /** Who the access token belongs to; read by `sessionFromToken` */
  session?: Session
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
    extra: { session: options.session ?? {} },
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

/** What a model sends that is sure of its call, unless the input says something else */
export const withSureReading = (name: string, input: object): Record<string, unknown> =>
  name === RUN_TOOL
    ? { ...input }
    : { unmatched: [], ...input, confidence: 'confidence' in input ? input.confidence : 1 }

export function call(
  client: Client,
  name: string,
  input: Record<string, unknown> = {},
  _meta?: Record<string, unknown>,
): Promise<CallToolResult> {
  return client.callTool({
    name,
    arguments: withSureReading(name, input),
    ...(_meta && { _meta }),
  })
}

export function textOf({ content }: CallToolResult): string {
  return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

export function snapshotOf({ structuredContent }: CallToolResult): FlowSnapshot {
  return structuredContent as unknown as FlowSnapshot
}

/** What the result gives the view and hides from the model */
export function viewOf({ _meta }: CallToolResult): ViewMeta | undefined {
  return _meta?.[VIEW_META_KEY] as ViewMeta | undefined
}

/** What the view gets back from `flow_ui_run` */
export function runAnswerOf({ structuredContent }: CallToolResult) {
  return structuredContent as unknown as Extract<RunAnswer, { result: unknown }> &
    Extract<RunAnswer, { error: unknown }>
}
