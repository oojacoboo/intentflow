import * as core from 'zod/v4/core'
import {
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  toIssues,
  toolName,
  type FlowErrorPayload,
  type FlowSnapshot,
  type JsonObjectSchema,
  type SchemaIssue,
  type Session,
  type UntypedEvent,
} from '../../index.ts'
import { openingHasConsequences } from '../consequences.ts'
import { belongsToAnother, type Engine, type OpenRequest, type SendRequest } from '../engine.ts'
import type { Answer } from '../feed.ts'
import { waitsForUser } from '../gate.ts'
import { createLock } from '../lock.ts'
import { clarificationSchema, recordOf } from '../matching/clarification.ts'
import { withoutDemands } from '../matching/tool-schema.ts'
import { leftOver, takeReading, withReading } from '../reading.ts'
import {
  CLARIFY_TOOL,
  DISMISS_TOOL,
  SEND_EVENT_TOOL,
  type FlowRegistry,
  type ToolDefinition,
} from '../registry.ts'
import { takeReplaces, withReplaces } from '../replaces.ts'
import { createConsent, listPermitted, sortFlows, type SeenRevisions } from '../seen.ts'
import type { Turn } from '../turns.ts'
import { createDescriber } from './describe.ts'
import { follow, type RequestOutcome } from './outcome.ts'
import { inputDoesNotFit, readQuestion } from './question.ts'
import type {
  AgentTool,
  AgentToolError,
  AgentToolResult,
  ConsequentialEvents,
  FlowDescription,
} from './types.ts'

/** What an agent needs to know of the client that it works for */
export interface AgentSetting {
  registry: FlowRegistry
  engine: Engine
  session: Session
  consequentialEvents: ConsequentialEvents
  /** Whether the model may read props, context and output */
  includeFlowData: boolean
  generateId: () => string
}

export interface ToolboxOptions extends AgentSetting {
  /** The message that is being answered */
  turn: Turn
  answer: Answer
  /** The Flows as they were when the user wrote */
  seen: SeenRevisions
  signal: AbortSignal
  /** Counts a call of the turn; throws when it has none left */
  countCall: () => void
  /** A call begins */
  onStart: () => void
  /** A call has ended. `outcome` is what it did to the Flows, unless it was refused */
  onEnd: (outcome?: RequestOutcome) => void
}

export interface Toolbox {
  tools: AgentTool[]
  flows: FlowDescription[]
  /** Refuses every further call, and resolves when the one that runs has finished */
  close: () => Promise<void>
}

/** A call that was refused or has failed, as a result for the model */
class ToolRefusal extends Error {
  readonly result: AgentToolResult
  constructor(error: AgentToolError, more: Omit<AgentToolResult, 'error'> = {}) {
    super(error.message)
    this.result = { error, ...more }
  }
}

/** The result of a call, with what it did to the Flows */
interface Answered {
  result: AgentToolResult
  outcome?: RequestOutcome
}

/**
 * Makes the tools of one turn: every way in which an agent can act on the user's Flows
 *
 * What a model asks for goes through the same checks as what a person does, and through the gate. What has
 * consequences is held to `consequentialEvents` as well, so that no answer of a model can get around it.
 */
