import * as core from 'zod/v4/core'
import {
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  toIssues,
  type FlowDefinition,
  type FlowSnapshot,
  type Session,
  type StateValue,
  type UntypedEvent,
} from '../index.ts'
import { machineKnows } from '../machine.ts'
import type { HandledInstance, HandlerInput, HandlerResult } from './definitions.ts'
import { CHILD_ENDS, type FlowRegistry, type RegisteredFlow } from './registry.ts'

/** Runs what a Flow needs from the application, for a client that cannot call the API itself */
export interface FlowRunner {
  hydrate: (request: HydrateRequest, signal: AbortSignal) => Promise<Hydrated>
  /** Whether the event has a handler. One without a handler never leaves the client */
  handles: (intentId: string, eventType: string) => boolean
  handle: (request: HandleRequest, signal: AbortSignal) => Promise<HandlerResult>
  /** Whether the handlers of a Flow only read. A Flow it does not know may change something */
  isReadOnly: (intentId: string) => boolean
  /** Asks for the record that a Flow is about. Without it, the client asks for none */
  read?: (request: ReadRequest, signal: AbortSignal) => Promise<unknown>
}

export interface ReadRequest {
  /** Of a Flow about the record */
  intentId: string
  /** Of the record in the application's API */
  id: string
}

export interface HydrateRequest {
  intentId: string
  entities: Record<string, unknown>
  unmatched: readonly string[]
  parent?: FlowSnapshot
}

export interface Hydrated {
  props: Record<string, unknown>
  instanceKey?: string
  /** ISO 8601. When the Flow opened, by the clock of whoever ran the hydrator. The client's own clock without it */
  openedAt?: string
}

export interface HandleRequest {
  instance: HandledInstance
  event: UntypedEvent
  props: Record<string, unknown>
  context: Record<string, unknown>
  state: StateValue
  idempotencyKey: string
}

/**
 * Runs the hydrators and handlers of a registry
 *
 * It parses what it is given, refuses an event that the Flow does not have, and answers nothing for one
 * without a handler. Without a session, it runs the Flows that are open to anyone.
 */
export function createRunner({
  registry,
  session = {},
}: {
  registry: FlowRegistry
  session?: Session
}): FlowRunner {
  function find(intentId: string): RegisteredFlow {
    const registration = registry.getRegistration(intentId)
    if (!registration) throw flowNotFound(intentId)
    assertPermitted(registry, registration.flow, session)
    return registration
  }

  const handlerOf = (intentId: string, type: string) => {
    const handlers = registry.getRegistration(intentId)?.handlers
    return handlers?.get(type) ?? (isChildEnd(type) ? handlers?.get(CHILD_ENDS) : undefined)
  }

  return {
    async hydrate({ intentId, entities, unmatched, parent }, signal) {
      const { flow, hydrator } = find(intentId)
      const parsed = parseEntities(flow, entities)
      if (!hydrator) return { props: parseProps(flow, parsed) }
      const props = parseProps(
        flow,
        await hydrator.hydrate({
          entities: parsed,
          unmatched,
          ...(parent && { parent }),
          signal,
        }),
      )
      return { props, ...(hydrator.instanceKey && { instanceKey: hydrator.instanceKey(props) }) }
    },

    handles: (intentId, type) => handlerOf(intentId, type) !== undefined,

    async handle({ instance, event, props, context, state, idempotencyKey }, signal) {
      const { flow } = find(instance.intentId)
      const parsed = isChildEnd(event.type) ? parseChildEnd(flow, event) : parseEvent(flow, event)
      const handler = handlerOf(instance.intentId, event.type)
      if (!handler) return undefined
      const input: HandlerInput = {
        event: parsed,
        props: parseProps(flow, props, 'Something went wrong. Please try again.'),
        context,
        state,
        instance,
        idempotencyKey,
        signal,
      }
      return (await handler(input)) as HandlerResult
    },

    isReadOnly: (intentId) => registry.getRegistration(intentId)?.isReadOnly ?? false,

    async read({ intentId, id }, signal) {
      const { about } = find(intentId).flow
      return about && registry.readers[about.record]?.(id, { signal })
    },
  }
}

/** Whether an event tells a parent Flow that its child ended. A component cannot send one, a forged request can */
const isChildEnd = (type: string) => type.startsWith('done.')

export const flowNotFound = (intentId: string): FlowError =>
  new FlowError('FLOW_NOT_FOUND', 'This is not available.', { details: { intentId } })

export function assertPermitted(
  { checkPermissions }: Pick<FlowRegistry, 'checkPermissions'>,
  { intentId, meta }: FlowDefinition,
  session: Session,
): void {
  const check = checkPermissions(intentId, session)
  if (check.allowed) return
  throw new FlowError(
    check.code,
    check.code === 'AUTH_REQUIRED'
      ? 'Please sign in to continue.'
      : `You do not have access to ${meta.title}.`,
    { details: { reason: check.reason } },
  )
}

const misfit = 'Some of the details are missing or not valid.'

export function parseEntities(
  flow: FlowDefinition,
  entities: Record<string, unknown>,
): Record<string, unknown> {
  const parsed = core.safeParse(flow.entities, dropNullOptionals(flow.entities, entities))
  if (parsed.success) return parsed.data
  throw new FlowError('INVALID_ENTITIES', misfit, { details: { issues: toIssues(parsed.error) } })
}

export function parseProps(
  flow: FlowDefinition,
  props: unknown,
  message = `${flow.meta.title} could not be opened.`,
): Record<string, unknown> {
  const parsed = core.safeParse(flow.schema, props)
  if (parsed.success) return parsed.data
  throw new FlowError('INVALID_PROPS', message, { details: { issues: toIssues(parsed.error) } })
}

/** A client's event as the machine may see it, when the Flow has such an event */
export function parseEvent(flow: FlowDefinition, given: UntypedEvent): UntypedEvent {
  const parsed = parseClientEvent(flow, given)
  if (parsed.ok) return parsed.event as UntypedEvent
  throw new FlowError(
    parsed.code,
    parsed.code === 'INVALID_EVENT' ? 'This is not possible here.' : misfit,
    {
      details: { event: given.type, ...(parsed.issues.length > 0 && { issues: parsed.issues }) },
    },
  )
}

/** The end of a child as its parent may see it, when the parent takes such an end */
function parseChildEnd(flow: FlowDefinition, { type, ...payload }: UntypedEvent): UntypedEvent {
  const schema = flow.internalEvents[type]
  if (schema === undefined) {
    if (!machineKnows(flow.machine, type)) {
      throw new FlowError('INVALID_EVENT', 'This is not possible here.', {
        details: { event: type },
      })
    }
    return { type, ...('output' in payload && { output: payload.output }) }
  }
  if (schema === null) return { type }
  const parsed = core.safeParse(schema, payload)
  if (parsed.success) return { ...parsed.data, type }
  // Both Flows are the application's own, so it is to hear that they do not fit together
  throw new FlowError('INVALID_PAYLOAD', misfit, {
    details: { event: type, issues: toIssues(parsed.error) },
    cause: new Error(
      `Flow "${flow.intentId}": what came with "${type}" does not fit its schema in internalEvents`,
    ),
  })
}
