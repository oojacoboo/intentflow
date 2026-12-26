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
  type FlowStateValue,
  type FollowUp,
} from '@intentflow/core'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { OutputFrom, TagsFrom } from 'xstate'
import type { FlowClient, FlowClientState } from './client.ts'
import {
  useClientState,
  useFlowContext,
  useIntentFlowContext,
  type FlowPlatform,
} from './context.ts'

export type IntentFlow = FlowClientState &
  Pick<FlowClient, 'prompt' | 'stop' | 'invoke' | 'dismiss' | 'sync'>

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
      sync: () => client.sync(),
    }),
    [client, state],
  )
}

const wholeState = (state: FlowClientState) => state

/** The props the server hydrated for this Flow */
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
  /** Whether an event or a dismissal of this Flow is on its way to the server */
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

/** Sends a client event; resolves to true only when the server applied it and its handler did not fail */
export function useFlowDispatch<Flow extends FlowDefinition = FlowDefinition>(): Dispatch<Flow> {
  const { client, snapshot } = useFlowContext('useFlowDispatch')
  const { instanceId } = snapshot
  return useCallback<Dispatch<Flow>>(
    (event) => client.send(instanceId, event),
    [client, instanceId],
  )
}

/** The last error of this Flow, until the server answers something the user did after it */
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
