import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  FlowError,
  type FlowContext,
  type FlowProps,
  type FlowSnapshot,
  type Session,
} from '@intentflow/core'
import { createMcpServer, type FlowMcpServerFactory, type McpCaller } from '@intentflow/mcp'
import type { CancelOrderFlow } from '../flows/order/cancel/definition.ts'
import type { PlaceOrderFlow } from '../flows/order/place/definition.ts'
import { createShopFlows } from '../flows/registry.ts'
import { describeForModel } from '../flows/shared/for-model.ts'
import { lineText, refundText } from '../flows/shared/format.ts'
import {
  connectToShop,
  demoSession,
  resolveDemoSession,
  type ConnectToShop,
} from '../server/session.ts'
import { findUsualOrder, usualOrderTool } from '../server/usual-order.ts'
import type { ShopClientOptions } from '../shop/client.ts'
import { formatMoney } from '../shop/money.ts'
import { requestedItem, statusNames, totalOf } from '../shop/order.ts'

export interface CoffeeShopMcpOptions extends Pick<ShopClientOptions, 'fetch'> {
  /** The page that shows the Flows inside an MCP host */
  viewHtml: string
  /** Where the shop's API is, such as `http://127.0.0.1:4101` */
  shopUrl: string
  /** Signs what a card needs to call the server. Without one, a card works only in the process that made it */
  secret?: string
}

/** Over stdio there is no request, and whoever started the server is the demo customer */
const resolveSession = ({ request }: McpCaller): Session =>
  request ? resolveDemoSession(request) : demoSession()

/** Serves the Flows of the coffee shop to an MCP host, for the HTTP and the stdio server alike */
export function createCoffeeShopMcp({
  viewHtml,
  shopUrl,
  secret,
  fetch,
}: CoffeeShopMcpOptions): FlowMcpServerFactory {
  const connect = connectToRunningShop({ url: shopUrl, fetch })
  const createServer = createMcpServer({
    registry: (caller) => createShopFlows(connect(resolveSession(caller))),
    // The same in every process, because the cards of a conversation find each other by it
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession,
    view: { html: viewHtml },
    secret,
    describeFlow: describeOrder,
    describeForModel,
    instructions:
      'Friendly Face is the example shop of IntentFlow. The user runs it on their own computer and knows that it is a demo, where no real money is charged and no coffee is made. Its orders are for pickup.',
  })

  return async (connection) => {
    const server = await createServer(connection)
    const { name, title, description } = usualOrderTool
    const shop = connect(resolveSession({ request: connection?.requestInfo }))
    const annotations = { readOnlyHint: true }
    server.registerTool(name, { title, description, annotations }, async ({ mcpReq }) => {
      const usualOrder = { ...(await findUsualOrder(shop, { signal: mcpReq.signal })) }
      return {
        content: [{ type: 'text', text: JSON.stringify(usualOrder) }],
        structuredContent: usualOrder,
      }
    })
    return server
  }
}

/**
 * What a customer agrees to when they place an order: every line, what it costs, and how it is paid. When they cancel
 * one: which order, how far it is, and where the money goes
 *
 * The question is about nothing else then, so whatever an order gains has to be named here too.
 */
function describeOrder({ intentId, props, context }: FlowSnapshot): string | undefined {
  if (intentId === 'order.cancel') {
    const { order } = props as FlowProps<CancelOrderFlow>
    const ordered = order.lines.map(lineText).join('; ')
    return `Order ${order.id} (${statusNames[order.status]}): ${ordered}. ${refundText(order)}`
  }
  if (intentId !== 'order.place') return undefined
  const { paymentMethods } = props as FlowProps<PlaceOrderFlow>
  const { lines, paymentMethodId } = context as unknown as FlowContext<PlaceOrderFlow>
  const paidWith = paymentMethods.find(({ id }) => id === paymentMethodId)?.label
  const ordered = lines.map((line) => lineText({ ...line, ...requestedItem(line) })).join('; ')
  return `${ordered}. Total ${formatMoney(totalOf(lines))}, paid with ${paidWith}.`
}

/** The client puts its own words around whatever its `fetch` throws. These take them off */
function unwrap(error: unknown): never {
  throw error instanceof FlowError && error.cause instanceof FlowError ? error.cause : error
}

/** Asks the shop, and says how to start it when nothing answers at its address */
function connectToRunningShop({
  url,
  fetch = (address, init) => globalThis.fetch(address, init),
}: Pick<ShopClientOptions, 'url' | 'fetch'>): ConnectToShop {
  const connect = connectToShop({
    url,
    async fetch(address, init) {
      try {
        return await fetch(address, init)
      } catch (cause) {
        const message = 'The shop is not running. Start it with `make start`.'
        throw new FlowError('SERVICE_UNAVAILABLE', message, { cause })
      }
    },
  })
  return (session) => {
    const shop = connect(session)
    return {
      getCustomer: (...given) => shop.getCustomer(...given).catch(unwrap),
      placeOrder: (...given) => shop.placeOrder(...given).catch(unwrap),
      findOrder: (...given) => shop.findOrder(...given).catch(unwrap),
      cancelOrder: (...given) => shop.cancelOrder(...given).catch(unwrap),
    }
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
