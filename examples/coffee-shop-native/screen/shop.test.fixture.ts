import { vi } from 'vitest'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** A step of a model behind the shop's endpoint, as far as a test here needs it */
export interface ModelStep {
  messages: readonly { role: string; content?: string }[]
  signal: AbortSignal
  write: (text: string) => void
  call: (toolName: string, input: unknown) => void
}

export interface ShopOptions {
  /** Answers instead of the keywords in the app */
  model?: { run: (step: ModelStep) => Promise<void> }
}

/**
 * The shop's server in this process, as its own tests have it
 *
 * Its types can't be read here: they are written for Node, whose Response and ReadableStream are not the ones of
 * React Native. An import by name at run time keeps the two apart.
 */
export interface Shop {
  fetch: Fetch
  /** Every request so far, oldest first */
  requests: readonly {
    url: string
    method: string
    headers: { get: (name: string) => string | null }
  }[]
  /** Takes each request to the shop. A test can lose it, or its answer */
  network: {
    current: (
      request: { url: string; method: string },
      send: () => Promise<Response>,
    ) => Promise<Response>
  }
  /** Turns the shop's clock */
  pass: (seconds: number) => void
}

interface ShopTesting {
  openServer: (options: { model?: () => ShopOptions['model'] }) => Shop
}

const { openServer } = await vi.importActual<ShopTesting>(
  '@intentflow/coffee-shop/server/testing.ts',
)

/** The shop's own server, asked over HTTP requests that never leave the process */
export function openShop({ model }: ShopOptions = {}): Shop {
  return openServer(model ? { model: () => model } : {})
}
