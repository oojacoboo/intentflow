import {
  FlowDefinitionError,
  FlowError,
  type BareEvent,
  type FlowContext,
  type FlowDefinition,
  type FlowEntities,
  type FlowErrorOptions,
  type FlowEvent,
  type FlowInternalEvent,
  type FlowProps,
  type FlowPropsInput,
  type FlowSnapshot,
  type StateValue,
} from '../index.ts'

export interface IntentConfig<Flow extends FlowDefinition = FlowDefinition> {
  /** The Flow that answers the intent; its `intentId` is the intent's name */
  flow: Flow
  /** What a user might say to ask for it; at least one */
  examples: readonly string[]
  /** Words or phrases that point at the intent */
  keywords?: readonly string[]
  /** Other intents that a model could confuse this one with */
  disambiguateFrom?: readonly string[]
  /** Offers the Flow only while another one is active */
  contextRequires?: { activeFlow: string }
  /** What the Flow can do, added to what the model reads */
  capabilities?: readonly string[]
  /** What the Flow cannot do, added to what the model reads */
  limitations?: readonly string[]
  /**
   * The confidence that opening this Flow, or an event of it, needs; from 0 to 1. Replaces the general one
   *
   * The numbers of different matchers and models cannot be compared, so set it for the one you use.
   */
  minimumConfidence?: number
  /**
   * What happens when part of a request has no place in the input. Defaults to the general setting
   *
   * `ask` does nothing and asks the user. `proceed` goes on with the rest, also for an event with
   * consequences. When a Flow opens, the hydrator gets the words in `unmatched`. For an event, only the
   * model that sent it and `onDecision` get them.
   */
  whenUnmatched?: WhenUnmatched
}

const WHEN_UNMATCHED = ['ask', 'proceed'] as const
export type WhenUnmatched = (typeof WHEN_UNMATCHED)[number]

/** Says what is wrong with a setting, or nothing. A typo must not skip the question */
export const faultOfWhenUnmatched = (value: unknown): string | undefined =>
  WHEN_UNMATCHED.includes(value as WhenUnmatched)
    ? undefined
    : `must be one of ${WHEN_UNMATCHED.join(', ')}`

export const faultOfFraction = (value: number): string | undefined =>
  value >= 0 && value <= 1 ? undefined : 'must be between 0 and 1'

/** One thing users can ask for: how they ask for it, and the Flow that answers it */
export interface IntentDefinition<Flow extends FlowDefinition = FlowDefinition> {
  readonly flow: Flow
  readonly examples: readonly string[]
  readonly keywords: readonly string[]
  readonly disambiguateFrom: readonly string[]
  readonly contextRequires?: Readonly<{ activeFlow: string }>
  readonly capabilities: readonly string[]
  readonly limitations: readonly string[]
  readonly minimumConfidence?: number
  readonly whenUnmatched?: WhenUnmatched
}

/** Describes how users ask for an intent; throws a FlowDefinitionError without an example */
export function defineIntent<Flow extends FlowDefinition>(
  config: IntentConfig<Flow>,
): IntentDefinition<Flow> {
  const { flow, contextRequires, minimumConfidence, whenUnmatched } = config
  assertFlow(flow, 'intent')
  const examples = phrases(config.examples)
  if (examples.length === 0) {
    throw new FlowDefinitionError(flow.intentId, 'intent.examples', 'must list at least one phrase')
  }
  const faults = {
    minimumConfidence:
      minimumConfidence === undefined ? undefined : faultOfFraction(minimumConfidence),
    whenUnmatched: whenUnmatched === undefined ? undefined : faultOfWhenUnmatched(whenUnmatched),
  }
  for (const [setting, fault] of Object.entries(faults)) {
    if (fault) throw new FlowDefinitionError(flow.intentId, `intent.${setting}`, fault)
  }
  return Object.freeze({
    flow,
    examples,
    keywords: phrases(config.keywords),
    disambiguateFrom: Object.freeze([...(config.disambiguateFrom ?? [])]),
    ...(contextRequires && { contextRequires: Object.freeze({ ...contextRequires }) }),
    capabilities: phrases(config.capabilities),
    limitations: phrases(config.limitations),
    ...(minimumConfidence !== undefined && { minimumConfidence }),
    ...(whenUnmatched !== undefined && { whenUnmatched }),
  })
}

function assertFlow(flow: FlowDefinition | undefined, part: string): void {
  if (flow?.intentId === undefined) {
    throw new FlowDefinitionError('', `${part}.flow`, 'must be a Flow from defineFlow')
  }
}

function phrases(texts: readonly string[] = []): readonly string[] {
  return Object.freeze(texts.map((text) => text.trim()).filter(Boolean))
}

export interface HydrateInput<Flow extends FlowDefinition = FlowDefinition> {
  /** Parsed by the Flow's entities schema */
  entities: FlowEntities<Flow>
  /** What was asked for and has no place in `entities`. Empty unless the intent has `whenUnmatched: 'proceed'` */
  unmatched: readonly string[]
  /** The Flow that started this one as its child */
  parent?: FlowSnapshot
  /** Aborted when nobody waits for it any more or the time is up; pass it to `fetch` */
  signal: AbortSignal
}

