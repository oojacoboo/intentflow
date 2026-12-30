import type { AnyStateMachine, ContextFrom, EventFrom, InputFrom, StateValueFrom } from 'xstate'
import * as core from 'zod/v4/core'
import * as z from 'zod/mini'
import { FlowDefinitionError } from './errors.ts'
import { findEffects, findLostOutputs, machineKnows } from './machine.ts'
import { parsePermissions, type FlowPermissions } from './permissions.ts'
import { COLLAPSE_ON, DISPLAY_MODES, type CollapseOn, type DisplayMode } from './protocol.ts'
import {
  assertPropsSchema,
  objectDefinition,
  toIssues,
  type ObjectSchema,
  type SchemaIssue,
} from './schema.ts'

/**
 * Payload schema of each event type; null for an event without a payload
 *
 * With `.meta({ title })`, an MCP host asks its user in these words before a model may send the event. One without a
 * payload is then an empty object, and is still sent by its name alone.
 */
export type EventSchemas = Record<string, ObjectSchema | null>

/** The entities of a Flow that declares none */
export type EmptySchema = core.$ZodObject<{}, core.$strip>

export interface FlowMeta {
  title: string
  /** Read by the model when it picks a Flow */
  description: string
  category?: string
  displayMode: DisplayMode
  dismissable: boolean
  collapseOn: CollapseOn
}

/** Names the record of the application's API that a Flow is about, such as order 1001 */
export interface FlowAbout<
  Props = Record<string, unknown>,
  Context = Record<string, unknown>,
  InternalEvent = UntypedEvent,
> {
  /** The name of the record. The prop of the same name holds it, in every Flow about it */
  record: keyof Props & string
  /** Its id in the API; undefined while there is none */
  id(parameters: { props: Props; context: Context }): string | undefined
  /** What an open Flow hears each time that the record was read, when its machine takes it. Undefined for nothing */
  event?(parameters: { props: Props; context: Context }): InternalEvent | undefined
}

/** The steps that get an intent done: what a caller may supply, what the component renders from, and their machine */
export interface FlowDefinition<
  IntentId extends string = string,
  Schema extends ObjectSchema = ObjectSchema,
  Entities extends ObjectSchema = ObjectSchema,
  Events extends EventSchemas = EventSchemas,
  InternalEvents extends EventSchemas = EventSchemas,
  Machine extends AnyStateMachine = AnyStateMachine,
> {
  /** The name of the intent that the Flow answers */
  readonly intentId: IntentId
  readonly version?: string
  readonly meta: Readonly<FlowMeta>
  /** What a caller (model, MCP host, client, parent Flow) may supply */
  readonly entities: Entities
  /** What the component renders from; always the answer of the hydrator or a handler */
  readonly schema: Schema
  /** The only events a client may send. Has no prototype, so a lookup by an untrusted name is safe */
  readonly events: Events
  /** Events that no component and no model can send, where the Flow declares their payloads. Has no prototype */
  readonly internalEvents: InternalEvents
  readonly machine: Machine
  /** `FlowAbout` without its types, because a Flow with them would fit no list of definitions */
  /* oxlint-disable typescript/no-explicit-any -- any other type makes the definition invariant */
  readonly about?: {
    readonly record: any
    id(parameters: { props: any; context: any }): string | undefined
    event?(parameters: { props: any; context: any }): any
  }
  /* oxlint-enable typescript/no-explicit-any */
  readonly permissions?: FlowPermissions
}

type Flatten<Type> = { [Key in keyof Type]: Type[Key] } & {}

type EventOf<Type extends string, Payload> =
  // z.object({}) infers as Record<string, never>, which would turn `type` into never
  Payload extends Record<string, never> ? { type: Type } : Flatten<{ type: Type } & Payload>

/** An event of a Flow whose events are not known to the compiler */
export interface UntypedEvent {
  type: string
  [key: string]: unknown
}

/** Any object with a type. The first member admits interfaces, the second literals with a payload */
export type AnyEvent = { type: string } | UntypedEvent

