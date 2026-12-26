import { flowErrorPayloadSchema, flowSnapshotSchema, SNAPSHOT_VERSION } from '@intentflow/core'
import {
  createFlowClient,
  FlowHost,
  IntentFlowProvider,
  useIntentFlow,
  type ClientRegistry,
  type FlowFallbacks,
  type FlowHostProps,
} from '@intentflow/react'
import type { CallToolResult, Transport } from '@modelcontextprotocol/client'
import { App, PostMessageTransport } from '@modelcontextprotocol/ext-apps'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBridgeTransport } from './bridge-transport.ts'
import { applyHostContext } from './host-context.ts'

export interface FlowViewOptions {
  /** The component of each Flow, the same one as on the web */
  registry: ClientRegistry
  /**
   * Presents each Flow. Leave it out for most views: the page is as high as its content, so a modal
   * or a sheet has no room to open over
   */
  container?: FlowHostProps['container']
  fallbacks?: FlowFallbacks
  /** Where to render. Defaults to the element with the id `root`, or a new one in the body */
  element?: Element
  /** The way to the host. Defaults to the window that embeds this one */
  transport?: Transport
}

export interface FlowView {
  unmount: () => void
}

/** Shows the Flow that a tool call opened, inside the MCP host that made the call */
export function mountFlowView(options: FlowViewOptions): FlowView {
  const { registry, container, fallbacks } = options
  const root = createRoot(options.element ?? findElement())
  // The version tells the host which snapshots this view reads
  const app = new App(
    { name: 'intentflow-view', version: `${SNAPSHOT_VERSION}.0.0` },
    {},
    // Left to itself, the app would report sizes for as long as the page lives
    { autoResize: false },
  )
  const { transport, open } = createBridgeTransport(app)
  const { client, receive } = createFlowClient(transport)
  let isConnected = false
  let isOpen = false
  let isStopped = false
  let stopResizing: (() => void) | undefined

  /** The connection may still fail or answer after the view is gone */
  function render(content: ReactNode): void {
    if (!isStopped) root.render(content)
  }

  function show(): void {
    if (!isConnected || !isOpen) return
    render(
      <IntentFlowProvider
        client={client}
        registry={registry}
        platform="mcp"
        fallbacks={fallbacks}
        // A conversation that is opened again brings the old result, and the Flow has moved on since
        syncOnMount
      >
        <OpenFlows container={container} />
      </IntentFlowProvider>,
    )
  }

  function showResult(result: CallToolResult): void {
    if (result.isError) {
      const { data: error } = flowErrorPayloadSchema.safeParse(result.structuredContent)
      render(<Failure>{error?.message ?? 'This could not be opened.'}</Failure>)
      return
    }
    const { data: snapshot, error } = flowSnapshotSchema.safeParse(result.structuredContent)
    if (!snapshot) {
      console.error('The tool result holds no Flow that this view can read', error)
      render(<Failure>This could not be shown.</Failure>)
      return
    }
    open(snapshot, result)
    receive({ type: 'flow', snapshot })
    isOpen = true
    show()
  }

  /** The model may have acted while the page was in the background, and nothing tells the view */
  function refresh(): void {
    if (isConnected && isOpen && document.visibilityState === 'visible') void client.sync()
  }

  function stop(): void {
    if (isStopped) return
    isStopped = true
    stopResizing?.()
    document.removeEventListener('visibilitychange', refresh)
    root.unmount()
  }

  // The host sends the result once, so all of this has to be in place before connecting
  app.ontoolresult = showResult
  app.ontoolcancelled = () => render(<Notice>This was cancelled.</Notice>)
  app.onhostcontextchanged = applyHostContext
  app.onteardown = () => {
    stop()
    return {}
  }
  document.addEventListener('visibilitychange', refresh)
  render(<Notice>Loading</Notice>)

  app
    .connect(options.transport ?? new PostMessageTransport(window.parent, window.parent))
    .then(() => {
      if (isStopped) return
      applyHostContext(app.getHostContext() ?? {})
      stopResizing = app.setupSizeChangedNotifications()
      isConnected = true
      show()
    })
    .catch((error: unknown) => {
      console.error('The view could not connect to its host', error)
      render(<Failure>This could not be shown.</Failure>)
    })

  return {
    unmount() {
      stop()
      // A size that was measured before still goes out with the next frame
      requestAnimationFrame(() => void app.close())
    },
  }
}

function OpenFlows({ container }: Pick<FlowHostProps, 'container'>) {
  const { flows, errors } = useIntentFlow()
  return (
    <>
      {errors[''] && <Failure>{errors[''].message}</Failure>}
      {flows.length > 0 ? <FlowHost container={container} /> : <Notice>This has ended.</Notice>}
    </>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return <output>{children}</output>
}

function Failure({ children }: { children: ReactNode }) {
  return <p role="alert">{children}</p>
}

function findElement(): Element {
  return document.getElementById('root') ?? document.body.appendChild(document.createElement('div'))
}
