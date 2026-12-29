import { serve } from '@hono/node-server'
import { createMcpApp } from '../mcp/app.ts'
import { readSecret } from '../mcp/secret.ts'
import { createCoffeeShopMcp, readView } from '../mcp/server.ts'
import { createShop } from '../shop/shop.ts'
import type { ChosenAgent } from './agent.ts'
import { createApp } from './app.ts'
import type { ProgramRuns } from './program/runs.ts'

export interface ServeOptions {
  chosen: ChosenAgent
  /** Of the shop's API and the model's endpoint */
  port: number
  mcpPort: number
  runs?: ProgramRuns
}

/**
 * A number with four digits that goes up each second, and starts over after more than two hours
 *
 * The orders are gone when the server starts again, and a page keeps its cards. With the same numbers, an old card would
 * show a new order.
 */
const numberOfNow = () => 1001 + (Math.floor(Date.now() / 1000) % 8000)

/** Opens one shop to its web page and to MCP hosts, so an order made in one is there in the other */
export async function serveCoffeeShop({
  chosen,
  port,
  mcpPort,
  runs,
}: ServeOptions): Promise<void> {
  const mcpOptions = {
    viewHtml: await readView(),
    shopUrl: `http://127.0.0.1:${port}`,
    secret: await readSecret(),
  }
  const app = createApp({ shop: createShop({ firstNumber: numberOfNow() }), chosen, runs })

  serve({ fetch: app.fetch, port }, () => {
    console.log(`Coffee shop on port ${port}, at /api. Answered by: ${chosen.description}`)
  })
  serve({ fetch: createMcpApp(createCoffeeShopMcp(mcpOptions)).fetch, port: mcpPort }, () => {
    console.log(`The same shop for MCP hosts on port ${mcpPort}, at /mcp`)
  })
}