/** Union of the events in a schema map, after parsing; types a machine's events from the same map */
export type EventUnion<Schemas extends EventSchemas> = string extends keyof Schemas
  ? UntypedEvent
  : {
      [Type in keyof Schemas & string]: Schemas[Type] extends ObjectSchema
        ? EventOf<Type, core.output<Schemas[Type]>>
        : { type: Type }
    }[keyof Schemas & string]

/** Union of the events in a schema map, before parsing: fields with a default may be left out */
type EventInputUnion<Schemas extends EventSchemas> = string extends keyof Schemas
  ? UntypedEvent
  : {
      [Type in keyof Schemas & string]: Schemas[Type] extends ObjectSchema
        ? EventOf<Type, core.input<Schemas[Type]>>
        : { type: Type }
    }[keyof Schemas & string]

/** What the component receives */
export type FlowProps<Flow extends FlowDefinition = FlowDefinition> = core.output<Flow['schema']>
/** What a hydrator may return: fields with a default may be left out */
export type FlowPropsInput<Flow extends FlowDefinition = FlowDefinition> = core.input<
  Flow['schema']
>
export type FlowEntities<Flow extends FlowDefinition = FlowDefinition> = core.output<
  Flow['entities']
>
/** What a caller may pass: fields with a default may be left out */
export type FlowEntitiesInput<Flow extends FlowDefinition = FlowDefinition> = core.input<
  Flow['entities']
>
/** A client event as the machine and the handlers see it */
export type FlowEvent<Flow extends FlowDefinition = FlowDefinition> = EventUnion<Flow['events']>
/** A client event as a component sends it */
export type FlowEventInput<Flow extends FlowDefinition = FlowDefinition> = EventInputUnion<
  Flow['events']
>
/**
 * Events that no component and no model can send: those declared in `internalEvents`, and the rest that
 * the machine's types name
 */
export type FlowInternalEvent<Flow extends FlowDefinition = FlowDefinition> =
  | EventUnion<Flow['internalEvents']>
  | UndeclaredEvent<Flow>
export type FlowContext<Flow extends FlowDefinition = FlowDefinition> = ContextFrom<Flow['machine']>
/** Every state value the machine can match, partial values of nested states included */
export type FlowStateValue<Flow extends FlowDefinition = FlowDefinition> = StateValueFrom<
  Flow['machine']
>

type UndeclaredEvent<Flow extends FlowDefinition> = string extends EventFrom<
  Flow['machine']
>['type']
  ? [keyof Flow['internalEvents']] extends [never]
    ? UntypedEvent
    : never
  : Exclude<
      EventFrom<Flow['machine']>,
      { type: keyof Flow['events'] | keyof Flow['internalEvents'] }
    >

/** Type names of the events that need no payload */
export type BareEvent<Event extends { type: string }> = Event extends unknown
  ? {} extends { [Key in keyof Event as Key extends 'type' ? never : Key]: Event[Key] }
    ? Event['type']
    : never
  : never

/** Sends a client event; an event that needs no payload may be given by name. False when refused */
export type Dispatch<Flow extends FlowDefinition = FlowDefinition> = (
  event: FlowEventInput<Flow> | BareEvent<FlowEventInput<Flow>>,
) => Promise<boolean>

type EntitiesFrom<Context, Props> = (parameters: { context: Context; props: Props }) => object

/** On a final state: a Flow to suggest next */
export interface FollowUpMeta<Context = Record<string, unknown>, Props = Record<string, unknown>> {
  intentId: string
  label?: string
  entities?: EntitiesFrom<Context, Props>
}

/**
 * On a non-final state: a Flow that opens as a child when the state is entered
 *
 * The parent receives `done.<childFinalState>` with the child's `output` when the child finishes,
 * and `done.dismissed` when it is dismissed first. A child that has finished stays, as `done`, until
 * the parent's handler for that has answered or failed.
 */
export interface ChildMeta<Context = Record<string, unknown>, Props = Record<string, unknown>> {
  intentId: string
  displayMode?: DisplayMode
  entities?: EntitiesFrom<Context, Props>
}

