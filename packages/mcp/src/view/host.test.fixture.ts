import { AppBridge, type McpUiHostContext } from '@modelcontextprotocol/ext-apps/app-bridge'
import { InMemoryTransport, type CallToolResult, type Client } from '@modelcontextprotocol/client'
import { vi } from 'vitest'

export interface HostOptions {
  /** Connected to the MCP server; the host passes the tool calls of the view on to it */
  client: Client
  context?: McpUiHostContext
  /** What the host showed the model of the Flow, latest last */
  modelContext?: string[]
}

/** The host's side of the iframe, with the bridge that real hosts are built with */
export async function createHost({ client, context, modelContext }: HostOptions) {
  const [hostSide, viewSide] = InMemoryTransport.createLinkedPair()
  const bridge = new AppBridge(
    client,
    { name: 'test host', version: '1.0.0' },
    {
      serverTools: {},
      message: { text: {} },
      ...(modelContext && { updateModelContext: { text: {} } }),
    },
    { hostContext: context ?? {} },
  )
  const isInitialized = new Promise<void>((resolve) => {
    bridge.addEventListener('initialized', () => resolve())
  })
  if (modelContext) {
    bridge.onupdatemodelcontext = async ({ content = [] }) => {
      modelContext.push(content.map((block) => (block.type === 'text' ? block.text : '')).join())
      return {}
    }
  }
  const messages: unknown[] = []
  let isRefusing = false
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- a request handler; no event has its name
  bridge.onmessage = async (message) => {
    if (isRefusing) return { isError: true }
    messages.push(message)
    return {}
  }
  await bridge.connect(hostSide)
  return {
    bridge,
    /** Give it to the view */
    transport: viewSide,
    /** What the view said in the conversation for the user */
    messages,
    refuseMessages() {
      isRefusing = true
    },
    /** Sends the result of the tool call that the view is for, once the view listens */
    async show(result: CallToolResult): Promise<void> {
      await isInitialized
      await bridge.sendToolInput({ arguments: {} })
      await bridge.sendToolResult(result)
    },
  }
}

/** The part of a browser that jsdom lacks and the size reports of a view need */
export function stubResizeObserver(): void {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
}
