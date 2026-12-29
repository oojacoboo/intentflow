import * as core from 'zod/v4/core'
import {
  checkPermissions,
  createToolNameMap,
  FlowDefinitionError,
  FlowError,
  parsePermissions,
  toolName,
  toToolInputSchema,
  type DisplayMode,
  type FlowDefinition,
  type FlowPermissions,
  type FlowStateMeta,
  type JsonObjectSchema,
  type PermissionCheck,
  type Session,
} from '../index.ts'
import type {
  HandlersDefinition,
  HydratorDefinition,
  IntentDefinition,
  RegisteredHandler,
} from './definitions.ts'
import { identifierWords, isFiller, words } from './matching/text.ts'
import { READING_FIELDS } from './reading.ts'
import { REPLACES_FIELD } from './replaces.ts'

/** An intent and the Flow that answers it, with everything that was registered for them */
export interface FlowRegistration {
  flow: FlowDefinition
  intent: IntentDefinition
  /** Without one, the props are the entities, so these must have every prop that is required */
  hydrator?: HydratorDefinition
  handlers?: HandlersDefinition
}

export interface RegisteredFlow {
  readonly flow: FlowDefinition
  readonly intent: IntentDefinition
  readonly hydrator?: HydratorDefinition
  /** The handler of each event, with aliases resolved. `done.*` stands for the ends without their own */
  readonly handlers: ReadonlyMap<string, RegisteredHandler>
  /** Whether the handlers were declared to change nothing outside the Flow */
  readonly isReadOnly: boolean
  /** Whether a state of the machine starts a child Flow */
  readonly startsChildren: boolean
}

/**
 * Asks the application's API for one record. Undefined when there is none
 *
 * The id can come from a client, as in an MCP server, which also hands the view all that this answers.
 */
export type RecordReader = (id: string, options: { signal: AbortSignal }) => unknown

export interface RegistryConfig {
  name: string
  version: string
  /** For Flows that declare no permissions; without it they are open to anyone */
  defaultPermissions?: FlowPermissions
  flows: readonly FlowRegistration[]
  /** How your API is asked for a record, by the name that the Flows about it use in `about` */
  readers?: Readonly<Record<string, RecordReader>>
}

/** A Flow as a model sees it */
export interface ToolDefinition {
  name: string
  intentId: string
  title: string
  /** The Flow's description with its capabilities, limitations and examples */
  description: string
  inputSchema: JsonObjectSchema
  examples: readonly string[]
  keywords: readonly string[]
  /** Set when the Flow is offered only because another one is active */
  contextRequires?: Readonly<{ activeFlow: string }>
}

export interface FlowFilter {
  category?: string
  /** Leaves out Flows the session may not use */
  session?: Session
  /** Leaves out Flows that need another Flow than this one to be active */
  activeFlow?: string
}

export interface ToolFilter {
  session?: Session
  activeFlow?: string
  /** Includes the Flows with `contextRequires` whatever is active; whoever starts one checks that */
  includeContextual?: boolean
}

export interface CapabilityManifest {
  name: string
  version: string
  flows: {
    intentId: string
    title: string
    description: string
    version?: string
    category?: string
    displayMode: DisplayMode
    examples: readonly string[]
    capabilities: readonly string[]
    limitations: readonly string[]
  }[]
}

export interface SearchResult {
  flow: FlowDefinition
  score: number
}

/** The Flows of an application. Cannot change after it is created */
export interface FlowRegistry {
  readonly name: string
  readonly version: string
  /** Empty when none were given */
  readonly readers: Readonly<Record<string, RecordReader>>
  getFlow(intentId: string): FlowDefinition | undefined
  hasFlow(intentId: string): boolean
  getFlows(filter?: FlowFilter): FlowDefinition[]
  /** The Flow with its intent, hydrator and handlers */
  getRegistration(intentId: string): RegisteredFlow | undefined
  getCategories(): string[]
  /** Best match first; Flows that match nothing are left out */
  search(query: string, filter?: FlowFilter): SearchResult[]
  /** Throws FLOW_NOT_FOUND for an unknown intentId */
  checkPermissions(intentId: string, session: Session): PermissionCheck
  /** Flows with `contextRequires` are included only when `activeFlow` is the one they need */
  toToolDefinitions(filter?: ToolFilter): ToolDefinition[]
  toCapabilityManifest(filter?: { session?: Session }): CapabilityManifest
  resolveToolName(name: string): string | undefined
}

/** Key of the handler for every end of a child Flow that has none of its own */
export const CHILD_ENDS = 'done.*'

/** Tool names a matcher or an agent's toolbox adds beside the Flows */
export const SEND_EVENT_TOOL = 'send_event'
export const DISMISS_TOOL = 'dismiss_flow'
export const CLARIFY_TOOL = 'ask_clarification'
export const EVENT_TOOL_PREFIX = 'event_'