/** The state meta IntentFlow reads; use it as the `meta` type in `setup({ types })` */
export interface FlowStateMeta<Context = Record<string, unknown>, Props = Record<string, unknown>> {
  followUp?: string | FollowUpMeta<Context, Props>
  child?: ChildMeta<Context, Props>
}

type MachineFor<
  Machine extends AnyStateMachine,
  Schema extends ObjectSchema,
  Events extends EventSchemas,
  InternalEvents extends EventSchemas,
> = [EventUnion<Events>['type'] | EventUnion<InternalEvents>['type']] extends [
  EventFrom<Machine>['type'],
]
  ? [EventUnion<Events> | EventUnion<InternalEvents>] extends [EventFrom<Machine>]
    ? [core.output<Schema>] extends [InputFrom<Machine>]
      ? unknown
      : { definitionError: "The machine's input type does not accept the Flow's props" }
    : { definitionError: "An event's payload schema does not match the machine's event type" }
  : { definitionError: "The machine's event type lacks an event that the Flow declares" }

export interface FlowConfig<
  IntentId extends string,
  Schema extends ObjectSchema,
  Entities extends ObjectSchema,
  Events extends EventSchemas,
  InternalEvents extends EventSchemas,
  Machine extends AnyStateMachine,
> {
  /** The name of the intent that the Flow answers, lower case and dotted, such as `order.place` */
  intentId: IntentId
  /** Informational */
  version?: string
  meta: Omit<FlowMeta, 'displayMode' | 'dismissable' | 'collapseOn'> & {
    /** Defaults to `inline` */
    displayMode?: DisplayMode
    /** Defaults to true */
    dismissable?: boolean
    /**
     * When this Flow collapses in a conversation. Defaults to `same-flow`
     *
     * `same-flow`: when a newer Flow of the same intent opens, or one about the same record. `any-flow`:
     * when any newer one opens. `never`: it stays as it is, for what the user keeps looking at. Only inline
     * Flows collapse, and only where the application draws a line for them.
     */
    collapseOn?: CollapseOn
  }
  /** What a caller may supply; none when left out */
  entities?: Entities
  /** What the component renders from, and the machine's input */
  schema: Schema
  /** Events a client may send: a component, or a model for the user */
  events?: Events
  /**
   * Payload schemas for the other events, such as the `SUCCESS` that a handler returns
   *
   * No component and no model can send one, which keeps the Flow in order. It is no protection against
   * the user of the page.
   */
  internalEvents?: InternalEvents
  machine: Machine & MachineFor<Machine, Schema, Events, InternalEvents>
  /**
   * The record of your API that the Flow is about
   *
   * When a Flow may have changed the record, the client asks your API for it again, with the reader of the
   * registry, and gives it to every Flow about it. Finished ones get it too.
   */
  about?: FlowAbout<
    NoInfer<core.output<Schema>>,
    NoInfer<ContextFrom<Machine>>,
    NoInfer<[keyof InternalEvents] extends [never] ? UntypedEvent : EventUnion<InternalEvents>>
  >
  permissions?: FlowPermissions
}

/** Defines a Flow; throws a FlowDefinitionError when the definition cannot work */
export function defineFlow<
  const IntentId extends string,
  Schema extends ObjectSchema,
  Machine extends AnyStateMachine,
  Entities extends ObjectSchema = EmptySchema,
  Events extends EventSchemas = {},
  InternalEvents extends EventSchemas = {},
