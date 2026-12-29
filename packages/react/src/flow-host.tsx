import type { DisplayMode, FlowSnapshot } from '@intentflow/core'
import { awaitsParent } from '@intentflow/core/runtime'
import type { ComponentType, ReactNode } from 'react'
import { useClientState, useIntentFlowContext } from './context.ts'
import { FlowRenderer } from './flow-renderer.tsx'

/** What FlowHost gives the component that presents a Flow; `FlowContainer` of `@intentflow/ui` fits */
export interface FlowHostContainerProps {
  displayMode: DisplayMode
  /** Also false for a child Flow that has ended, which closes by itself once its parent has taken the end */
  dismissable: boolean
  /** Returns a promise that settles when the Flow has closed, or could not be */
  onDismiss: () => void | Promise<void>
  instanceId: string
  /** The Flow's title */
  accessibilityLabel?: string
  children?: ReactNode
}

export interface FlowHostProps {
  /** Presents each Flow in its display mode. Without one, Flows are rendered one after the other */
  container?: ComponentType<FlowHostContainerProps>
  /** Leaves out the Flows that are rendered elsewhere, such as inline ones in a transcript */
  filter?: (snapshot: FlowSnapshot) => boolean
}

/** Renders the live Flows in the order of the feed, each child Flow after its parent */
export function FlowHost({ container: Container, filter }: FlowHostProps) {
  const { client } = useIntentFlowContext('<FlowHost>')
  const flows = useClientState(client, (state) => state.flows)
  const pending = useClientState(client, (state) => state.pending)
  return childrenAfterParents(filter ? flows.filter(filter) : flows).map(
    ({ instanceId, displayMode, dismissable, title, ...flow }) =>
      Container ? (
        <Container
          key={instanceId}
          instanceId={instanceId}
          displayMode={displayMode}
          dismissable={dismissable && !awaitsParent(flow, { pending })}
          accessibilityLabel={title}
          onDismiss={() => client.dismiss(instanceId)}
        >
          <FlowRenderer instanceId={instanceId} />
        </Container>
      ) : (
        <FlowRenderer key={instanceId} instanceId={instanceId} />
      ),
  )
}

/** A child that opened again after a reload stands behind Flows that came after its parent */
function childrenAfterParents(flows: FlowSnapshot[]): FlowSnapshot[] {
  const ordered = new Set<FlowSnapshot>()
  const add = (flow: FlowSnapshot) => {
    if (ordered.has(flow)) return
    ordered.add(flow)
    for (const child of flows) if (child.parentInstanceId === flow.instanceId) add(child)
  }
  const instanceIds = new Set(flows.map(({ instanceId }) => instanceId))
  const roots = flows.filter(
    ({ parentInstanceId }) => !parentInstanceId || !instanceIds.has(parentInstanceId),
  )
  for (const flow of [...roots, ...flows]) add(flow)
  return [...ordered]
}