/** Collects the application's Flows; throws a FlowDefinitionError when they do not fit together */
export function createRegistry(config: RegistryConfig): FlowRegistry {
  const { name, version, flows, readers = {} } = config
  const defaultPermissions =
    config.defaultPermissions &&
    parsePermissions(config.defaultPermissions, '', 'defaultPermissions')
  if (!Array.isArray(flows)) throw new FlowDefinitionError('', 'flows', 'must be a list')
  const registered = new Map<string, RegisteredFlow>()
  for (const [position, registration] of (flows as FlowRegistration[]).entries()) {
    const intentId = registration?.flow?.intentId
    if (intentId === undefined) {
      const reason = 'must be { flow, intent, hydrator, handlers }, with a flow from defineFlow'
      throw new FlowDefinitionError('', `flows[${position}]`, reason)
    }
    if (registered.has(intentId)) {
      throw new FlowDefinitionError(intentId, 'intentId', 'is registered twice')
    }
    registered.set(intentId, register(registration))
  }
  const intentIdByToolName = createToolNameMap(registered.keys())
  for (const [tool, intentId] of intentIdByToolName) assertToolName(tool, intentId)
  for (const { flow, intent } of registered.values()) {
    assertReferences(flow, intent, registered)
    assertReader(flow, readers)
  }
  assertChildEnds(registered)

  const tools = new Map(
    [...registered].map(([intentId, registration]) => [intentId, toTool(registration)]),
  )
  const searchFields = new Map(
    [...registered].map(([intentId, registration]) => [intentId, fieldsOf(registration)]),
  )

  const check = ({ permissions }: FlowDefinition, session: Session) =>
    checkPermissions(permissions ?? defaultPermissions, session)

  function select({ category, session, activeFlow }: FlowFilter = {}): RegisteredFlow[] {
    return [...registered.values()].filter(({ flow, intent }) => {
      const required = intent.contextRequires?.activeFlow
      return (
        (category === undefined || flow.meta.category === category) &&
        (session === undefined || check(flow, session).allowed) &&
        (activeFlow === undefined || required === undefined || required === activeFlow)
      )
    })
  }

  return Object.freeze<FlowRegistry>({
    name,
    version,
    readers: Object.freeze({ ...readers }),
    getFlow: (intentId) => registered.get(intentId)?.flow,
    hasFlow: (intentId) => registered.has(intentId),
    getFlows: (filter) => select(filter).map(({ flow }) => flow),
    getRegistration: (intentId) => registered.get(intentId),
    getCategories() {
      const categories = [...registered.values()].map(({ flow }) => flow.meta.category)
      return [...new Set(categories.filter((category) => category !== undefined))]
    },
    search(query, filter) {
      const wanted = [...new Set(words(query).filter((word) => !isFiller(word)))]
      return select(filter)
        .map(({ flow }) => ({ flow, score: score(wanted, searchFields.get(flow.intentId) ?? []) }))
        .filter((result) => result.score > 0)
        .sort((first, second) => second.score - first.score)
    },
    checkPermissions(intentId, session) {
      const flow = registered.get(intentId)?.flow
      if (!flow) throw new FlowError('FLOW_NOT_FOUND', 'This is not available.')
      return check(flow, session)
    },
    toToolDefinitions({ session, activeFlow, includeContextual = false } = {}) {
      return select({ session })
        .filter(({ intent }) => {
          const required = intent.contextRequires?.activeFlow
          return includeContextual || required === undefined || required === activeFlow
        })
        .map(({ flow }) => tools.get(flow.intentId) as ToolDefinition)
    },
    toCapabilityManifest({ session } = {}) {
      return {
        name,
        version,
        flows: select({ session }).map(({ flow, intent }) => ({
          intentId: flow.intentId,
          title: flow.meta.title,
          description: flow.meta.description,
          ...(flow.version !== undefined && { version: flow.version }),
          ...(flow.meta.category !== undefined && { category: flow.meta.category }),
          displayMode: flow.meta.displayMode,
          examples: intent.examples,
          capabilities: intent.capabilities,
          limitations: intent.limitations,
        })),
      }
    },
    resolveToolName: (tool) => intentIdByToolName.get(tool),
  })
}