>(
  config: FlowConfig<IntentId, Schema, Entities, Events, InternalEvents, Machine>,
): FlowDefinition<IntentId, Schema, Entities, Events, InternalEvents, Machine> {
  const { intentId, version, meta, schema, about, permissions } = config
  const { machine }: { machine: Machine } = config
  const entities = config.entities ?? (z.object({}) as ObjectSchema as Entities)
  const events = withoutPrototype(config.events)
  const internalEvents = withoutPrototype(config.internalEvents)

  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(intentId)) {
    throw new FlowDefinitionError(
      intentId,
      'intentId',
      'must be lower case words joined by dots, such as "order.place"',
    )
  }
  for (const key of ['title', 'description'] as const) {
    if (!meta?.[key]?.trim()) throw new FlowDefinitionError(intentId, `meta.${key}`, 'is required')
  }
  const { displayMode = 'inline', dismissable = true, collapseOn = 'same-flow' } = meta
  if (!DISPLAY_MODES.includes(displayMode)) {
    throw new FlowDefinitionError(
      intentId,
      'meta.displayMode',
      `must be one of ${DISPLAY_MODES.join(', ')}`,
    )
  }
  if (!COLLAPSE_ON.includes(collapseOn)) {
    throw new FlowDefinitionError(
      intentId,
      'meta.collapseOn',
      `must be one of ${COLLAPSE_ON.join(', ')}`,
    )
  }
  assertPropsSchema(schema, intentId, 'schema')
  assertPropsSchema(entities, intentId, 'entities')
  assertMachine(machine, intentId)
  assertEvents(events, 'events', intentId, machine)
  assertEvents(internalEvents, 'internalEvents', intentId, machine)
  for (const type of Object.keys(events)) {
    // XState takes a bare "done" for "done.*" as well
    if (type === 'done' || type.startsWith('done.')) {
      throw new FlowDefinitionError(
        intentId,
        `events.${type}`,
        '"done" is reserved for child Flows; a client may not send it',
      )
    }
    if (Object.hasOwn(internalEvents, type)) {
      throw new FlowDefinitionError(
        intentId,
        `events.${type}`,
        'is also in internalEvents; a client either may send it or may not',
      )
    }
  }
  if (about) assertAbout(about, schema, intentId)

  return Object.freeze({
    intentId,
    ...(version !== undefined && { version }),
    meta: Object.freeze({ ...meta, displayMode, dismissable, collapseOn }),
    entities,
    schema,
    events,
    internalEvents,
    machine,
    ...(about && { about: Object.freeze({ ...about }) }),
    ...(permissions && { permissions: parsePermissions(permissions, intentId) }),
  })
}

export type ClientEventResult<Flow extends FlowDefinition = FlowDefinition> =
  | { ok: true; event: FlowEvent<Flow> }
  | { ok: false; code: 'INVALID_EVENT' | 'INVALID_PAYLOAD'; issues: SchemaIssue[] }

/**
 * Turns what a client sent into an event the machine may see: declared, parsed, and nothing else
 *
 * Fields the payload schema does not name are dropped, and defaults are filled in, so apply
 * the event this returns and not the one that was sent.
 */
export function parseClientEvent<Flow extends FlowDefinition>(
  flow: Flow,
  { type, ...payload }: AnyEvent,
): ClientEventResult<Flow> {
  const schema = flow.events[type]
  if (schema === undefined) return { ok: false, code: 'INVALID_EVENT', issues: [] }
  if (schema === null) return { ok: true, event: { type } as FlowEvent<Flow> }
  const result = core.safeParse(schema, payload)
  if (!result.success) {
    return { ok: false, code: 'INVALID_PAYLOAD', issues: toIssues(result.error) }
  }
  return { ok: true, event: { ...result.data, type } as FlowEvent<Flow> }
}

export type HandlerResultCheck =
  | { ok: true; event?: UntypedEvent; props?: Record<string, unknown> }
  /** What the handler did wrong, to follow "The handler of CONFIRM"; for a developer, not a user */
  | { ok: false; reason: string }

/**
 * Checks what an event handler returned: `{ event, props }`, either, or nothing
 *
 * The event is an internal one, by name or as an object, and comes back with its payload parsed.
 * Whether the machine takes it now, and whether the props fit the schema, is still to be checked.
 */
