import {
  applyEvent,
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  restoreMachine,
  stateMeta,
  toolName,
  type FlowDefinition,
  type FlowSnapshot,
  type SchemaIssue,
  type Session,
  type UntypedEvent,
} from '@intentflow/core'
import {
  createFlowEngine,
  createRunner,
  hasConsequences,
  isClearRefusal,
  openingHasConsequences,
  type FlowEngineOptions,
  type FlowRecord,
  type FlowRegistry,
  type Reading,
} from '@intentflow/core/runtime'
import * as z from 'zod'
import { hashOf } from './hash.ts'
import { assertWanted, doesNotFit, Refusal } from './refusal.ts'

/** An event as a model gives it */
export interface ModelEvent {
  event: string
  payload?: Record<string, unknown>
}

export interface ReplayOptions extends Pick<
  FlowEngineOptions,
  'minimumConfidence' | 'whenUnmatched' | 'onDecision' | 'handlerTimeoutMs' | 'onError'
> {
  flow: FlowDefinition
  registry: FlowRegistry
  session: Session
  instanceId: string
  isReadOnly: (intentId: string) => boolean
  /** Aborted when the host no longer waits for the call */
  signal: AbortSignal
}

/** A handler that may have changed something, and gave no answer that the Flow could take */
export interface Unanswered {
  instanceId: string
  /** The type of its event */
  event: string
}

/** One call at work. It holds its Flow in an engine of its own, which is dropped with it */
export type Replay = ReturnType<typeof createReplay>

/**
 * Builds a Flow from what a call says
 *
 * The call may have to be run twice, before and after the user's yes. So all that can change something outside
 * this process is left to `open` of a Flow that opens another one, and to `finish`.
 */