function register({ flow, intent, hydrator, handlers }: FlowRegistration): RegisteredFlow {
  for (const [part, definition] of Object.entries({ intent, hydrator, handlers })) {
    if (definition === undefined || definition.flow === flow) continue
    const owner = definition?.flow?.intentId
    let reason = `belongs to the Flow "${owner}"`
    if (owner === undefined)
      reason = 'must come from defineIntent, defineHydrator or defineEventHandlers'
    if (owner === flow.intentId) reason = 'belongs to another definition with the same intentId'
    throw new FlowDefinitionError(flow.intentId, part, reason)
  }
  if (!intent) throw new FlowDefinitionError(flow.intentId, 'intent', 'is required')
  assertNoReservedFields(flow)
  if (!hydrator) assertPropsFromEntities(flow)
  return Object.freeze({
    flow,
    intent,
    ...(hydrator && { hydrator }),
    handlers: resolveHandlers(flow, handlers?.handlers ?? {}),
    isReadOnly: handlers?.readOnly ?? false,
    startsChildren: findStateReferences(flow.machine.root, '').some(({ role }) => role === 'child'),
  })
}

/** Refuses a field that a model could not tell from what it says about its own request */
function assertNoReservedFields({ intentId, entities, events }: FlowDefinition): void {
  const inputs = [
    { path: 'entities', schema: entities, reserved: [...READING_FIELDS, REPLACES_FIELD] },
    ...Object.entries(events).map(([type, schema]) => ({
      path: `events.${type}`,
      schema,
      reserved: READING_FIELDS,
    })),
  ]
  for (const { path, schema, reserved } of inputs) {
    if (schema === null) continue
    const { properties } = toToolInputSchema(schema)
    const taken = reserved.find((field) => Object.hasOwn(properties, field))
    if (taken !== undefined) {
      throw new FlowDefinitionError(
        intentId,
        `${path}/properties/${taken}`,
        'is reserved for what a model says about its own request',
      )
    }
  }
}

/** Refuses a Flow without a hydrator that could never open, because its entities lack a prop it needs */
function assertPropsFromEntities(flow: FlowDefinition): void {
  const { properties, additionalProperties } = toToolInputSchema(flow.entities)
  // Entities that keep unknown keys may bring any prop
  if (additionalProperties) return
  const { required = [] } = toToolInputSchema(flow.schema)
  const absent = required.filter((name) => !Object.hasOwn(properties, name))
  if (absent.length === 0) return
  // JSON Schema calls a field with `.catch()` required, but it parses without a value
  const issues = core.safeParse(flow.schema, {}).error?.issues ?? []
  const missing = absent.find((name) => issues.some(({ path }) => path[0] === name))
  if (missing !== undefined) {
    throw new FlowDefinitionError(
      flow.intentId,
      `schema/properties/${missing}`,
      'is required, but is not among the entities, and there is no hydrator to supply it',
    )
  }
}

function resolveHandlers(
  flow: FlowDefinition,
  handlers: HandlersDefinition['handlers'],
): Map<string, RegisteredHandler> {
  return new Map(
    Object.entries(handlers).map(([type, handler]) => {
      const path = `handlers.${type}`
      if (!(type in flow.events) && !type.startsWith('done.')) {
        throw new FlowDefinitionError(
          flow.intentId,
          path,
          'is neither a client event of the Flow nor a "done." event of a child Flow',
        )
      }
      if (type.includes('*') && type !== CHILD_ENDS) {
        throw new FlowDefinitionError(
          flow.intentId,
          path,
          `only "${CHILD_ENDS}" stands for several events`,
        )
      }
      if (typeof handler === 'function') return [type, handler]
      const target = Object.hasOwn(handlers, handler) ? handlers[handler] : undefined
      if (typeof target !== 'function') {
        throw new FlowDefinitionError(flow.intentId, path, `"${handler}" has no handler of its own`)
      }
      return [type, target]
    }),
  )
}

function assertToolName(name: string, intentId: string): void {
  const reserved = [SEND_EVENT_TOOL, DISMISS_TOOL, CLARIFY_TOOL]
  if (reserved.includes(name) || name.startsWith(EVENT_TOOL_PREFIX)) {
    throw new FlowDefinitionError(
      intentId,
      'intentId',
      `the tool name "${name}" is reserved for acting on an open Flow`,
    )
  }
}

function assertReferences(
  flow: FlowDefinition,
  { contextRequires, disambiguateFrom }: IntentDefinition,
  registered: ReadonlyMap<string, unknown>,
): void {
  const references: [path: string, intentId: string][] = disambiguateFrom.map((intentId) => [
    'intent.disambiguateFrom',
    intentId,
  ])
  if (contextRequires) references.push(['intent.contextRequires', contextRequires.activeFlow])
  for (const { path, role, intentId } of findStateReferences(flow.machine.root, 'machine')) {
    references.push([`${path}.meta.${role}`, intentId])
  }
  for (const [path, intentId] of references) {
    if (!registered.has(intentId)) {
      throw new FlowDefinitionError(flow.intentId, path, `"${intentId}" is not registered`)
    }
  }
}

