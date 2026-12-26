import type { FlowStorage } from '@intentflow/core/runtime'
import { keywordMatcher } from '@intentflow/core/runtime'
import { agUiAgent, createFlowClient, type FlowClient } from '@intentflow/react'
import { createShopFlows } from '../flows/registry.ts'
import type { Health } from '../server/app.ts'
import { createShopClient } from '../shop/client.ts'
import { createRecorder, type Recorder } from './inspector/recorder.ts'

/** Who answers, as the server says it; undefined when it does not say so in time */
export async function readHealth(): Promise<Health | undefined> {
  try {
    const response = await fetch('/health', { signal: AbortSignal.timeout(2000) })
    return response.ok ? ((await response.json()) as Health) : undefined
  } catch {
    return undefined
  }
}

/** Whether there is a model to ask. Keywords are matched in the page, so they need nothing of the server */
export const hasModel = (health: Health | undefined): boolean =>
  health !== undefined && health.agent !== 'keywords'

export interface ConnectionOptions {
  health?: Health
  /** Where the server is; empty for the page's own origin, from which Vite passes requests on */
  url?: string
  fetch?: (url: string, init: RequestInit) => Promise<Response>
  /** Where the conversation and its Flows outlast a reload */
  storage?: FlowStorage
}

export interface Connection {
  client: FlowClient
  recorder: Recorder
}

/** Runs the shop's Flows in this page. The shop is asked for what only it knows, and the model for what is written */
export function connectShop({
  health,
  url = '',
  fetch = (address, init) => globalThis.fetch(address, init),
  storage,
}: ConnectionOptions = {}): Connection {
  const recorder = createRecorder(fetch)
  const client = createFlowClient({
    registry: createShopFlows(createShopClient({ url, fetch: recorder.fetchFromApi })),
    // The server signs everybody in as Alex, and checks each request by itself
    session: { userId: 'alex' },
    ...(hasModel(health)
      ? { agent: agUiAgent({ url: `${url}/agent`, fetch: recorder.fetchFromModel }) }
      : { matcher: keywordMatcher() }),
    storage,
    storageKey: 'coffee-shop',
    onDecision: recorder.judge,
  })
  return { client: recorder.watch(client), recorder }
}
