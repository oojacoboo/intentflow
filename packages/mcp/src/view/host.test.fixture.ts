import { AppBridge, type McpUiHostContext } from '@modelcontextprotocol/ext-apps/app-bridge'
import {
  InMemoryTransport,
  type CallToolRequest,
  type CallToolResult,
  type Client,
} from '@modelcontextprotocol/client'
import { vi } from 'vitest'

type ToolCall = CallToolRequest['params']

export interface HostOptions {
  /** Connected to the MCP server; the host passes the tool calls of the view on to it */
  client: Client
  context?: McpUiHostContext
  /** Whether the host takes news for the model. Defaults to true */
  takesModelContext?: boolean
  /** Set for a host that keeps the state of its views */
  viewState?: { maxBytes: number; readOnly?: boolean }
  /** What the host kept of this view the last time */
  keptState?: Record<string, unknown> | null
}

/** The host's side of the iframe, with the bridge that real hosts are built with */
export async function createHost({
  client,
  context,
  takesModelContext = true,
  viewState,
  keptState = null,
}: HostOptions) {
  const [hostSide, viewSide] = InMemoryTransport.createLinkedPair()
  const bridge = new AppBridge(
    null,
    { name: 'test host', version: '1.0.0' },
    {
      serverTools: {},
      message: { text: {} },
      ...(takesModelContext && { updateModelContext: { text: {} } }),
      ...(viewState && { viewState }),
    },
    { hostContext: { ...context, ...(viewState && { viewState: keptState }) } },
  )
  const isInitialized = new Promise<void>((resolve) => {
    bridge.addEventListener('initialized', () => resolve())
  })
  /** The calls of the view for a tool, in their order */
  const calls: ToolCall[] = []
  const toServer = (call: ToolCall): Promise<CallToolResult> => client.callTool(call)
  let answerCall = toServer
  bridge.oncalltool = async (call) => {
    calls.push(call)
    return answerCall(call)
  }
  /** What the host was told for its model, latest last */
  const modelContext: string[] = []
  bridge.onupdatemodelcontext = async ({ content = [] }) => {
    modelContext.push(content.map((block) => (block.type === 'text' ? block.text : '')).join())
    return {}
  }
  const states: unknown[] = []
  bridge.onsetviewstate = async ({ state }) => {
    states.push(state)
    return {}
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
    calls,
    /** Stands between the view and the MCP server from now on */
    answerCalls(answer: (call: ToolCall, pass: typeof toServer) => Promise<CallToolResult>) {
      answerCall = (call) => answer(call, toServer)
    },
    modelContext,
    /** What the view had the host keep, latest last */
    states,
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
