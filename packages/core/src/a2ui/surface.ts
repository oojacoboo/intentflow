import * as z from 'zod/mini'
import type { FlowSnapshot, StateValue, UntypedEvent } from '../index.ts'
import { a2uiComponentName } from './catalog.ts'

/** AG-UI activity type under which A2UI hosts look for surfaces */
export const A2UI_ACTIVITY_TYPE = 'a2ui-surface'
/** Name of the A2UI action with which a Flow component sends an event */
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
 * The surface is always complete, because an A2UI renderer does not redraw a component when only part of
 * a bound value changes. Over AG-UI, send it with `replace: true` and one messageId per instance.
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
  context: z.looseObject({
    event: identifier,
    payload: z.nullish(z.record(z.string(), z.unknown())),
  }),
})

/**
 * The event that a press in an A2UI surface stands for, for `client.send`; undefined for another action
 *
 * Takes the `action` of an A2UI message, with the context `{ event, payload? }` that a Flow component
 * gives it. The client checks the event and its payload like any other.
 */
export function a2uiActionToEvent(
  action: unknown,
): { instanceId: string; event: UntypedEvent } | undefined {
  const { data } = z.safeParse(actionSchema, action)
  if (!data) return undefined
  const { event: type, payload } = data.context
  return { instanceId: data.surfaceId, event: { ...payload, type } }
}
