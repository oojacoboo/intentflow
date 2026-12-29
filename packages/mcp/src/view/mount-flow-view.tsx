import {
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  SNAPSHOT_VERSION,
  type FlowDefinition,
  type FlowSnapshot,
} from '@intentflow/core'
import {
  FlowHost,
  IntentFlowProvider,
  useCollapsedFlows,
  useIntentFlow,
  type ClientRegistry,
  type FlowFallbacks,
  type FlowHostContainerProps,
  type FlowHostProps,
} from '@intentflow/react'
import type { CallToolResult, Transport } from '@modelcontextprotocol/client'
import { App, PostMessageTransport } from '@modelcontextprotocol/ext-apps'
import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import type { DescribedFor, OwnWords } from '../describe.ts'
import { FLOW_META_KEY, FOR_MODEL_META_KEY, VIEW_META_KEY, viewMetaSchema } from '../ui-protocol.ts'
import { isNotReplaced, startFlowSession, type FlowSession } from './flow-session.ts'
import { applyHostContext } from './host-context.ts'
import { reportNotShown } from './model-context.ts'

export interface FlowViewOptions {
  /** The definitions of the Flows, because their machines run in the view */
  flows: readonly FlowDefinition[]
  /** The component of each Flow, the same one as on the web */
  registry: ClientRegistry
  /**
   * Presents each Flow. Leave it out for most views: the page is as high as its content, so a modal
   * or a sheet has no room to open over
   */
  container?: FlowHostProps['container']
  fallbacks?: FlowFallbacks
  /**
   * Shown above a Flow from the first time it collapses, by the Flow's `collapseOn`
   *
   * Without one, nothing collapses. Whether a view learns of a newer one depends on the host.
   */
  strip?: ComponentType<FlowViewStripProps>
  /**
   * Says what became of a finished Flow once it is closed and none is left, such as an order that was cancelled
   *
   * Without one, and for a Flow that was closed before it was finished, the view says "This has ended."
   */
  ended?: ComponentType<Pick<FlowViewStripProps, 'snapshot'>>
  /** Says what a Flow holds, for the model, once the user did something in it. The function of `createMcpServer` */
  describeForModel?: (snapshot: FlowSnapshot, about: DescribedFor) => string | OwnWords | undefined
  /** Where to render. Defaults to the element with the id `root`, or a new one in the body */
  element?: Element
  /** The way to the host. Defaults to the window that embeds this one */
  transport?: Transport
}

export interface FlowViewStripProps {
  snapshot: FlowSnapshot
  isCollapsed: boolean
  onToggle: () => void
}

export interface FlowView {
  unmount: () => void
}

/**
 * Shows the Flow that a tool call opened, inside the MCP host that made the call
 *
 * The machine of the Flow runs here. Only a hydrator or a handler is asked of the MCP server, through the host.
 */
export function mountFlowView(options: FlowViewOptions): FlowView {
  const { flows, registry, strip, ended, fallbacks } = options
  const container = strip ? withStrip(strip, options.container) : options.container
  const root = createRoot(options.element ?? findElement())
  // The version tells the host which snapshots this view reads
  const app = new App(
    { name: 'intentflow-view', version: `${SNAPSHOT_VERSION}.0.0` },
    {},
    // Left to itself, the app would report sizes for as long as the page lives
    { autoResize: false },
  )
  let isConnected = false
  let isStopped = false
  let result: CallToolResult | undefined
  let session: FlowSession | undefined
  let stopResizing: (() => void) | undefined

  /** The connection may still fail or answer after the view is gone */
  function render(content: ReactNode): void {
    if (!isStopped) root.render(content)
  }

  /** Once there is a result, and the host has said what it can do and what it kept */
  function show(): void {
    if (!isConnected || !result || isStopped) return
    void session?.end()
    session = undefined
    if (result.isError) {
      render(<CallFailure result={result} />)
      return
    }
    const { _meta: hidden } = result
    const { data: snapshot, error } = flowSnapshotSchema.safeParse(hidden?.[FLOW_META_KEY])
    const { data: meta } = viewMetaSchema.safeParse(hidden?.[VIEW_META_KEY])
    session =
      snapshot &&
      startFlowSession({
        app,
        flows,
        snapshot,
        meta,
        describeForModel: options.describeForModel,
      })
    if (!session) {
      const reason = snapshot ? `The view cannot read the Flow "${snapshot.intentId}"` : error
      console.error('The tool result holds no Flow that this view can show', reason)
      render(<Failure>This could not be shown.</Failure>)
      reportNotShown(app)
      return
    }
    const Flows = strip ? CollapsingFlows : OpenFlows
    render(
      <IntentFlowProvider
        client={session.client}
        registry={registry}
        platform="mcp"
        fallbacks={fallbacks}
      >
        <Flows session={session} container={container} ended={ended} />
      </IntentFlowProvider>,
    )
  }

  async function stop(): Promise<void> {
    if (isStopped) return
    isStopped = true
    stopResizing?.()
    root.unmount()
    await session?.end()
  }

  // The host sends the result once, so all of this has to be in place before connecting
  app.ontoolresult = (given) => {
    result = given
    show()
  }
  app.ontoolcancelled = () => render(<Notice>This was cancelled.</Notice>)
  app.onhostcontextchanged = applyHostContext
  app.onteardown = async () => {
    await stop()
    return {}
  }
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
      void stop()
      // A size that was measured before still goes out with the next frame
      requestAnimationFrame(() => void app.close())
    },
  }
}