export function createReplay({
  flow,
  registry,
  session,
  instanceId,
  isReadOnly,
  signal,
  ...options
}: ReplayOptions) {
  const { intentId } = flow
  const tool = toolName(intentId)
  const runner = createRunner({ registry, session })
  /** The handlers that ran, with how many answers their event had before */
  const attempts = new Map<Unanswered, number>()
  const engine = createFlowEngine({
    ...options,
    registry,
    session,
    generateId: idsFrom(instanceId),
    runner: {
      ...runner,
      async hydrate(request, limited) {
        assertWanted(signal)
        return runner.hydrate(request, AbortSignal.any([limited, signal]))
      },
      async handle(request, limited) {
        assertWanted(signal)
        const { instance, event } = request
        const attempt = { instanceId: instance.instanceId, event: event.type }
        if (!isReadOnly(instance.intentId)) attempts.set(attempt, answersTo(attempt) ?? 0)
        try {
          return await runner.handle(request, AbortSignal.any([limited, signal]))
        } catch (thrown) {
          if (isClearRefusal(thrown)) attempts.delete(attempt)
          throw thrown
        }
      },
    },
  })

  const find = (id: string) => engine.getSnapshots().find((other) => other.instanceId === id)

  const findRecord = (id: string) => engine.getRecords().find((other) => other.instanceId === id)

  /** How often an event of a Flow has had an answer. Undefined for a Flow that has ended and handed that on */
  function answersTo({ instanceId: id, event }: Unanswered): number | undefined {
    const record = findRecord(id)
    return record && (record.answered[event] ?? 0)
  }

  function getRecord(): FlowRecord {
    const record = findRecord(instanceId)
    if (record) return record
    throw new FlowError('INSTANCE_NOT_FOUND', 'This is no longer available.')
  }

  /** The event as the Flow takes it now; throws what the model is to read when it does not */
  function admit({ event: type, payload }: ModelEvent, position: number): UntypedEvent {
    const parsed = parseClientEvent(flow, { ...payload, type })
    if (!parsed.ok) {
      if (parsed.code === 'INVALID_EVENT') {
        throw new Refusal(parsed.code, `This Flow has no event "${type}".`)
      }
      throw doesNotFit(parsed.code, parsed.issues, `events[${position}].payload`)
    }
    const event = parsed.event as UntypedEvent
    try {
      engine.check({ instanceId, event })
    } catch (thrown) {
      const { code } = FlowError.from(thrown)
      if (code !== 'INVALID_TRANSITION') throw thrown
      const message = `The Flow does not take "${type}" in this state, so nothing was done.`
      throw new Refusal(code, message)
    }
    if (startsChild(event)) throw opensAnother(tool)
    return event
  }

  function startsChild(event: UntypedEvent): boolean {
    const { machine, props } = getRecord()
    const state = restoreMachine(flow, machine)
    const { child } = stateMeta(flow, applyEvent(flow, state, event).state, props)
    if (!child) return false
    return JSON.stringify(child) !== JSON.stringify(stateMeta(flow, state, props).child)
  }

  const runsHandler = (event: UntypedEvent): boolean =>
    hasConsequences({ registry, get: find }, { snapshot: find(instanceId)!, event, isReadOnly })

  /** Throws unless the input parses and, with a reading, is sure enough and leaves nothing out */
  function checkOpening(entities: Record<string, unknown>, reading?: Reading, path?: string): void {
    try {
      engine.check({ intentId, entities, reading })
    } catch (thrown) {
      const { code, details } = FlowError.from(thrown)
      if (code !== 'INVALID_ENTITIES') throw thrown
      throw doesNotFit(code, (details?.issues ?? []) as SchemaIssue[], path)
    }
  }

  const open = (entities: Record<string, unknown>, reading?: Reading): Promise<FlowSnapshot> =>
    // Each call has a view of its own
    engine.open({ intentId, entities, reading, displayMode: 'inline' })

  return {
    instanceId,
    checkOpening,
    open,

    /**
     * Opens the Flow and applies all but the last event. Returns the last one, which the Flow would take
     *
     * The gate judges the call by it.
     */
    async build(
      entities: Record<string, unknown>,
      events: readonly ModelEvent[],
      reading: Reading,
    ): Promise<{ event: UntypedEvent; needsYes: boolean }> {
      checkOpening(entities, undefined, 'input')
      if (openingHasConsequences({ registry }, { intentId, isReadOnly })) throw opensAnother(tool)
      await open(entities)
      for (const [position, given] of events.slice(0, -1).entries()) {
        const event = admit(given, position)
        if (runsHandler(event)) throw new Refusal('PERMISSION_DENIED', onlyTheLast)
        const known = new Set(engine.getSnapshots().map((other) => other.instanceId))
        // oxlint-disable-next-line no-await-in-loop -- in their order
        await engine.send({ instanceId, event })
        if (engine.getSnapshots().some((other) => !known.has(other.instanceId))) {
          throw opensAnother(tool)
        }
      }
      const event = admit(events.at(-1)!, events.length - 1)
      engine.check({ instanceId, event, reading })
      return { event, needsYes: runsHandler(event) }
    },

    /** Sends the last event */
    finish: (event: UntypedEvent, reading: Reading): Promise<FlowSnapshot> =>
      engine.send({ instanceId, event, reading }),

    /** The handler that nobody can say of whether it went through, if there is one */
    findUnanswered: (): Unanswered | undefined =>
      [...attempts].find(([attempt, answers]) => answersTo(attempt) === answers)?.[0],

    /** The Flow as it is now; undefined before it has opened */
    getSnapshot: () => find(instanceId),
    /** The Flow and its children */
    getSnapshots: engine.getSnapshots,
    getRecords: engine.getRecords,
  }
}

const onlyTheLast =
  'Only the last event can do something that cannot be taken back. Send what comes after it in another call.'

const opensAnother = (tool: string) =>
  new Refusal(
    'INVALID_TRANSITION',
    `This opens another Flow, which cannot be done here. Give the choice in the input, or call ${tool} by itself.`,
  )

/** The Flow gets the id, and each child the id with a number after it */
function idsFrom(instanceId: string): () => string {
  let count = 0
  return () => {
    const id = count === 0 ? instanceId : `${instanceId}-${count}`
    count += 1
    return id
  }
}

/**
 * The instanceId of a call that nobody is asked about
 *
 * The same for the same call, so that one the host sends twice has one idempotency key.
 */
export async function instanceIdOf(
  flow: FlowDefinition,
  call: { replaces: string; input: Record<string, unknown>; events: readonly ModelEvent[] },
): Promise<string> {
  return hashOf({ ...call, tool: toolName(flow.intentId), input: parsedInput(flow, call.input) })
}

/** The input as the Flow takes it, with its defaults. One that does not parse stays as it is, to be refused later */
export function parsedInput(
  { entities: schema }: Pick<FlowDefinition, 'entities'>,
  input: Record<string, unknown>,
): Record<string, unknown> {
  return z.safeParse(schema, dropNullOptionals(schema, input)).data ?? input
}
