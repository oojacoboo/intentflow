import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createMcpServer, type FlowMcpServerFactory, type McpCaller } from '@intentflow/mcp'
import type { FlowServer } from '@intentflow/server'
import { createCoffeeShopFlows } from '../server/registry.ts'
import type { ProgramRuns } from '../server/program/runs.ts'
import { demoSession, resolveDemoSession } from '../server/session.ts'
import { findUsualOrder, usualOrderTool } from '../server/usual-order.ts'

export interface CoffeeShopMcpOptions {
  /** The page that shows the Flows inside an MCP host */
  viewHtml: string
  /** Defaults to a shop without orders */
  flows?: FlowServer
  /** The programs that answer on the shop's web page, which act in the conversation they answer in */
  runs?: ProgramRuns
}

/** Serves the Flows of the coffee shop to an MCP host, for the HTTP and the stdio server alike */
export function createCoffeeShopMcp({
  viewHtml,
  flows = createCoffeeShopFlows(),
  runs,
}: CoffeeShopMcpOptions): FlowMcpServerFactory {
  // Over stdio there is no request, and whoever started the server is the demo customer
  const resolveSession = ({ request }: McpCaller) =>
    request ? (runs?.find(request)?.session ?? resolveDemoSession(request)) : demoSession()
  const createServer = createMcpServer({
    flows,
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession,
    resolveThread: ({ request }) => request && runs?.find(request)?.threadId,
    view: { html: viewHtml },
  })

  return async (connection) => {
    const server = await createServer(connection)
    const { name, title, description } = usualOrderTool
    const session = resolveSession({ request: connection?.requestInfo })
    server.registerTool(name, { title, description, annotations: { readOnlyHint: true } }, () => {
      const usualOrder = { ...findUsualOrder(session) }
      return {
        content: [{ type: 'text', text: JSON.stringify(usualOrder) }],
        structuredContent: usualOrder,
      }
    })
    return server
  }
}

/** The page that `build:view` made, from another place when `MCP_VIEW_FILE` names one */
export async function readView(
  file = process.env['MCP_VIEW_FILE'] ??
    fileURLToPath(new URL('../dist/view/index.html', import.meta.url)),
): Promise<string> {
  try {
    return await readFile(file, 'utf8')
  } catch (cause) {
    throw new Error(
      `The page that shows Flows in an MCP host is missing: ${file}. Run "make build" in the root of the repo to build it.`,
      { cause },
    )
  }
}
