import {
  matchesState,
  type Dispatch,
  type DismissRequestReason,
  type DisplayMode,
  type FlowContext,
  type FlowDefinition,
  type FlowErrorPayload,
  type FlowEventInput,
  type FlowProps,
  type FlowSnapshot,
  type FlowStateValue,
  type FollowUp,
} from '@intentflow/core'
import type { FlowClient, FlowClientState } from '@intentflow/core/runtime'
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { OutputFrom, TagsFrom } from 'xstate'
import { createCollapseState, endedChoices, nextCollapse, toggleCollapse } from './collapse.ts'
import {
  useClientState,
  useFlowContext,
  useIntentFlowContext,
  type FlowPlatform,
} from './context.ts'

export type IntentFlow = FlowClientState &
  Pick<FlowClient, 'prompt' | 'stop' | 'invoke' | 'dismiss' | 'clear'>

/** The whole client: the transcript, the live Flows, and what the user can ask for */
export function useIntentFlow(): IntentFlow {
  const { client } = useIntentFlowContext('useIntentFlow')
  const state = useClientState(client, wholeState)
  return useMemo(
    () => ({
      ...state,
      prompt: (text) => client.prompt(text),
      stop: () => client.stop(),
      invoke: (intentId, entities, options) => client.invoke(intentId, entities, options),
      dismiss: (instanceId, reason) => client.dismiss(instanceId, reason),
      clear: () => client.clear(),
    }),
    [client, state],
  )
}

const wholeState = (state: FlowClientState) => state

/**
 * Which Flows of a conversation are collapsed, by the `collapseOn` of each and by what the user did by hand
 *
 * It draws nothing. Keep a collapsed Flow mounted and hide it, or what was typed in it is lost.
 * Call it once for each feed and pass its answers down: two calls do not share what the user did by hand.
 */
export function useCollapsedFlows({
  feed,
  initial,
  onToggle,
  onForget,
}: {
  /**
   * The Flows of the whole conversation, oldest first, where this client holds only some of them
   *
   * Defaults to the client's own. The view in an MCP host needs it, because each call has a view of its own.
   */
  feed?: readonly Pick<FlowSnapshot, 'instanceId' | 'intentId' | 'about'>[]
  /** What the user chose before, by instanceId, from wherever your chat keeps it. Read once */
  initial?: Readonly<Record<string, boolean>>
  /** After the user pressed a line. Keep it where your chat keeps its things */
  onToggle?: (instanceId: string, isCollapsed: boolean) => void
  /**
   * After what the user chose for a Flow has ended: it moved, a newer one collapses it, or an error opened it
   *
   * Drop what `onToggle` had you keep, or `initial` brings it back.
   */
  onForget?: (instanceId: string) => void
} = {}): {
  isCollapsed: (instanceId: string) => boolean
  /**
   * True from the first time the Flow collapses, or when `initial` has a choice for it, for as long as it lives
   *
   * Keep its line above it when it is open.
   */
  hasStrip: (instanceId: string) => boolean
  /** Opens a collapsed Flow, or collapses an open one, for the user who pressed its line */
  toggle: (instanceId: string) => void
} {
  const { client } = useIntentFlowContext('useCollapsedFlows')
  const flows = useClientState(client, (state) => state.flows)
  const messages = useClientState(client, (state) => state.messages)
  const errors = useClientState(client, (state) => state.errors)
  const isRunning = useClientState(client, ({ status }) => status === 'running')

  const [previous, setState] = useState(() => createCollapseState(initial))
  const state = nextCollapse(previous, { feed, flows, messages, errors, isRunning })
  // While it renders and not in an effect, so that nothing is ever shown the way it was before
  if (state !== previous) setState(state)

  const latest = useRef({ state: previous, onToggle })
  useLayoutEffect(() => {
    const ended = endedChoices(latest.current.state, state)
    latest.current = { state, onToggle }
    if (onForget) ended.forEach((instanceId) => onForget(instanceId))
  }, [state, onToggle, onForget])

  const { collapsed, withStrip } = state
  const isCollapsed = useCallback((instanceId: string) => collapsed.has(instanceId), [collapsed])
  const hasStrip = useCallback((instanceId: string) => withStrip.has(instanceId), [withStrip])
  const toggle = useCallback((instanceId: string) => {
    const { current } = latest
    const next = toggleCollapse(current.state, instanceId)
    if (next === current.state) return
    // For a second press before this one is rendered
    current.state = next
    setState(next)
    current.onToggle?.(instanceId, next.collapsed.has(instanceId))
  }, [])
  return useMemo(() => ({ isCollapsed, hasStrip, toggle }), [isCollapsed, hasStrip, toggle])
}

