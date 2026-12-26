import { serve } from '@hono/node-server'
import { createMcpApp } from '../mcp/app.ts'
import { createCoffeeShopMcp, readView } from '../mcp/server.ts'
import type { ChosenAgent } from './agent.ts'
import { createApp } from './app.ts'
import type { ProgramRuns } from './program/runs.ts'
import { createCoffeeShopFlows } from './registry.ts'

export interface ServeOptions {
  chosen: ChosenAgent
  /** Of the endpoint for the shop's web page */
  port: number
  mcpPort: number
  runs?: ProgramRuns
}

/** Opens one shop to its web page and to MCP hosts, so an order made in one is there in the other */
export async function serveCoffeeShop({
  chosen,
  port,
  mcpPort,
  runs,
}: ServeOptions): Promise<void> {
  const viewHtml = await readView()
  const flows = createCoffeeShopFlows({ agent: chosen.agent })
  const mcp = createCoffeeShopMcp({ viewHtml, flows, runs })

  serve({ fetch: createApp({ flows, chosen }).fetch, port }, () => {
    console.log(`Coffee shop on port ${port}, at /agent. Answered by: ${chosen.description}`)
  })
  serve({ fetch: createMcpApp(mcp, runs).fetch, port: mcpPort }, () => {
    console.log(`The same shop for MCP hosts on port ${mcpPort}, at /mcp`)
  })
}