export function createToolbox(options: ToolboxOptions): Toolbox {
  const { registry, engine, session, turn, answer, signal, countCall, generateId } = options
  const { consequentialEvents, includeFlowData } = options
  const inTurn = createLock()
  let isClosed = false

  const consent = createConsent({
    registry,
    consequentialEvents,
    getFlows: engine.getSnapshots,
    seen: options.seen,
  })
  const describer = createDescriber({
    registry,
    includeData: includeFlowData,
    isOnlyForUser: (snapshot, type) => consent.isOnlyForUser(snapshot, type),
  })
  const offered = registry.toToolDefinitions({ session, includeContextual: true })

  const conditions = { signal, assertAllowed: consent.assertAllowed }

  /** The Flows as they are now */
  const listOpen = () => listPermitted(options)

  /** The result of a call that changed something: that Flow, and the others in short */
  function resultFor(instanceId: string | undefined, outcome: RequestOutcome): AgentToolResult {
    const { changed } = outcome
    const error = outcome.error ?? outcome.failure
    if (error && changed.size === 0) return { error: toToolError(error.toPayload()) }
    const described = describer.describeAll(listOpen(), (snapshot) =>
      changed.has(snapshot.instanceId) ? 'full' : 'brief',
    )
    const ended = [...changed.values()]
      .filter(({ status }) => status === 'dismissed')
      .map((snapshot) => describer.describe(snapshot, 'closed'))
    const all = [...described, ...ended]
    const flow = all.find((candidate) => candidate.instanceId === instanceId)
    const otherFlows = all.filter((candidate) => candidate !== flow)
    return {
      ...(flow && { flow }),
      ...(otherFlows.length > 0 && { otherFlows }),
      ...(error && { error: toToolError(error.toPayload()) }),
    }
  }

  function read(instanceId: unknown): FlowSnapshot {
    const snapshot = typeof instanceId === 'string' ? engine.get(instanceId) : undefined
    if (snapshot) return snapshot
    throw notFound()
  }

  const notFound = () =>
    new ToolRefusal(
      {
        code: 'INSTANCE_NOT_FOUND',
        message: 'This is no longer available. Use the instanceId of a Flow that is open.',
      },
      { otherFlows: describer.describeAll(listOpen(), () => 'events') },
    )

  /** The Flow of a call that was refused, for the model to see what is possible in it */
  function current({ instanceId }: FlowSnapshot): Pick<AgentToolResult, 'flow'> {
    const flow = describer
      .describeAll(listOpen(), () => 'events')
      .find((candidate) => candidate.instanceId === instanceId)
    return flow ? { flow } : {}
  }

  function toToolError({ code, message, details, recovery }: FlowErrorPayload): AgentToolError {
    const issues = details?.issues as SchemaIssue[] | undefined
    const offer = recovery?.find(({ type, intentId }) => type === 'invoke' && intentId)
    return {
      code,
      message,
      ...(issues && { issues }),
      ...(offer?.intentId && {
        suggestion: {
          tool: toolName(offer.intentId),
          title: offer.label,
          ...(includeFlowData && offer.entities && { input: offer.entities }),
        },
      }),
    }
  }

  /** Holds back what runs a handler that may change something, unless the user has asked for it on sight */
  function assertAllowed(snapshot: FlowSnapshot, event?: UntypedEvent): void {
    const heldBack = consent.findHeldBack(snapshot, event)
    if (!heldBack) return
    if (heldBack.instanceId !== snapshot.instanceId) throw cannotClose(heldBack)
    const { title } = snapshot
    throw new ToolRefusal(
      {
        code: 'PERMISSION_DENIED',
        message:
          consequentialEvents === 'never'
            ? `Only the user can do this, in "${title}" itself. Tell them so, and do not send it again.`
            : `Nothing was sent. The user has not seen "${title}" as it is now, so only they can do this. Ask them to look at it and to confirm, and end your turn.`,
      },
      current(snapshot),
    )
  }

  function cannotClose(snapshot: FlowSnapshot): ToolRefusal {
    const { title } = snapshot
    return new ToolRefusal(
      {
        code: 'PERMISSION_DENIED',
        message:
          consequentialEvents === 'never'
            ? `Nothing was done, because it can close "${title}", and only the user may do that. Tell them so, and do not try it again.`
            : `Nothing was done, because it can close "${title}", which the user has not seen as it is now. Ask them to look at it and to say what they want, and end your turn.`,
      },
      current(snapshot),
    )
  }

  /** Refuses a request that does not go ahead before the rules about consequences are asked */
  function assertFits(
    request: OpenRequest | SendRequest,
    how: string,
    more?: Omit<AgentToolResult, 'error'>,
  ): void {
    try {
      engine.check(request)
    } catch (thrown) {
      const error = FlowError.from(thrown)
      if (error.code === 'INSTANCE_NOT_FOUND') throw notFound()
      const refusal = toToolError(error.toPayload())
      throw error.code === 'NEEDS_CLARIFICATION'
        ? new ToolRefusal({ ...refusal, message: `${refusal.message}\n\n${how}` }, more)
        : new ToolRefusal(refusal, more)
    }
  }

  /** Refuses a Flow that is possible only in another one, while that is not open */
  function assertContext({ contextRequires }: ToolDefinition): void {
    if (!contextRequires) return
    const { activeFlow } = contextRequires
    if (listOpen().active.some(({ intentId }) => intentId === activeFlow)) return
    throw new ToolRefusal({
      code: 'INVALID_TRANSITION',
      message: `This is possible only while "${registry.getFlow(activeFlow)?.meta.title}" is open.`,
    })
  }

  async function openFlow(tool: ToolDefinition, call: Record<string, unknown>): Promise<Answered> {
    const { input: withoutReplaces, replaces } = takeReplaces(call)
    const { input: given, reading } = takeReading(withoutReplaces)
    const { intentId } = tool
    const flow = registry.getFlow(intentId)!
    assertContext(tool)
    const entities = dropNullOptionals(flow.entities, given)
    const parsed = core.safeParse(flow.entities, entities)
    if (!parsed.success) throw invalidInput('INVALID_ENTITIES', toIssues(parsed.error))
    const request = { intentId, entities, reading, replaces }
    const old = replaces === undefined ? undefined : engine.get(replaces)
    assertFits(request, howToAskForFlow, old && current(old))

    const heldBack = consent.findHeldBackByOpening(flow.meta.displayMode, replaces)
    if (heldBack) throw cannotClose(heldBack)
    if (consequentialEvents !== 'always' && openingHasConsequences({ registry }, { intentId })) {
      throw new ToolRefusal({
        code: 'PERMISSION_DENIED',
        message: `Nothing was opened. "${tool.title}" opens another Flow at once, which can set off something that only the user may do. Offer it as an option of ${CLARIFY_TOOL}, with the tool ${tool.name}, for them to open. The button gets its words from the Flow, not from you.`,
      })
    }

    let instanceId: string | undefined
    const outcome = await follow(async (watcher) => {
      ;({ instanceId } = await engine.open(request, watcher, conditions))
    })
    const receipt = replaces === undefined ? undefined : engine.get(replaces)
    return {
      result: withNotice(resultFor(instanceId, outcome), [
        leftOver(reading),
        receipt?.status === 'done' && staysBeside(receipt),
      ]),
      outcome,
    }
  }

  async function sendEvent(call: Record<string, unknown>): Promise<Answered> {
    const { input: given, reading } = takeReading(call)
    const { instanceId, event: type } = given
    const snapshot = read(instanceId)
    const flow = registry.getFlow(snapshot.intentId)!
    const name = typeof type === 'string' ? type : ''
    const schema = Object.hasOwn(flow.events, name) ? flow.events[name] : undefined
    const payload = recordOf(given.payload)
    const parsed = parseClientEvent(flow, {
      ...(schema ? dropNullOptionals(schema, payload) : payload),
      type: name,
    })
    if (!parsed.ok && parsed.code === 'INVALID_PAYLOAD') {
      throw invalidInput(parsed.code, parsed.issues, current(snapshot))
    }
    if (!parsed.ok || !snapshot.events.includes(name)) {
      const accepted = snapshot.events.join(', ')
      throw new ToolRefusal(
        {
          code: parsed.ok ? 'INVALID_TRANSITION' : parsed.code,
          message: `"${snapshot.title}" does not take this event now. ${accepted ? `It takes: ${accepted}.` : 'It takes none.'}`,
        },
        current(snapshot),
      )
    }
    const event = parsed.event as UntypedEvent
    const { instanceId: target, revision: expectedRevision } = snapshot
    // What was decided about the event holds for this revision only
    const request = { instanceId: target, event, expectedRevision, reading, isFromWords: true }
    assertFits(request, howToAskAboutEvent, current(snapshot))
    assertAllowed(snapshot, event)
    const outcome = await follow((watcher) => engine.send(request, watcher, conditions))
    showFailure(outcome, target)
    return { result: withNotice(resultFor(target, outcome), [leftOver(reading)]), outcome }
  }

  async function dismiss({ instanceId }: Record<string, unknown>): Promise<Answered> {
    const snapshot = read(instanceId)
    assertAllowed(snapshot)
    const { instanceId: target, revision: expectedRevision } = snapshot
    const outcome = await follow((watcher) =>
      engine.dismiss(target, 'cancelled', watcher, { ...conditions, expectedRevision }),
    )
    return { result: resultFor(target, outcome), outcome }
  }

  async function ask(given: Record<string, unknown>): Promise<Answered> {
    const clarify = readQuestion(registry, session, given)
    // The user presses an answer without a further check, so what it names has to be right before that
    for (const { intentId, replaces } of clarify.options ?? []) {
      const tool = offered.find((candidate) => candidate.intentId === intentId)
      if (tool) assertContext(tool)
      const old = replaces === undefined ? undefined : read(replaces)
      if (old?.status === 'active' && old.parentInstanceId !== undefined) {
        throw new ToolRefusal(toToolError(belongsToAnother(old).toPayload()), current(old))
      }
    }
    turn.ask(clarify)
    return { result: { endsTurn: true } }
  }

  /** A Flow shows why it went back to where it was. A refusal concerns only the model that made the call */
  function showFailure({ error, changed }: RequestOutcome, instanceId: string): void {
    if (error && changed.has(instanceId)) answer.fail(error, instanceId)
  }

  /** Runs a call in its turn, and shows it to the user */
  function toTool(
    name: string,
    description: string,
    inputSchema: JsonObjectSchema,
    work: (given: Record<string, unknown>) => Promise<Answered>,
  ): AgentTool {
    const execute = (given: unknown) =>
      inTurn.run('', async (): Promise<AgentToolResult> => {
        if (turn.hasAsked) {
          return { error: toToolError(waitsForUser().toPayload()), endsTurn: true }
        }
        if (isClosed || signal.aborted) return { error: turnIsOver }
        try {
          countCall()
        } catch (thrown) {
          // Not shown to the user, so that a model in a loop cannot fill the feed either
          return { error: toToolError(FlowError.from(thrown).toPayload()) }
        }
        const id = generateId()
        options.onStart()
        answer.startCall({ id, name, input: given ?? {} })
        const { result, outcome } = await carryOut(given)
        answer.endCall(id, result)
        options.onEnd(outcome)
        return result
      })
    const carryOut = async (given: unknown): Promise<Answered> => {
      try {
        return await work(recordOf(given))
      } catch (thrown) {
        if (thrown instanceof ToolRefusal) return { result: thrown.result }
        const error = FlowError.from(thrown)
        // A FlowError without a cause tells the model what is wrong with its call
        engine.report(error, { operation: 'prompt' })
        return { result: { error: toToolError(error.toPayload()) } }
      }
    }
    return Object.freeze({ name, description, inputSchema, execute })
  }

  const instanceId = { type: 'string', description: 'The instanceId of the Flow.' }
  const tools = [
    ...offered.map((tool) =>
      toTool(
        tool.name,
        describeTool(tool, registry),
        withReading(withReplaces(withoutDemands(tool.inputSchema))),
        (given) => openFlow(tool, given),
      ),
    ),
    toTool(
      SEND_EVENT_TOOL,
      'Does something in an open Flow for the user, such as choosing an option. The `events` of a Flow list what it takes now.',
      withReading({
        type: 'object',
        properties: {
          instanceId,
          event: { type: 'string', description: 'The type of one of the events of the Flow.' },
          payload: { type: 'object', description: 'What the event needs, by its payload schema.' },
        },
        required: ['instanceId', 'event'],
      }),
      sendEvent,
    ),
    toTool(
      DISMISS_TOOL,
      'Closes a Flow without completing it. What the user did in it is lost.',
      { type: 'object', properties: { instanceId }, required: ['instanceId'] },
      dismiss,
    ),
    toTool(
      CLARIFY_TOOL,
      'Asks the user one question and shows the answers as buttons. It ends your turn. When you ask because the application does not have something, say that first. Name the choices in the question too.',
      clarificationSchema(offered),
      ask,
    ),
  ]

  return {
    tools,
    flows: describer.describeAll(listOpen()),
    async close() {
      isClosed = true
      await inTurn.run('', async () => {})
    },
  }
}

