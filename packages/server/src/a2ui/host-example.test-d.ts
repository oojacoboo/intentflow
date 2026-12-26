import { EventType, type RunAgentInput } from '@ag-ui/core'
import {
  CLIENT_MESSAGE_KEY,
  FLOW_ACTIVITY_TYPE,
  type FlowSnapshot,
  type Session,
} from '@intentflow/core'
import { runAgent, type AgUiEvent, type FlowServer } from '@intentflow/server'
import {
  A2UI_ACTION_NAME,
  A2UI_ACTIVITY_TYPE,
  a2uiActionToClientMessage,
  flowSnapshotToA2ui,
} from '@intentflow/server/a2ui'

/** Runs the agent for an A2UI host: its clicks reach the Flow, and each snapshot comes as a surface too */
export async function* runA2uiAgent(
  flows: FlowServer,
  input: RunAgentInput,
  session: Session,
  catalogId: string,
): AsyncGenerator<AgUiEvent> {
  const action = input.forwardedProps?.a2uiAction?.userAction
  const forwardedProps =
    action?.name === A2UI_ACTION_NAME
      ? { ...input.forwardedProps, [CLIENT_MESSAGE_KEY]: a2uiActionToClientMessage(action) }
      : input.forwardedProps

  for await (const event of runAgent(flows, { ...input, forwardedProps }, session)) {
    yield event
    if (event.type === EventType.ACTIVITY_SNAPSHOT && event.activityType === FLOW_ACTIVITY_TYPE) {
      yield {
        ...event,
        // The Flow's own activity already has the instanceId
        messageId: `${A2UI_ACTIVITY_TYPE}-${event.messageId}`,
        activityType: A2UI_ACTIVITY_TYPE,
        content: { ...flowSnapshotToA2ui(event.content as FlowSnapshot, catalogId) },
      }
    }
  }
}
