import * as core from 'zod/v4/core'
import {
  canAccept,
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  restoreFromSnapshot,
  toIssues,
  toPayloadSchema,
  toolName,
  toToolInputSchema,
  type ClarifyPayload,
  type ErrorCode,
  type FlowDefinition,
  type FlowSnapshot,
  type JsonObjectSchema,
  type SchemaIssue,
  type UntypedEvent,
} from '../index.ts'
import type { ListedFlows } from './agent/describe.ts'
import { follow, type RequestOutcome } from './agent/outcome.ts'
import type { AgentSetting } from './agent/toolbox.ts'
import type { PromptInput } from './agent/turn.ts'
import { openingHasConsequences } from './consequences.ts'
import type { OpenRequest, SendRequest } from './engine.ts'
import {
  askAboutEvent,
  askAboutUnmatched,
  askToDo,
  askToOpen,
  askWhich,
  openingAnswer,
  replacing,
  type AnswerFlow,
} from './matching/questions.ts'
import type { ActiveFlow, IntentCandidate, IntentMatcher, MatchResult } from './matching/types.ts'
import type { Reading } from './reading.ts'
import { createConsent, listPermitted } from './seen.ts'
import type { Refusal, Turn } from './turns.ts'

export interface MatchOptions extends Omit<AgentSetting, 'includeFlowData'> {
  matcher: IntentMatcher
  /** Below this confidence, or below the intent's own if that is lower, the user is told what is possible instead */
  minimumConfidence: number
  /** Two candidates this close together are a question to the user */
  ambiguityMargin: number
}

const maximumChoices = 5
const maximumTitles = 6

type Selection = Omit<IntentCandidate, 'confidence'> & Pick<Reading, 'confidence'>
type ChosenEvent = Extract<MatchResult, { type: 'event' }>
type Dismissal = Extract<MatchResult, { type: 'dismiss' }>

/** An event without the nulls that a model writes for what was not mentioned */
function withoutNulls(flow: FlowDefinition, given: UntypedEvent): UntypedEvent {
  const schema = flow.events[given.type]
  return schema ? { ...dropNullOptionals(schema, given), type: given.type } : given
}

/** Why a Flow would refuse an event as this snapshot shows it */
function refusalOf(
  flow: FlowDefinition,
  snapshot: FlowSnapshot,
  given: UntypedEvent,
): ErrorCode | undefined {
  const parsed = parseClientEvent(flow, withoutNulls(flow, given))
  if (!parsed.ok) return parsed.code
  const isTaken = canAccept(flow, restoreFromSnapshot(flow, snapshot), parsed.event)
  return isTaken ? undefined : 'INVALID_TRANSITION'
}