/** For an agent that comes with the definitions alone: it knows how the Flows stand, and only the user acts */
export function createEmptyToolbox({
  engine,
  includeFlowData,
  getFlow,
}: Pick<AgentSetting, 'engine' | 'includeFlowData'> & Pick<FlowRegistry, 'getFlow'>): Toolbox {
  const describer = createDescriber({
    registry: { getFlow },
    includeData: includeFlowData,
    isOnlyForUser: () => true,
  })
  return {
    tools: [],
    flows: describer.describeAll(sortFlows(engine.getSnapshots())),
    close: async () => {},
  }
}

const turnIsOver: AgentToolError = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'The turn is over, so nothing was done.',
}

function invalidInput(
  code: 'INVALID_ENTITIES' | 'INVALID_PAYLOAD',
  issues: SchemaIssue[],
  more?: Omit<AgentToolResult, 'error'>,
): ToolRefusal {
  return new ToolRefusal({ code, message: inputDoesNotFit, issues }, more)
}

const howToAskForFlow = `Ask with ${CLARIFY_TOOL}. Give each answer that leads to a Flow its tool and the complete input for it, so that pressing it opens the Flow. That ends your turn.`
const howToAskAboutEvent = `Ask with ${CLARIFY_TOOL}. Give each answer as a label only: it comes back to you as the user's next message. That ends your turn.`

const staysBeside = ({ title }: FlowSnapshot) =>
  `"${title}" is finished, so it stays where it is, and this one opened beside it. Tell the user so in a few words.`

/** Tells the model what to say about a call that went ahead */
function withNotice(
  result: AgentToolResult,
  notices: readonly (string | false | undefined)[],
): AgentToolResult {
  const notice = notices.filter(Boolean).join(' ')
  return result.error || !notice ? result : { ...result, notice }
}

function describeTool(
  { description, contextRequires }: ToolDefinition,
  registry: FlowRegistry,
): string {
  if (!contextRequires) return description
  const title = registry.getFlow(contextRequires.activeFlow)?.meta.title
  return `${description}\nPossible only while "${title}" is open.`
}
