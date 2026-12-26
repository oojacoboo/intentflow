import { createShopFlows } from '@intentflow/coffee-shop/flows/registry.ts'
import { createShopClient } from '@intentflow/coffee-shop/shop/client.ts'
import { keywordMatcher } from '@intentflow/core/runtime'
import { agUiAgent, createFlowClient, type FlowClient } from '@intentflow/react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fetch as expoFetch } from 'expo/fetch'

/**
 * Where the shop's server is, without a path
 *
 * The iPhone simulator reaches the Mac it runs on as localhost. The README says what else needs another one.
 */
const serverUrl = (process.env.EXPO_PUBLIC_SHOP_URL || 'http://localhost:4101').replace(/\/$/, '')

const healthTimeoutMs = 2000

/** The `fetch` of Expo, which streams. Its answer lacks parts of a Response that nothing here uses */
const fetch = (url: string, init: RequestInit) =>
  expoFetch(url, init) as unknown as Promise<Response>

/** Runs the shop's Flows in this app. Resolves once what the device kept of the conversation is there */
export async function connect(): Promise<FlowClient> {
  const hasModel = await asksModel()
  const client = createFlowClient({
    registry: createShopFlows(createShopClient({ url: serverUrl, fetch })),
    // The server signs everybody in as Alex, and checks each request by itself
    session: { userId: 'alex' },
    ...(hasModel
      ? {
          agent: agUiAgent({
            url: `${serverUrl}/agent`,
            fetch,
            // Expo's hands back a redirect, where a browser's hides it
            fetchHonorsManualRedirect: true,
          }),
        }
      : { matcher: keywordMatcher() }),
    storage: AsyncStorage,
    storageKey: 'coffee-shop',
  })
  await untilLoaded(client)
  return client
}

/** Whether a model answers, as the server says it. Keywords are matched in the app, so they need no server */
async function asksModel(): Promise<boolean> {
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(), healthTimeoutMs)
  try {
    const response = await fetch(`${serverUrl}/health`, { signal: limit.signal })
    if (!response.ok) return false
    const { agent } = (await response.json()) as { agent?: string }
    return agent !== undefined && agent !== 'keywords'
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** The status is `running` until the storage has answered. A Flow that opens its child again takes longer */
function untilLoaded(client: FlowClient): Promise<void> {
  const isLoaded = () => {
    const { status, messages } = client.getState()
    return status === 'idle' || messages.length > 0
  }
  return new Promise((resolve) => {
    if (isLoaded()) {
      resolve()
      return
    }
    const unsubscribe = client.subscribe(() => {
      if (!isLoaded()) return
      unsubscribe()
      resolve()
    })
  })
}