/** Asks the matcher what a message means, and acts on that or asks the user */
export async function actOnMatch(
  options: MatchOptions,
  { text, messages, seen, signal, answer }: PromptInput,
  turn: Turn,
): Promise<void> {
  const { registry, engine, session, matcher, generateId } = options
  const { minimumConfidence, ambiguityMargin, consequentialEvents } = options
  const consent = createConsent({
    registry,
    consequentialEvents,
    getFlows: engine.getSnapshots,
    seen,
  })
  const reportFault = (cause: unknown) =>
    engine.report(FlowError.from(cause), { operation: 'prompt' })
  const reply = answer.say

  /** A matcher also asks about events that the user did not mean, so one whose guard throws must not end the message */
  function describeRefusals(flow: FlowDefinition, snapshot: FlowSnapshot): ActiveFlow['refusalOf'] {
    const faulty = new Set<string>()
    return (event) => {
      try {
        return refusalOf(flow, snapshot, event)
      } catch (cause) {
        if (!faulty.has(event.type)) reportFault(cause)
        faulty.add(event.type)
        return FlowError.from(cause).code
      }
    }
  }

  const conditions = { signal, assertAllowed: consent.assertAllowed }

  const listOpen = () => listPermitted(options)
  const open = listOpen()
  const [active, ...others] = open.active
  const activeFlow = active && describeActive(active, open)
  // What an overlay covers is not what the user talks about
  const otherFlows =
    active?.displayMode === 'inline'
      ? others
          .filter(({ displayMode }) => displayMode === 'inline')
          .map((other) => describeActive(other, open))
      : []
  const tools = registry.toToolDefinitions({ session, activeFlow: active?.intentId })

  const wasOffered = (intentId: string): boolean => {
    const isOffered = tools.some((tool) => tool.intentId === intentId)
    if (!isOffered) {
      reportFault(new Error(`The matcher chose "${intentId}", which it was not offered`))
    }
    return isOffered
  }

  /** Whether a match is worth a look. The intent's own minimum decides afterwards, if it is higher */
  function counts(intentId: string | undefined, confidence: number | undefined): boolean {
    const intent = intentId === undefined ? undefined : registry.getRegistration(intentId)?.intent
    const minimum = Math.min(minimumConfidence, intent?.minimumConfidence ?? minimumConfidence)
    return confidence === undefined || confidence >= minimum
  }

  /** What an answer that opens this intent says */
  function answerFor(intentId: string, found: Partial<Selection> = {}): AnswerFlow {
    const { entities, unmatched } = found
    const { meta, entities: schema } = registry.getFlow(intentId)!
    const { title, description: about } = meta
    return { intentId, title, about, inputSchema: toToolInputSchema(schema), entities, unmatched }
  }

  function describeActive(snapshot: FlowSnapshot, { waiting }: ListedFlows): ActiveFlow {
    const { instanceId, intentId, title, state, props, context, dismissable } = snapshot
    const { flow, hydrator } = registry.getRegistration(intentId) ?? {}
    const schemas = flow?.events ?? {}
    const parent = waiting.find((other) => other.instanceId === snapshot.parentInstanceId)
    return {
      instanceId,
      intentId,
      title,
      state,
      props,
      context,
      dismissable,
      ...(flow && { refusalOf: describeRefusals(flow, snapshot) }),
      ...(hydrator?.instanceKey && { isReplaceable: true }),
      ...(parent && { parent: { intentId: parent.intentId, title: parent.title } }),
      events: snapshot.events.map((type) => {
        const inputSchema = toPayloadSchema(schemas[type])
        return { type, ...(inputSchema && { inputSchema }) }
      }),
    }
  }

  function describeCapabilities(): string {
    const titles = tools.slice(0, maximumTitles).map(({ title }) => title)
    return titles.length > 0
      ? `I am not sure what you mean. I can help with: ${titles.join(', ')}.`
      : 'I am not sure what you mean, and there is nothing I can open for you right now.'
  }

  /**
   * Whether a request goes ahead, before anything happens
   *
   * It returns why the user has to be asked. Anything else that is wrong is shown, and is null.
   */
  function judge(request: OpenRequest | SendRequest): Refusal | null | undefined {
    try {
      engine.check(request)
      return undefined
    } catch (thrown) {
      const error = FlowError.from(thrown)
      if (error.code === 'NEEDS_CLARIFICATION') return error.details as unknown as Refusal
      answer.fail(error)
      return null
    }
  }

  const leaveToUser = ({ title }: FlowSnapshot) =>
    reply(`Please look at ${title} and confirm it there.`)

  /** A Flow shows why it went back to where it was. Anything else is about the message */
  function showFailure({ error, changed }: RequestOutcome, instanceId: string): void {
    if (!error) return
    if (changed.has(instanceId)) answer.fail(error, instanceId)
    // Whoever stopped the answer knows why nothing came of it
    else if (!signal.aborted) answer.fail(error)
  }

  /**
   * Finds out whether a Flow can open, and asks the user where it cannot
   *
   * `alsoFound` is what the matcher found beside it. `replaces` is the open Flow that the user gives up for it,
   * which closes when they have answered.
   */
  function prepare(
    selection: Selection,
    { alsoFound = [], replaces }: { alsoFound?: Selection[]; replaces?: string } = {},
  ): (OpenRequest & { entities: Record<string, unknown> }) | undefined {
    const { intentId, entities, confidence, unmatched } = selection
    const ask = (clarify: ClarifyPayload) =>
      turn.ask(replaces === undefined ? clarify : replacing(clarify, replaces))
    const flow = registry.getFlow(intentId)
    if (!wasOffered(intentId) || !flow) {
      reply(describeCapabilities())
      return undefined
    }
    const given = dropNullOptionals(flow.entities, entities)
    const wanted = answerFor(intentId, { entities: given, unmatched })
    const parsed = core.safeParse(flow.entities, given)
    if (!parsed.success) {
      const [issue] = toIssues(parsed.error)
      ask(askFor(issue, wanted.inputSchema, wanted))
      return undefined
    }
    const request = { intentId, entities: given, reading: { confidence, unmatched } }
    const refusal = judge(request)
    if (refusal === null) return undefined
    if (refusal?.reason === 'unmatched') {
      const { disambiguateFrom } = registry.getRegistration(intentId)!.intent
      ask(
        askAboutUnmatched(wanted, refusal.unmatched, {
          likeliest: [wanted, ...alsoFound.map((other) => answerFor(other.intentId, other))],
          alternatives: tools
            .filter((tool) => disambiguateFrom.includes(tool.intentId))
            .map((tool) => answerFor(tool.intentId)),
        }),
      )
      return undefined
    }
    // A press on the answer is the user's own yes to what the Flow sets off as it opens
    const needsYes =
      consequentialEvents !== 'always' && openingHasConsequences({ registry }, { intentId })
    if (refusal || needsYes) {
      ask(askToOpen([wanted]))
      return undefined
    }
    const heldBack = consent.findHeldBackByOpening(flow.meta.displayMode, replaces)
    if (!heldBack) return request
    leaveToUser(heldBack)
    return undefined
  }

  async function start(
    request: OpenRequest & { entities: Record<string, unknown> },
  ): Promise<void> {
    const { intentId, entities, reading } = request
    const confidence = reading?.confidence
    const id = generateId()
    answer.startCall({ id, name: toolName(intentId), input: entities })
    let opened: FlowSnapshot | undefined
    const { error } = await follow(async (watcher) => {
      opened = await engine.open(request, watcher, conditions)
    })
    if (opened) {
      const { instanceId, state } = opened
      answer.endCall(id, { instanceId, state, ...(confidence !== undefined && { confidence }) })
    }
    if (!error) return
    answer.endCall(id, { error: { code: error.code, message: error.message } })
    if (!signal.aborted) showRefusedOpening(error)
  }

  /** Turns a Flow that could not open, but knows a better one, into an offer */
  function showRefusedOpening(error: FlowError): void {
    const offer =
      error.code === 'HYDRATION_FAILED'
        ? error.recovery?.find(({ type, intentId }) => type === 'invoke' && intentId)
        : undefined
    if (!offer) {
      answer.fail(error)
      return
    }
    const { label, intentId, entities } = offer
    reply(error.message)
    turn.ask({
      message: `Would you like to open ${label} instead?`,
      options: [{ label, intentId, ...(entities && { entities }) }],
    })
  }

  async function choose(candidates: IntentCandidate[]): Promise<void> {
    const ranked = candidates
      .filter(({ intentId }) => wasOffered(intentId))
      .sort((first, second) => second.confidence - first.confidence)
      // The best of each intent; a matcher may find one in several ways
      .filter(
        ({ intentId }, position, all) =>
          all.findIndex((other) => other.intentId === intentId) === position,
      )
    const [best, ...following] = ranked.filter(({ intentId, confidence }) =>
      counts(intentId, confidence),
    )
    if (!best) {
      reply(describeCapabilities())
      return
    }

    const close = following.filter(
      // The small allowance is for sums such as 0.8 - 0.7, which comes out above 0.1
      ({ confidence }) => best.confidence - confidence <= ambiguityMargin + 1e-9,
    )
    if (close.length > 0) {
      turn.ask(askWhich([best, ...close].map((found) => answerFor(found.intentId, found))))
      return
    }
    const request = prepare(best, { alsoFound: ranked.filter((other) => other !== best) })
    if (request) await start(request)
  }

  async function act(chosen: ChosenEvent): Promise<void> {
    const { event: given, instanceId: wantedId = active?.instanceId } = chosen
    const { confidence, unmatched } = chosen
    const wanted = open.active.find(({ instanceId }) => instanceId === wantedId)
    if (!counts(wanted?.intentId, confidence)) {
      reply(describeCapabilities())
      return
    }
    // The user can press something while a matcher works
    const target = wanted && engine.get(wanted.instanceId)
    const flow = target && registry.getFlow(target.intentId)
    if (!target || !flow) {
      reply('There is nothing open to do that in.')
      return
    }
    const schema = flow.events[given.type]
    const event = withoutNulls(flow, given)
    const parsed = parseClientEvent(flow, event)
    if (!parsed.ok && schema) {
      turn.ask(askFor(parsed.issues[0], toToolInputSchema(schema)))
      return
    }
    const { instanceId, revision, title } = target
    if (!parsed.ok) {
      reportFault(new Error(`The matcher chose the event "${event.type}", which does not exist`))
      reply(`That is not possible in ${title}.`)
      return
    }
    const reading = { confidence, unmatched }
    const request = { instanceId, event, reading, expectedRevision: revision, isFromWords: true }
    const refusal = judge(request)
    if (refusal === null) return
    if (refusal) {
      const action = { type: 'event', event, unmatched } as const
      turn.ask(
        refusal.reason === 'unmatched'
          ? askAboutEvent(title, action, refusal.unmatched)
          : askToDo(title, action),
      )
      return
    }
    const heldBack = consent.findHeldBack(target, parsed.event as UntypedEvent)
    if (heldBack) {
      leaveToUser(heldBack)
      return
    }
    const outcome = await follow((watcher) => engine.send(request, watcher, conditions))
    showFailure(outcome, instanceId)
  }

  /** Whether a Flow that was offered needs the one that was closed since */
  function isGone(intentId: string): boolean {
    const isOffered = (tool: { intentId: string }) => tool.intentId === intentId
    const activeNow = listOpen().active[0]?.intentId
    return (
      tools.some(isOffered) &&
      !registry.toToolDefinitions({ session, activeFlow: activeNow }).some(isOffered)
    )
  }

  async function dismiss({ then: wanted, confidence }: Dismissal): Promise<void> {
    const then = wanted && { ...wanted, confidence: wanted.confidence ?? confidence }
    if (!(then ? counts(then.intentId, then.confidence) : counts(undefined, confidence))) {
      reply(describeCapabilities())
      return
    }
    // First, because the answer to a question would close it too
    const heldBack = active && consent.findHeldBack(engine.get(active.instanceId) ?? active)
    if (heldBack) {
      leaveToUser(heldBack)
      return
    }
    // Nothing closes before it is clear what comes next
    const request = then && prepare(then, { replaces: active?.instanceId })
    if (then && !request) return

    if (active) {
      const { instanceId, revision: expectedRevision } = active
      const outcome = await follow((watcher) =>
        engine.dismiss(instanceId, 'cancelled', watcher, { ...conditions, expectedRevision }),
      )
      if (outcome.error) {
        showFailure(outcome, instanceId)
        return
      }
    }
    if (!request) {
      reply(active ? `I closed ${active.title}.` : 'There is nothing open to close.')
      return
    }
    if (active && isGone(request.intentId)) {
      const { title } = registry.getFlow(request.intentId)!.meta
      reply(`I closed ${active.title}. ${title} is not possible without it.`)
    } else await start(request)
  }

  /** A question of the matcher. A press on an answer closes the Flow it names, so that has to be allowed */
  function askOwnQuestion(clarify: ClarifyPayload): void {
    for (const { replaces } of clarify.options ?? []) {
      const heldBack = consent.findHeldBackByOpening('inline', replaces)
      if (heldBack) {
        leaveToUser(heldBack)
        return
      }
    }
    turn.ask(clarify)
  }

  let result: MatchResult | undefined
  try {
    result = await matcher.match({
      text,
      messages,
      tools,
      ...(activeFlow && { activeFlow }),
      ...(otherFlows.length > 0 && { otherFlows }),
      signal,
    })
  } catch (error) {
    if (!signal.aborted) reportFault(error)
  }
  if (signal.aborted) return
  if (!result) {
    reply('Sorry, I could not work out what you mean just now. Please try again.')
    return
  }

  switch (result.type) {
    case 'candidates':
      await choose(result.candidates)
      return
    case 'event':
      await act(result)
      return
    case 'dismiss':
      await dismiss(result)
      return
    case 'clarify':
      askOwnQuestion(result.clarify)
      return
    case 'reply':
      reply(result.text.trim() || describeCapabilities())
  }
}