type CollapsedFlows = ReturnType<typeof useCollapsedFlows>

const CollapsedFlowsContext = createContext<CollapsedFlows | undefined>(undefined)

interface FlowsProps extends Pick<FlowHostProps, 'container'>, Pick<FlowViewOptions, 'ended'> {
  session: FlowSession
}

const useSurroundings = ({ subscribe, getSurroundings }: FlowSession) =>
  useSyncExternalStore(subscribe, getSurroundings)

function CollapsingFlows(props: FlowsProps) {
  const { feed } = useSurroundings(props.session)
  const collapsedFlows = useCollapsedFlows({ feed })
  return (
    <CollapsedFlowsContext value={collapsedFlows}>
      <OpenFlows {...props} />
    </CollapsedFlowsContext>
  )
}

/** Puts the strip inside the container, so that the containers of two Flows stay neighbours */
function withStrip(
  Strip: ComponentType<FlowViewStripProps>,
  Container: FlowHostProps['container'],
): ComponentType<FlowHostContainerProps> {
  return function FlowWithStrip({ children, ...props }) {
    const { instanceId } = props
    const { flows } = useIntentFlow()
    const { isCollapsed, hasStrip, toggle } = useContext(CollapsedFlowsContext)!
    const snapshot = flows.find((flow) => flow.instanceId === instanceId)
    const content = (
      <>
        {snapshot && hasStrip(instanceId) && (
          <Strip
            snapshot={snapshot}
            isCollapsed={isCollapsed(instanceId)}
            onToggle={() => toggle(instanceId)}
          />
        )}
        <div id={instanceId} hidden={isCollapsed(instanceId)}>
          {children}
        </div>
      </>
    )
    return Container ? <Container {...props}>{content}</Container> : content
  }
}

function OpenFlows({ session, container, ended: Ended }: FlowsProps) {
  const { flows, errors } = useIntentFlow()
  const { replaced, ended } = useSurroundings(session)
  const isShown = isNotReplaced(flows, replaced)
  return (
    <>
      {errors[''] && <Failure>{errors[''].message}</Failure>}
      <FlowHost container={container} filter={isShown} />
      {replaced.size > 0 && <Notice>There is a newer one below.</Notice>}
      {flows.length === 0 &&
        (Ended && ended ? <Ended snapshot={ended} /> : <Notice>This has ended.</Notice>)}
    </>
  )
}

/** Shows nothing for what the model has to act on: it does so in the conversation */
function CallFailure({ result: { structuredContent, _meta } }: { result: CallToolResult }) {
  const { data: error } = flowErrorPayloadSchema.safeParse(structuredContent)
  const isForModel =
    _meta?.[FOR_MODEL_META_KEY] ??
    // Where the host dropped the `_meta`
    ['NEEDS_CLARIFICATION', 'INVALID_ENTITIES', 'INVALID_PAYLOAD'].includes(error?.code ?? '')
  return isForModel ? null : <Failure>{error?.message ?? 'This could not be opened.'}</Failure>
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
