import {
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  toIssues,
  toolName,
  toToolInputSchema,
  type ClarifyOption,
  type FlowErrorPayload,
  type FlowSnapshot,
  type JsonObjectSchema,
  type SchemaIssue,
  type UntypedEvent,
} from '@intentflow/core'
import * as core from 'zod/v4/core'
import { hasConsequences, mayStartChild, openingHasConsequences } from '../consequences.ts'
import { dependsOnPayload } from '../effects.ts'
import type { Engine, OpenFlows } from '../engine.ts'
import type { GetInput } from '../flow-server.ts'
import { createLock } from '../lock.ts'
import { clarificationSchema, readClarification, recordOf } from '../matching/clarification.ts'
import { withoutDemands } from '../matching/tool-schema.ts'
import type { Emit, FlowOutput } from '../output.ts'
import type { PromptInput } from '../prompt.ts'
import {
  CLARIFY_TOOL,
  DISMISS_TOOL,
  SEND_EVENT_TOOL,
  type FlowRegistry,
  type ToolDefinition,
} from '../registry.ts'
import { createDescriber } from './describe.ts'
import type {
  AgentTool,
  AgentToolError,
  AgentToolResult,
  FlowAgent,
  FlowDescription,
} from './types.ts'
import { describeValues } from './wording.ts'

export interface ToolboxOptions {
  registry: FlowRegistry
  engine: Engine
  agent: FlowAgent
  input: PromptInput
  /** The Flows when the user wrote */
  open: OpenFlows
  /** Counts a call of the turn; throws when it has none left */
  countCall: () => void
  /** Receives what the tools do to the Flows */
  emit: Emit
  generateId: () => string
}

export interface Toolbox extends Required<
  Pick<FlowAgent, 'consequentialEvents' | 'includeFlowData'>