function assertReader(
  { intentId, about }: FlowDefinition,
  readers: NonNullable<RegistryConfig['readers']>,
): void {
  if (!about) return
  const { record } = about
  if (Object.hasOwn(readers, record) && typeof readers[record] === 'function') return
  const reason = `the registry has no reader for "${record}"`
  throw new FlowDefinitionError(intentId, 'about.record', reason)
}

interface StateReference {
  path: string
  role: 'child' | 'followUp'
  intentId: string
}

/** The Flows that the states of a machine start as a child or suggest next, with where they do */
function findStateReferences(
  node: FlowDefinition['machine']['root'],
  path: string,
): StateReference[] {
  const { child, followUp } = (node.meta ?? {}) as FlowStateMeta
  const named = [
    { role: 'child', intentId: child?.intentId },
    {
      role: 'followUp',
      intentId: typeof followUp === 'string' ? followUp : followUp?.intentId,
    },
  ] as const
  return [
    ...named.flatMap(({ role, intentId }): StateReference[] =>
      typeof intentId === 'string' ? [{ path, role, intentId }] : [],
    ),
    ...Object.entries(node.states).flatMap(([name, state]) =>
      findStateReferences(state, `${path}.states.${name}`),
    ),
  ]
}

/** Refuses a handler for the end of a child that can never run, such as one with a misspelt name */
function assertChildEnds(registered: ReadonlyMap<string, RegisteredFlow>): void {
  const ends = new Set(['done.dismissed'])
  for (const { flow } of registered.values()) {
    const { type, states } = flow.machine.root
    for (const [name, state] of Object.entries(states)) {
      // A parallel machine ends as a whole, and `done.` then names its first region
      if (state.type === 'final' || type === 'parallel') ends.add(`done.${name}`)
    }
  }
  for (const { flow, handlers } of registered.values()) {
    const handled = handledEvents(flow)
    for (const type of handlers.keys()) {
      if (!type.startsWith('done.')) continue
      const path = `handlers.${type}`
      if (type !== CHILD_ENDS && !ends.has(type)) {
        const state = type.slice('done.'.length)
        throw new FlowDefinitionError(
          flow.intentId,
          path,
          `no registered Flow ends in the state "${state}"`,
        )
      }
      const isHandled = handled.some((descriptor) =>
        type === CHILD_ENDS
          ? descriptor === '*' || descriptor.startsWith('done.')
          : descriptor === '*' || descriptor === CHILD_ENDS || descriptor === type,
      )
      if (!isHandled) {
        throw new FlowDefinitionError(
          flow.intentId,
          path,
          'is not handled by any state of the machine',
        )
      }
    }
  }
}

/** The event descriptors that some state of the machine has a transition for */
function handledEvents({ machine }: FlowDefinition): string[] {
  const visit = (node: typeof machine.root): string[] => [
    ...node.transitions.keys(),
    ...Object.values(node.states).flatMap(visit),
  ]
  return visit(machine.root)
}

function toTool({ flow, intent }: RegisteredFlow): ToolDefinition {
  const { title, description } = flow.meta
  const { capabilities, limitations, disambiguateFrom, examples, keywords, contextRequires } =
    intent
  const others = disambiguateFrom.map(toolName).join(', ')
  return Object.freeze({
    name: toolName(flow.intentId),
    intentId: flow.intentId,
    title,
    description: [
      `${title}: ${description}`,
      capabilities.length > 0 && `Can: ${capabilities.join('; ')}`,
      limitations.length > 0 && `Cannot: ${limitations.join('; ')}`,
      others && `Not to be confused with: ${others}`,
      `Example requests: ${examples.join(' | ')}`,
    ]
      .filter(Boolean)
      .join('\n'),
    inputSchema: toToolInputSchema(flow.entities),
    examples,
    keywords,
    ...(contextRequires && { contextRequires }),
  })
}

interface SearchField {
  weight: number
  words: ReadonlySet<string>
}

function fieldsOf({ flow, intent }: RegisteredFlow): SearchField[] {
  return [
    { weight: 4, words: new Set(identifierWords(flow.intentId)) },
    { weight: 4, words: new Set(words(flow.meta.title)) },
    { weight: 3, words: new Set(intent.keywords.flatMap(words)) },
    { weight: 2, words: new Set(words(flow.meta.description)) },
    { weight: 1, words: new Set(intent.examples.flatMap(words)) },
  ]
}

/** Each word counts in full where it matches, and half where it only begins a word */
function score(wanted: readonly string[], fields: readonly SearchField[]): number {
  let total = 0
  for (const word of wanted) {
    for (const field of fields) {
      if (field.words.has(word)) total += field.weight
      else if (word.length >= 3 && [...field.words].some((other) => other.startsWith(word))) {
        total += field.weight / 2
      }
    }
  }
  return total
}
