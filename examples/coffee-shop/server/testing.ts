import type { FlowError, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import {
  createFlowClient,
  keywordMatcher,
  type Decision,
  type FlowClientEvent,
  type FlowRecord,
} from '@intentflow/core/runtime'
import { agUiAgent } from '@intentflow/react'
import type { ModelAgent } from '@intentflow/server'
import { createShopFlows } from '../flows/registry.ts'
import { createShopClient } from '../shop/client.ts'
import { DEMO_USER_HEADER } from '../shop/customer.ts'
import { createShop } from '../shop/shop.ts'
import { createApp } from './app.ts'
import type { ProgramRuns } from './program/runs.ts'
import { connectToShop, defaultCustomerId, type ConnectToShop } from './session.ts'

/** Nothing listens here: the requests stay in the process */
export const shopUrl = 'http://localhost:4101'

/** What goes between a client and the shop. A test can lose the request, or its answer */
type Network = (request: Request, send: () => Promise<Response>) => Promise<Response>

export interface CoffeeShopOptions {
  /** Answers on the page, with a way to ask the shop. Defaults to keywords, matched in the page */
  model?: (connect: ConnectToShop) => ModelAgent
  runs?: ProgramRuns
}

/** The shop's server with a clock that the test sets, in this process */
export function openServer({ model, runs }: CoffeeShopOptions = {}) {
  let time = Date.now()
  const shop = createShop({ now: () => time, paymentDelay: 0 })
  const requests: Request[] = []
  const network: { current: Network } = { current: (_request, send) => send() }

  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const request = new Request(url, init)
    // A server gets it from the connection
    request.headers.set('host', new URL(url).host)
    requests.push(request.clone())
    return network.current(request, async () => app.fetch(request))
  }
  const app = createApp({
    shop,
    chosen: model
      ? {
          name: 'anthropic',
          description: 'a stand-in for a model',
          agent: model(connectToShop({ url: shopUrl, fetch })),
        }
      : { name: 'keywords', description: 'keywords' },
    runs,
  })

  return {
    app,
    shop,
    fetch,
    /** Every request so far, oldest first */
    requests,
    network,
    now: () => time,
    pass: (seconds: number) => {
      time += seconds * 1000
    },
  }
}

export type OpenServer = ReturnType<typeof openServer>

/** The page of one customer: a Flow client that asks this server and no other */
export function openPage(
  { fetch, now }: Pick<OpenServer, 'fetch' | 'now'>,
  {
    customerId = defaultCustomerId,
    hasModel = false,
    records,
  }: { customerId?: string; hasModel?: boolean; records?: readonly FlowRecord[] } = {},
) {
  const reported: FlowError[] = []
  const decisions: Decision[] = []
  const headers = { [DEMO_USER_HEADER]: customerId }
  const client = createFlowClient({
    registry: createShopFlows(createShopClient({ url: shopUrl, customerId, fetch })),
    session: { userId: customerId },
    ...(hasModel
      ? { agent: agUiAgent({ url: `${shopUrl}/agent`, headers, fetch }) }
      : { matcher: keywordMatcher() }),
    records,
    now,
    onError: (error) => reported.push(error),
    onDecision: (decision) => decisions.push(decision),
  })

  /** The last one in the feed, of this intent when it is named */
  function flow(intentId?: string): FlowSnapshot {
    const { flows, errors } = client.getState()
    const found = flows.findLast((one) => intentId === undefined || one.intentId === intentId)
    if (!found)
      throw new Error(`No ${intentId ?? 'Flow'}; the errors are ${JSON.stringify(errors)}`)
    return found
  }

  return {
    client,
    reported,
    decisions,
    flow,
    get: (instanceId: string): FlowSnapshot | undefined =>
      client.getState().flows.find((one) => one.instanceId === instanceId),
    errorOf: (instanceId = ''): FlowErrorPayload | undefined =>
      client.getState().errors[instanceId],
    said: (): string[] =>
      client
        .getState()
        .messages.flatMap((message) => (message.role === 'assistant' ? [message.text] : [])),
    /** Opens a Flow as a button does */
    open: async (intentId: string, entities?: Record<string, unknown>): Promise<FlowSnapshot> => {
      await client.invoke(intentId, entities)
      return flow(intentId)
    },
    /** Sends an event as a component does, and returns the Flow after it */
    send: async (instanceId: string, event: string | FlowClientEvent) => {
      await client.send(instanceId, event)
      return client.getState().flows.find((one) => one.instanceId === instanceId)!
    },
  }
}

/** The shop with one customer at its page */
export function openCoffeeShop({
  customerId,
  ...options
}: CoffeeShopOptions & { customerId?: string } = {}) {
  const server = openServer(options)
  return { ...server, ...openPage(server, { customerId, hasModel: options.model !== undefined }) }
}
