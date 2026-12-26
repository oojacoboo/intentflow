import type { FlowSnapshot } from '@intentflow/core'
import { a2uiActionToEvent, flowSnapshotToA2ui, type A2uiMessage } from '@intentflow/core/a2ui'
import type { FlowClient } from '@intentflow/core/runtime'

/** Shows the Flows of a client as A2UI surfaces, and each one again when it changes; returns what ends it */
export function showA2uiSurfaces(
  client: FlowClient,
  catalogId: string,
  render: (messages: A2uiMessage[]) => void,
): () => void {
  let shown = new Map<string, FlowSnapshot>()
  function show() {
    const flows = new Map(client.getState().flows.map((flow) => [flow.instanceId, flow]))
    const closed = [...shown.values()].filter(({ instanceId }) => !flows.has(instanceId))
    // A snapshot stays the same object until its Flow changes
    const changed = [...flows.values()].filter((flow) => shown.get(flow.instanceId) !== flow)
    shown = flows
    for (const flow of closed) {
      render(flowSnapshotToA2ui({ ...flow, status: 'dismissed' }, catalogId).a2ui_operations)
    }
    for (const flow of changed) render(flowSnapshotToA2ui(flow, catalogId).a2ui_operations)
  }
  show()
  return client.subscribe(show)
}

/** Gives what the user pressed in a surface to its Flow, so that it never reaches a model */
export async function sendA2uiAction(client: FlowClient, action: unknown): Promise<void> {
  const pressed = a2uiActionToEvent(action)
  if (pressed) await client.send(pressed.instanceId, pressed.event)
}
