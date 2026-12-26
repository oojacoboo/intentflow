import {
  clientMessageSchema,
  FlowError,
  toIssues,
  type ClientMessage,
  type FlowSnapshot,
  type StateValue,
} from '@intentflow/core'
import * as z from 'zod/mini'
import { a2uiComponentName } from './catalog.ts'

/** AG-UI activity type under which A2UI hosts look for surfaces */
export const A2UI_ACTIVITY_TYPE = 'a2ui-surface'
/** Name of the A2UI action with which a Flow component sends a client event */
export const A2UI_ACTION_NAME = 'intentflow.event'

export interface CreateSurfaceMessage {
  version: '1.0'
  createSurface: {
    /** The instanceId */
    surfaceId: string
    catalogId: string
    components: ({ id: string; component: string } & Record<
      'props' | 'state' | 'context',
      { '@path': string }
    >)[]
    dataModel: {
      props: Record<string, unknown>
      state: StateValue
      context: Record<string, unknown>
    }
  }
}

export interface DeleteSurfaceMessage {
  version: '1.0'
  deleteSurface: { surfaceId: string }
}

export type A2uiMessage = CreateSurfaceMessage | DeleteSurfaceMessage

export interface A2uiActivityContent {
  a2ui_operations: A2uiMessage[]
}

/**
 * The content of an instance's A2UI_ACTIVITY_TYPE activity: its whole surface, or its removal once dismissed
 *
 * Send it with `replace: true` and one messageId per instance, which must differ from the instanceId
 * when the same stream also carries the instance's own activity. The surface is always complete,
 * because an A2UI renderer does not redraw a component when only part of a bound value changes.
 */
export function flowSnapshotToA2ui(snapshot: FlowSnapshot, catalogId: string): A2uiActivityContent {
  const { instanceId: surfaceId, intentId, status, props, state, context } = snapshot
  if (status === 'dismissed') {
    return { a2ui_operations: [{ version: '1.0', deleteSurface: { surfaceId } }] }
  }
  const root = {
    id: 'root',
    component: a2uiComponentName(intentId),
    props: { '@path': '/props' },
    state: { '@path': '/state' },
    context: { '@path': '/context' },
  }
  return {
    a2ui_operations: [
      {
        version: '1.0',
        createSurface: {
          surfaceId,
          catalogId,
          components: [root],
          dataModel: { props, state, context },
        },
      },
    ],
  }
}

const identifier = z.string().check(z.minLength(1))

const actionSchema = z.looseObject({
  name: z.literal(A2UI_ACTION_NAME),
  surfaceId: identifier,
  sourceComponentId: identifier,
  timestamp: identifier,
  context: z.looseObject({
    event: identifier,
    payload: z.nullish(z.record(z.string(), z.unknown())),
    eventId: z.optional(identifier),
  }),
})

/**
 * Turns a Flow component's A2UI action into the client event for its instance, so that it reaches the machine and not the model
 *
 * Takes the `action` of an A2UI message, or CopilotKit's `forwardedProps.a2uiAction.userAction`,
 * with the context `{ event, payload?, eventId? }`. Without an eventId, actions with the same time,
 * component, event and payload count as one, so a request that is sent again is not applied twice. A
 * component whose event may repeat, such as ADD_ITEM, sends an eventId of its own for each. Throws
 * INVALID_MESSAGE for any other action.
 */
export function a2uiActionToClientMessage(
  action: unknown,
): Extract<ClientMessage, { type: 'event' }> {
  const parsed = z.safeParse(actionSchema, action)
  if (!parsed.success) throw invalidAction(parsed.error)
  const { surfaceId, sourceComponentId, timestamp, context } = parsed.data
  const { event: type, payload, eventId } = context
  const message = z.safeParse(clientMessageSchema, {
    type: 'event',
    eventId:
      eventId ?? `${timestamp} ${sourceComponentId} ${type} ${JSON.stringify(payload ?? null)}`,
    instanceId: surfaceId,
    event: { ...payload, type },
  })
  if (!message.success) throw invalidAction(message.error)
  return message.data as Extract<ClientMessage, { type: 'event' }>
}

function invalidAction(error: Parameters<typeof toIssues>[0]): FlowError {
  return new FlowError('INVALID_MESSAGE', 'This action could not be read.', {
    details: { issues: toIssues(error) },
    cause: error,
  })
}