export function parseHandlerResult(flow: FlowDefinition, returned: unknown): HandlerResultCheck {
  if (returned === undefined || returned === null) return { ok: true }
  if (typeof returned !== 'object') {
    return refuseResult(`returned a ${typeof returned} instead of { event, props }`)
  }
  const { event: raised, props: patch, ...others } = returned as Record<string, unknown>
  const [unknownKey] = Object.keys(others)
  if (unknownKey !== undefined) {
    return refuseResult(`returned "${unknownKey}"; only "event" and "props" are read`)
  }
  const hasProps = patch !== undefined && patch !== null
  if (hasProps && (typeof patch !== 'object' || Array.isArray(patch))) {
    return refuseResult('returned props that are not an object')
  }
  const props = hasProps ? { props: patch as Record<string, unknown> } : {}
  if (raised === undefined) return { ok: true, ...props }

  const event = (typeof raised === 'string' ? { type: raised } : raised) as UntypedEvent | null
  if (typeof event?.type !== 'string') return refuseResult('raised an event without a type')
  const { type, ...payload } = event
  if (type in flow.events) return refuseResult(`raised ${type}, which is an event for clients`)
  const schema = flow.internalEvents[type]
  if (schema === undefined) return { ok: true, event, ...props }
  if (schema === null) return { ok: true, event: { type }, ...props }
  const parsed = core.safeParse(schema, payload)
  if (parsed.success) return { ok: true, event: { ...parsed.data, type }, ...props }
  const issues = toIssues(parsed.error).map(({ path, message }) => `${path}: ${message}`)
  return refuseResult(`raised ${type} with a wrong payload (${issues.join('; ')})`)
}

const refuseResult = (reason: string) => ({ ok: false, reason }) as const

function withoutPrototype<Schemas extends EventSchemas>(schemas: Schemas | undefined): Schemas {
  return Object.freeze(Object.assign(Object.create(null), schemas)) as Schemas
}

function assertMachine(machine: AnyStateMachine, intentId: string): void {
  if (!machine?.root?.states) {
    throw new FlowDefinitionError(intentId, 'machine', 'must be an XState machine')
  }
  const [effect] = findEffects(machine)
  if (effect) {
    throw new FlowDefinitionError(
      intentId,
      effect,
      'is not supported, because no actor or timer runs; do the work in an event handler',
    )
  }
  const [lostOutput] = findLostOutputs(machine)
  if (lostOutput !== undefined) {
    throw new FlowDefinitionError(
      intentId,
      `machine.states.${lostOutput}.output`,
      'is lost unless the root of the machine has an output too, such as ({ event }) => event.output',
    )
  }
}

function assertAbout(
  about: NonNullable<FlowDefinition['about']>,
  schema: ObjectSchema,
  intentId: string,
): void {
  const { record } = about
  if (!Object.hasOwn(objectDefinition(schema).shape, record)) {
    throw new FlowDefinitionError(intentId, 'about.record', `"${record}" is no prop of the schema`)
  }
  if (typeof about.id !== 'function') {
    throw new FlowDefinitionError(intentId, 'about.id', 'must be a function')
  }
  if (about.event !== undefined && typeof about.event !== 'function') {
    throw new FlowDefinitionError(intentId, 'about.event', 'must be a function')
  }
}

function assertEvents(
  events: EventSchemas,
  field: 'events' | 'internalEvents',
  intentId: string,
  machine: AnyStateMachine,
): void {
  for (const [type, payload] of Object.entries(events)) {
    const path = `${field}.${type}`
    if (type.startsWith('xstate.')) {
      throw new FlowDefinitionError(intentId, path, '"xstate." is reserved for XState')
    }
    if (type === '' || type.includes('*')) {
      throw new FlowDefinitionError(intentId, path, 'must name one event')
    }
    if (payload !== null) {
      assertPropsSchema(payload, intentId, path)
      if (Object.hasOwn(objectDefinition(payload).shape, 'type')) {
        throw new FlowDefinitionError(
          intentId,
          `${path}/properties/type`,
          'is reserved for the event type',
        )
      }
    }
    if (!machineKnows(machine, type)) {
      throw new FlowDefinitionError(
        intentId,
        path,
        'no state of the machine handles this event; a transition needs a target or an action, and {} forbids the event',
      )
    }
  }
}