/** Produces a Flow's props from the application's own data, such as an answer of its API */
export interface HydratorDefinition<Flow extends FlowDefinition = FlowDefinition> {
  readonly flow: Flow
  /** Throws a FlowError or a HydrationError when the Flow cannot open */
  hydrate(input: HydrateInput<Flow>): FlowPropsInput<Flow> | Promise<FlowPropsInput<Flow>>
  /**
   * What the Flow shows, such as the id of an order. An instance with the same key gives way to a new one
   *
   * For a Flow that shows something rather than collects it, so that a conversation never has two
   * that contradict each other. Child Flows are left out of it.
   */
  instanceKey?(props: FlowProps<Flow>): string
}

/** Connects a Flow to its hydrator; throws a FlowDefinitionError without a `flow` or a `hydrate` function */
export function defineHydrator<Flow extends FlowDefinition>(
  hydrator: HydratorDefinition<Flow>,
): HydratorDefinition<Flow> {
  assertFlow(hydrator.flow, 'hydrator')
  if (typeof hydrator.hydrate !== 'function') {
    throw new FlowDefinitionError(hydrator.flow.intentId, 'hydrator.hydrate', 'must be a function')
  }
  return Object.freeze({ ...hydrator })
}

export interface HydrationErrorOptions extends FlowErrorOptions {
  /** intentId of a Flow to offer instead */
  suggest?: string
}

/** A Flow that cannot open for a reason the user can be told, such as "You have no orders yet" */
export class HydrationError extends FlowError {
  readonly suggest?: string

  constructor(message: string, { suggest, ...options }: HydrationErrorOptions = {}) {
    super('HYDRATION_FAILED', message, options)
    this.suggest = suggest
  }
}

/** What a parent Flow receives when its child ends: `done.<final state>` or `done.dismissed` */
export interface ChildDoneEvent {
  type: `done.${string}`
  /** The child machine's output */
  output?: unknown
}

type DeclaredDoneEvent<Flow extends FlowDefinition> = Extract<
  FlowInternalEvent<Flow>,
  { type: `done.${string}` }
>

/** The instance a handler runs for */
export interface HandledInstance {
  instanceId: string
  intentId: string
  parentInstanceId?: string
}

export interface HandlerInput<
  Flow extends FlowDefinition = FlowDefinition,
  Event = FlowEvent<Flow>,
> {
  event: Event
  props: FlowProps<Flow>
  /** The machine's context after it took the event */
  context: FlowContext<Flow>
  /** The machine's state after it took the event */
  state: StateValue
  instance: HandledInstance
  /**
   * The same until this event of this Flow has had an answer, and different for every other one
   *
   * Pass it to your API with everything that must not happen twice. A request whose answer was lost is made
   * again with the same key, when the user presses again. Your API gives it the first answer again.
   */
  idempotencyKey: string
  /** Aborted when the time is up; pass it to `fetch` */
  signal: AbortSignal
}

/** `event` moves the machine on; `props` is merged into the current props and validated */
export type HandlerResult<Flow extends FlowDefinition = FlowDefinition> = void | {
  event?: FlowInternalEvent<Flow> | BareEvent<FlowInternalEvent<Flow>>
  props?: Partial<FlowPropsInput<Flow>>
}

export type EventHandler<Flow extends FlowDefinition = FlowDefinition, Event = FlowEvent<Flow>> = (
  input: HandlerInput<Flow, Event>,
) => HandlerResult<Flow> | Promise<HandlerResult<Flow>>

type ChildEvent<Flow extends FlowDefinition> = [DeclaredDoneEvent<Flow>] extends [never]
  ? ChildDoneEvent
  : DeclaredDoneEvent<Flow>

type HandledEvent<Flow extends FlowDefinition, Type extends string> = Type extends `done.${string}`
  ? [Extract<ChildEvent<Flow>, { type: Type }>] extends [never]
    ? ChildEvent<Flow>
    : Extract<ChildEvent<Flow>, { type: Type }>
  : Extract<FlowEvent<Flow>, { type: Type }>

/**
 * Work for a client event, or for a `done.` event of a child Flow, done after the machine took it
 *
 * A client event can name another one to share its handler. `done.*` handles every end of a child
 * that has no handler of its own, `done.dismissed` included.
 */
export type EventHandlers<Flow extends FlowDefinition> = {
  [Type in FlowEvent<Flow>['type'] | ChildEvent<Flow>['type'] | 'done.*']?:
    | EventHandler<Flow, HandledEvent<Flow, Type>>
    | FlowEvent<Flow>['type']
}

/** A handler without the types of its Flow; `defineEventHandlers` checked its types */
export type RegisteredHandler = (input: HandlerInput) => unknown

export interface HandlersDefinition {
  readonly flow: FlowDefinition
  readonly readOnly?: boolean
  readonly handlers: Readonly<Record<string, RegisteredHandler | string>>
}

export function defineEventHandlers<Flow extends FlowDefinition>(config: {
  flow: Flow
  /**
   * Declares that the handlers change nothing outside the Flow, so an agent may send its events unasked
   *
   * For handlers that only read, such as one that refreshes a status. Defaults to false.
   */
  readOnly?: boolean
  handlers: EventHandlers<Flow>
}): HandlersDefinition {
  assertFlow(config.flow, 'handlers')
  return Object.freeze({
    flow: config.flow,
    ...(config.readOnly !== undefined && { readOnly: config.readOnly }),
    handlers: Object.freeze({ ...config.handlers }) as unknown as HandlersDefinition['handlers'],
  })
}