/** The props the hydrator made for this Flow */
export function useFlowProps<Flow extends FlowDefinition = FlowDefinition>(): FlowProps<Flow> {
  return useFlowContext('useFlowProps').snapshot.props as FlowProps<Flow>
}

export interface FlowState<Flow extends FlowDefinition = FlowDefinition> {
  value: FlowStateValue<Flow>
  context: FlowContext<Flow>
  status: 'active' | 'done'
  /** Set when the Flow is done */
  output: OutputFrom<Flow['machine']> | undefined
  tags: string[]
  /** The events the Flow accepts now */
  events: FlowEventInput<Flow>['type'][]
  /** Whether the handler of an event of this Flow is at work, or an event waits for one */
  pending: boolean
  /** Whether the Flow is in this state; a nested state also matches its parent */
  matches: (value: FlowStateValue<Flow>) => boolean
  can: (type: FlowEventInput<Flow>['type']) => boolean
  hasTag: (tag: TagsFrom<Flow['machine']>) => boolean
}

export function useFlowState<Flow extends FlowDefinition = FlowDefinition>(): FlowState<Flow> {
  const { snapshot, isPending } = useFlowContext('useFlowState')
  return useMemo(
    () => ({
      value: snapshot.state as FlowStateValue<Flow>,
      context: snapshot.context as FlowContext<Flow>,
      // A dismissed Flow is not rendered
      status: snapshot.status as FlowState<Flow>['status'],
      output: snapshot.output as OutputFrom<Flow['machine']> | undefined,
      tags: snapshot.tags,
      events: snapshot.events,
      pending: isPending,
      matches: (value) => matchesState(value, snapshot.state),
      can: (type) => snapshot.events.includes(type),
      hasTag: (tag) => snapshot.tags.includes(tag),
    }),
    [snapshot, isPending],
  )
}

/** Sends an event of the user; resolves to true only when the Flow took it and its handler did not fail */
export function useFlowDispatch<Flow extends FlowDefinition = FlowDefinition>(): Dispatch<Flow> {
  const { client, snapshot } = useFlowContext('useFlowDispatch')
  const { instanceId } = snapshot
  return useCallback<Dispatch<Flow>>(
    (event) => client.send(instanceId, event),
    [client, instanceId],
  )
}

/** The last error of this Flow, until its next event */
export function useFlowError(): FlowErrorPayload | undefined {
  return useFlowContext('useFlowError').error
}

export interface FlowInstance {
  instanceId: string
  intentId: string
  title: string
  displayMode: DisplayMode
  dismissable: boolean
  /** What the finished Flow suggests next */
  followUp: FollowUp | undefined
  dismiss: (reason?: DismissRequestReason) => Promise<void>
  /** Starts the follow-up; does nothing without one */
  invokeFollowUp: () => Promise<void>
}

/** The instance this component renders */
export function useFlow(): FlowInstance {
  const { client, snapshot } = useFlowContext('useFlow')
  return useMemo(() => {
    const { instanceId, intentId, title, displayMode, dismissable, followUp } = snapshot
    return {
      instanceId,
      intentId,
      title,
      displayMode,
      dismissable,
      followUp,
      dismiss: (reason) => client.dismiss(instanceId, reason),
      invokeFollowUp: async () => {
        if (followUp) await client.invoke(followUp.intentId, followUp.entities)
      },
    }
  }, [client, snapshot])
}

export interface RenderContext {
  platform: FlowPlatform
  displayMode: DisplayMode
  /** False in static HTML, where no handler runs */
  interactive: boolean
}

export function useRenderContext(): RenderContext {
  const { snapshot } = useFlowContext('useRenderContext')
  const { platform } = useIntentFlowContext('useRenderContext')
  const interactive = useSyncExternalStore(neverChanges, isRunning, isStatic)
  const { displayMode } = snapshot
  return useMemo(
    () => ({ platform, displayMode, interactive }),
    [platform, displayMode, interactive],
  )
}

const neverChanges = () => () => {}
const isRunning = () => true
const isStatic = () => false