/** Asks for one field; offers its values when it has a few and a Flow to start with them */
function askFor(
  issue: SchemaIssue | undefined,
  schema: JsonObjectSchema,
  flow?: AnswerFlow,
): ClarifyPayload {
  const field = issue?.path.split(/[.[]/)[0]
  // The application wrote it for the user
  if (issue?.code === 'custom') return { message: issue.message, ...(field && { field }) }
  if (!field) return { message: 'Could you say that with a little more detail?' }
  const property = schema.properties[field] as
    | { enum?: unknown[]; description?: string; minimum?: number; maximum?: number }
    | undefined
  const name = property?.description ?? readable(field)
  const { minimum, maximum } = property ?? {}
  if (issue?.code === 'too_big' && maximum !== undefined) {
    return { message: `The ${name} can be at most ${maximum}.`, field }
  }
  if (issue?.code === 'too_small' && minimum !== undefined) {
    return { message: `The ${name} must be at least ${minimum}.`, field }
  }
  const choices = (property?.enum ?? []).filter((choice) => typeof choice === 'string')
  return {
    message:
      choices.length > 0 ? `Which ${name}: ${choices.join(', ')}?` : `Please tell me the ${name}.`,
    field,
    ...(flow &&
      choices.length > 0 && {
        options: choices
          .slice(0, maximumChoices)
          .map((choice) =>
            openingAnswer({ ...flow, entities: { ...flow.entities, [field]: choice } }, choice),
          ),
      }),
  }
}

/** "paymentMethods" as it stands in a sentence */
function readable(field: string): string {
  return field
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .replaceAll(/[_-]+/g, ' ')
    .toLowerCase()
}
