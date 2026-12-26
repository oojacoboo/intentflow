import { HttpAgent, type AbstractAgent } from '@ag-ui/client'
import type { Health } from '../server/app.ts'

/** The server, which Vite passes these requests on to */
export const connectAgent = (): AbstractAgent => new HttpAgent({ url: '/agent' })

/** What answers on the server; undefined when it does not say in time, as the shop works without it */
export async function readHealth(): Promise<Health | undefined> {
  try {
    const response = await fetch('/health', { signal: AbortSignal.timeout(2000) })
    return response.ok ? ((await response.json()) as Health) : undefined
  } catch {
    return undefined
  }
}