> {
  tools: AgentTool[]
  flows: FlowDescription[]
  /** Whether the agent has asked the user something, which is the end of its turn */
  isTurnOver: () => boolean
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

/**
 * Makes the tools of one turn: every way in which an agent can act on the user's Flows
 *
 * What a model asks for goes through the same checks as what a client sends. An event with consequences
 * is held to the agent's `consequentialEvents` as well, so that no answer of a model can get around it.
 */
export async function createToolbox(options: ToolboxOptions): Promise<Toolbox> {
  const { registry, engine, agent, input, countCall, emit, generateId } = options
  const { consequentialEvents = 'shown', includeFlowData = true } = agent
  const { session, threadId, signal } = input
  const caller = { session, threadId, signal }
  const inTurn = createLock()
  let isTurnOver = false
  let isClosed = false

  const describer = createDescriber({
    registry,
    includeData: includeFlowData,
    isOnlyForUser,
  })
  const offered = registry.toToolDefinitions({ session, includeContextual: true })
  const intentOf = (name: string) => offered.find((tool) => tool.name === name)?.intentId

  /** Runs one operation of the engine, and keeps for the model what only the model can act on */
  async function act(operation: (collect: Emit) => Promise<unknown>) {
    const changed = new Map<string, FlowSnapshot>()
    const errors: FlowErrorPayload[] = []
    await operation((output: FlowOutput) => {
      if (output.type === 'flow') changed.set(output.snapshot.instanceId, output.snapshot)
      if (output.type === 'error') {
        const { instanceId, code } = output.error
        errors.push(output.error)
        // A Flow shows why it went back to where it was. Anything else only concerns the call of the model
        const isFailure = code !== 'INVALID_TRANSITION' && code !== 'STATE_CONFLICT'
        if (!isFailure || instanceId === undefined || !changed.has(instanceId)) return
      }
      emit(output)
    })
    if (signal?.aborted && changed.size === 0) throw new ToolRefusal(cancelled)
    return { changed, errors }
  }

  /** The result of a call that changed something: that Flow, and the others in short */
  async function resultFor(
    instanceId: string | undefined,
    { changed, errors }: Awaited<ReturnType<typeof act>>,
  ): Promise<AgentToolResult> {
    const [error] = errors
    if (error && changed.size === 0) return { error: toToolError(error) }
    const open = await engine.findOpen(input, emit)
    const described = await describer.describeAll(open, (snapshot) =>
      changed.has(snapshot.instanceId) ? 'full' : 'brief',
    )
    const ended = await Promise.all(
      [...changed.values()]
        .filter(({ status }) => status === 'dismissed')
        .map((snapshot) => describer.describe(open, snapshot, 'closed')),
    )
    const all = [...described, ...ended]
    const flow = all.find((candidate) => candidate.instanceId === instanceId)
    const otherFlows = all.filter((candidate) => candidate !== flow)
    return {
      ...(flow && { flow }),
      ...(otherFlows.length > 0 && { otherFlows }),
      ...(error && { error: toToolError(error) }),
    }
  }

  async function read(instanceId: unknown): Promise<FlowSnapshot> {
    const known = typeof instanceId === 'string' ? instanceId : ''
    try {
      return await engine.get({ instanceId: known, session, threadId })
    } catch (thrown) {
      const { code, message } = FlowError.from(thrown)
      const open = await engine.findOpen(input, emit)
      const otherFlows = await describer.describeAll(open, () => 'events')
      throw new ToolRefusal(
        { code, message: `${message} Use the instanceId of a Flow that is open.` },
        { otherFlows },
      )
    }
  }

  /** The Flow of a call that was refused, for the model to see what is possible in it */
  async function current({ instanceId }: FlowSnapshot): Promise<Pick<AgentToolResult, 'flow'>> {
    const flows = await describer.describeAll(await engine.findOpen(input, emit), () => 'events')
    const flow = flows.find((candidate) => candidate.instanceId === instanceId)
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

  /**
   * The Flow for which the agent may not send an event, or close its Flow without one; undefined when it may
   *
   * That is another one than the event's own when a child Flow can take its place: it closes, and its
   * parent hears of a dismissal. `passed` are the Flows that were looked at before.
   */
  async function findHeldBack(
    open: OpenFlows,
    snapshot: FlowSnapshot,
    event?: UntypedEvent,
    passed: ReadonlySet<string> = new Set(),
  ): Promise<FlowSnapshot | undefined> {
    if (consequentialEvents === 'always') return undefined
    const reader = {
      registry,
      get: async (request: GetInput) =>
        findIn(open, request.instanceId) ?? (await engine.get(request)),
    }
    const asked = { snapshot, event, session, threadId }
    if (consequentialEvents === 'never' || !wasFamilyShown(open, snapshot)) {
      return (await hasConsequences(reader, asked)) ? snapshot : undefined
    }
    if (!(await mayStartChild(reader, asked))) return undefined
    // Which place the child takes is not known before it starts
    const overlays = [...open.active, ...open.waiting].filter(
      ({ displayMode }) => displayMode !== 'inline',
    )
    return findNotReplaceable(open, overlays, new Set([...passed, snapshot.instanceId]))
  }

  async function findNotReplaceable(
    open: OpenFlows,
    overlays: FlowSnapshot[],
    passed?: ReadonlySet<string>,
  ): Promise<FlowSnapshot | undefined> {
    for (const overlay of overlays) {
      if (passed?.has(overlay.instanceId)) continue
      // oxlint-disable-next-line no-await-in-loop
      const heldBack = await findHeldBack(open, overlay, undefined, passed)
      if (heldBack) return heldBack
    }
    return undefined
  }

  /** Whether the agent would be refused an event, as far as that can be told without its payload */
  async function isOnlyForUser(
    open: OpenFlows,
    snapshot: FlowSnapshot,
    type: string,
  ): Promise<boolean> {
    if (!isJudgedByType(registry, snapshot, type)) return false
    return (await findHeldBack(open, snapshot, { type })) !== undefined
  }

  /** Holds back what runs a handler that may change something, unless the user has asked for it on sight */
  async function assertAllowed(snapshot: FlowSnapshot, event?: UntypedEvent): Promise<void> {
    const heldBack = await findHeldBack(await engine.findOpen(input, emit), snapshot, event)
    if (!heldBack) return
    if (heldBack.instanceId !== snapshot.instanceId) throw await cannotClose(heldBack)
    const { title } = snapshot
    throw new ToolRefusal(
      {
        code: 'PERMISSION_DENIED',
        message:
          consequentialEvents === 'never'
            ? `Only the user can do this, in "${title}" itself. Tell them so, and do not send it again.`
            : `Nothing was sent. The user has not seen "${title}" as it is now, so only they can do this. Ask them to look at it and to confirm, and end your turn.`,
      },
      await current(snapshot),
    )
  }

  async function cannotClose(snapshot: FlowSnapshot): Promise<ToolRefusal> {
    const { title } = snapshot
    return new ToolRefusal(
      {
        code: 'PERMISSION_DENIED',
        message:
          consequentialEvents === 'never'
            ? `Nothing was done, because it can close "${title}", and only the user may do that. Tell them so, and do not try it again.`
            : `Nothing was done, because it can close "${title}", which the user has not seen as it is now. Ask them to look at it and to say what they want, and end your turn.`,
      },
      await current(snapshot),
    )
  }

  async function openFlow(tool: ToolDefinition, given: Record<string, unknown>) {
    const { intentId, contextRequires } = tool
    const flow = registry.getFlow(intentId)!
    if (contextRequires) {
      const { active } = await engine.findOpen(input, emit)
      if (!active.some((other) => other.intentId === contextRequires.activeFlow)) {
        const required = registry.getFlow(contextRequires.activeFlow)?.meta.title
        throw new ToolRefusal({
          code: 'INVALID_TRANSITION',
          message: `This is possible only while "${required}" is open.`,
        })
      }
    }
    const entities = dropNullOptionals(flow.entities, given)
    const parsed = core.safeParse(flow.entities, entities)
    if (!parsed.success) throw invalidInput('INVALID_ENTITIES', toIssues(parsed.error))

    const { displayMode } = flow.meta
    if (displayMode !== 'inline') {
      const open = await engine.findOpen(input, emit)
      const heldBack = await findNotReplaceable(
        open,
        [...open.active, ...open.waiting].filter((other) => other.displayMode === displayMode),
      )
      if (heldBack) throw await cannotClose(heldBack)
    }
    if (consequentialEvents !== 'always' && openingHasConsequences(registry, { intentId })) {
      throw new ToolRefusal({
        code: 'PERMISSION_DENIED',
        message: `Nothing was opened. "${tool.title}" opens another Flow at once, which can set off something that only the user may do. Offer it as an option of ${CLARIFY_TOOL}, with the tool ${tool.name}, for them to open. The button gets its words from the Flow, not from you.`,
      })
    }

    let instanceId: string | undefined
    const outcome = await act(async (collect) => {
      instanceId = await engine.invoke({ intentId, entities, ...caller }, collect)
    })
    return resultFor(instanceId, outcome)
  }

  async function sendEvent({ instanceId, event: type, payload }: Record<string, unknown>) {
    const snapshot = await read(instanceId)
    const flow = registry.getFlow(snapshot.intentId)!
    const name = typeof type === 'string' ? type : ''
    const schema = Object.hasOwn(flow.events, name) ? flow.events[name] : undefined
    const given = recordOf(payload)
    const parsed = parseClientEvent(flow, {
      ...(schema ? dropNullOptionals(schema, given) : given),
      type: name,
    })
    if (!parsed.ok && parsed.code === 'INVALID_PAYLOAD') {
      throw invalidInput(parsed.code, parsed.issues, await current(snapshot))
    }
    if (!parsed.ok || !snapshot.events.includes(name)) {
      const accepted = snapshot.events.join(', ')
      throw new ToolRefusal(
        {
          code: parsed.ok ? 'INVALID_TRANSITION' : parsed.code,
          message: `"${snapshot.title}" does not take this event now. ${accepted ? `It takes: ${accepted}.` : 'It takes none.'}`,
        },
        await current(snapshot),
      )
    }
    const event = parsed.event as UntypedEvent
    await assertAllowed(snapshot, event)
    const { instanceId: target, revision } = snapshot
    const outcome = await act((collect) =>
      engine.send(
        // What was decided about the event holds for this revision only
        {
          instanceId: target,
          event,
          eventId: generateId(),
          expectedRevision: revision,
          ...caller,
        },
        collect,
      ),
    )
    return resultFor(target, outcome)
  }

  async function dismiss({ instanceId }: Record<string, unknown>) {
    const snapshot = await read(instanceId)
    await assertAllowed(snapshot)
    const { instanceId: target, revision: expectedRevision } = snapshot
    const outcome = await act((collect) =>
      engine.dismiss(
        { instanceId: target, eventId: generateId(), expectedRevision, ...caller },
        collect,
      ),
    )
    return resultFor(target, outcome)
  }

  async function ask(given: Record<string, unknown>): Promise<AgentToolResult> {
    const clarify = readClarification(given, intentOf)
    if (!clarify) {
      throw invalidInput('INVALID_PAYLOAD', [
        { path: 'message', code: 'invalid_type', message: 'The question is missing' },
      ])
    }
    const answers = clarify.options?.map(asItIs)
    emit({ type: 'clarify', clarify: { ...clarify, ...(answers && { options: answers }) } })
    isTurnOver = true
    return { endsTurn: true }
  }

  /**
   * An answer to a question, in the words of the server when a press on it can set something off at once
   *
   * The press is the user's yes, so what it is a yes to cannot be left to the model.
   */
  function asItIs(option: ClarifyOption): ClarifyOption {
    const { intentId, entities = {} } = option
    if (intentId === undefined || !openingHasConsequences(registry, { intentId })) return option
    const flow = registry.getFlow(intentId)!
    const given = dropNullOptionals(flow.entities, entities)
    const parsed = core.safeParse(flow.entities, given)
    if (!parsed.success) throw invalidInput('INVALID_ENTITIES', toIssues(parsed.error))
    const { title } = flow.meta
    const details = describeValues(parsed.data, toToolInputSchema(flow.entities))
    const label = details ? `${title}, with ${details}` : title
    if (label.length > maximumLabel) {
      throw new ToolRefusal({
        code: 'INVALID_ENTITIES',
        message: `The input for ${toolName(intentId)} has more details than the user can be shown on a button. Give fewer.`,
      })
    }
    const description = 'This can change something as soon as it opens.'
    return { label, description, intentId, entities: given }
  }

  /** Runs a call in its turn, and shows it to the client */
  function toTool(
    name: string,
    description: string,
    inputSchema: JsonObjectSchema,
    work: (given: Record<string, unknown>) => Promise<AgentToolResult>,
  ): AgentTool {
    const execute = (given: unknown) =>
      inTurn('', async (): Promise<AgentToolResult> => {
        if (isClosed || signal?.aborted) return { error: cancelled }
        try {
          countCall()
        } catch (thrown) {
          // Not shown to the client, so that a model in a loop cannot fill it either
          return { error: toToolError(FlowError.from(thrown).toPayload()) }
        }
        const toolCallId = generateId()
        emit({ type: 'toolCall', toolCallId, toolName: name, input: given ?? {} })
        const result = await answer(given)
        emit({ type: 'toolResult', toolCallId, result })
        return result
      })
    const answer = async (given: unknown): Promise<AgentToolResult> => {
      if (isTurnOver) return { error: waitsForUser, endsTurn: true }
      try {
        return await work(recordOf(given))
      } catch (thrown) {
        if (thrown instanceof ToolRefusal) return thrown.result
        const error = FlowError.from(thrown)
        engine.report(error, { operation: 'prompt', threadId })
        return { error: toToolError(error.toPayload()) }
      }
    }
    return Object.freeze({ name, description, inputSchema, execute })
  }

  const instanceId = { type: 'string', description: 'The instanceId of the Flow.' }
  const tools = [
    ...offered.map((tool) =>
      toTool(tool.name, describeTool(tool, registry), withoutDemands(tool.inputSchema), (given) =>
        openFlow(tool, given),
      ),
    ),
    toTool(
      SEND_EVENT_TOOL,
      'Does something in an open Flow for the user, such as choosing an option. The `events` of a Flow list what it takes now.',
      {
        type: 'object',
        properties: {
          instanceId,
          event: { type: 'string', description: 'The type of one of the events of the Flow.' },
          payload: { type: 'object', description: 'What the event needs, by its payload schema.' },
        },
        required: ['instanceId', 'event'],
      },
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
      'Asks the user one question and shows the answers as buttons. It ends your turn.',
      clarificationSchema(offered),
      ask,
    ),
  ]

  return {
    consequentialEvents,
    includeFlowData,
    tools,
    flows: await describer.describeAll(options.open),
    isTurnOver: () => isTurnOver,
    async close() {
      isClosed = true
      await inTurn('', async () => {})
    },
  }
}

/** The end of a child Flow acts on the Flows above it, so the user has to have seen those too */
function wasFamilyShown(open: OpenFlows, { instanceId, parentInstanceId }: FlowSnapshot): boolean {
  if (!open.asShown.has(instanceId)) return false
  if (parentInstanceId === undefined) return true
  const parent = findIn(open, parentInstanceId)
  return parent !== undefined && wasFamilyShown(open, parent)
}

function findIn(
  { active, waiting, finished }: OpenFlows,
  instanceId: string,
): FlowSnapshot | undefined {
  return [...active, ...waiting, ...finished].find((flow) => flow.instanceId === instanceId)
}

/**
 * Whether the type of an event says enough to ask for its consequences
 *
 * It does not when its payload can decide what the machine does. A handler runs whatever that holds.
 */
function isJudgedByType(registry: FlowRegistry, snapshot: FlowSnapshot, type: string): boolean {
  const registration = registry.getRegistration(snapshot.intentId)!
  const { handlers, isReadOnly } = registration
  return (handlers.has(type) && !isReadOnly) || !dependsOnPayload(registration, snapshot, type)
}

/** In characters */
const maximumLabel = 200

const cancelled: AgentToolError = {
  code: 'SERVICE_UNAVAILABLE',
  message: 'The turn is over, so nothing was done.',
}

const waitsForUser: AgentToolError = {
  code: 'INVALID_TRANSITION',
  message: 'You asked the user a question. Wait for the answer before you do anything else.',
}

function invalidInput(
  code: 'INVALID_ENTITIES' | 'INVALID_PAYLOAD',
  issues: SchemaIssue[],
  more?: Omit<AgentToolResult, 'error'>,
): ToolRefusal {
  return new ToolRefusal(
    {
      code,
      message:
        'The input does not fit. Correct it when the user has said what is needed, and ask them for it otherwise.',
      issues,
    },
    more,
  )
}

function describeTool(
  { description, contextRequires }: ToolDefinition,
  registry: FlowRegistry,
): string {
  if (!contextRequires) return description
  const title = registry.getFlow(contextRequires.activeFlow)?.meta.title
  return `${description}\nPossible only while "${title}" is open.`
}
