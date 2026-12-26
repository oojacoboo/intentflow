import {
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  toIssues,
  toolName,
  toToolInputSchema,
  type ClarifyOption,
  type ClarifyPayload,
  type FlowSnapshot,
  type JsonObjectSchema,
  type SchemaIssue,
  type Session,
  type UntypedEvent,
} from '@intentflow/core'
import * as core from 'zod/v4/core'
import type { TurnOutcome } from './agent/outcome.ts'
import { runTurn } from './agent/turn.ts'
import type { FlowAgent } from './agent/types.ts'
import { hasConsequences } from './consequences.ts'
import type { Engine, ShownFlows } from './engine.ts'
import type { GetInput } from './flow-server.ts'
import type {
  ActiveFlow,
  ConversationMessage,
  IntentCandidate,
  IntentMatcher,
  MatchResult,
} from './matching/types.ts'
import type { Emit } from './output.ts'
import type { FlowRegistry } from './registry.ts'

export interface PromptInput extends ShownFlows {
  text: string
  /** Earlier turns, oldest first, without `text` */
  messages?: ConversationMessage[]
  session: Session
  threadId: string
  /**
   * The revision of each Flow that was on the user's screen when they wrote, by instanceId
   *
   * With `consequentialEvents: 'shown'`, an agent can take what they wrote as their word on a Flow only
   * as they saw it. A Flow that is not named here counts as not seen. A matcher does not read it.
   */
  shownRevisions?: ShownFlows['shownRevisions']
  /**
   * The eventIds of what the user had done before they wrote, and the server had not answered yet
   *
   * A Flow that only these have changed since still counts as they saw it, unless one of them failed.
   */
  pendingEventIds?: ShownFlows['pendingEventIds']
  signal?: AbortSignal
}

export interface PromptOptions {
  registry: FlowRegistry
  engine: Engine
  matcher: IntentMatcher
  /** Answers in place of the matcher */
  agent?: FlowAgent
  agentTimeoutMs: number
  maximumToolCalls: number
  /** Below this confidence the user is told what is possible instead */
  minimumConfidence: number
  /** Two candidates this close together are a question to the user */
  ambiguityMargin: number
  /** In characters. Matching takes time for each one, and a model costs money */
  maximumPromptLength: number
  generateId: () => string
  debug: boolean
}

const maximumOptions = 3
const maximumChoices = 5
const maximumTitles = 6

interface Selection {
  intentId: string
  entities: Record<string, unknown>
  confidence?: number
}

/** Answers a user's message: hands it to the agent, or asks the matcher what it means and acts on that */
export function createPrompt(options: PromptOptions) {
  const { registry, engine, matcher, generateId, debug } = options
  const { minimumConfidence, ambiguityMargin, maximumPromptLength, agent } = options

  /** `outcome` hears of what an agent does to the Flows from elsewhere */
  return async (input: PromptInput, emit: Emit, outcome?: TurnOutcome): Promise<void> => {
    try {
      await answer(input, emit, outcome)
    } catch (thrown) {
      const error = FlowError.from(thrown)
      engine.report(error, { operation: 'prompt', threadId: input.threadId })
      emit({ type: 'error', error: error.toPayload({ debug }) })
    }
  }

  async function answer(input: PromptInput, emit: Emit, outcome?: TurnOutcome): Promise<void> {
    const { session, threadId, signal } = input
    const reportFault = (cause: unknown) =>
      engine.report(FlowError.from(cause), { operation: 'prompt', threadId })
    const reply = (text: string) => emit({ type: 'text', text })

    const text = input.text.trim()
    if (text === '' || text.length > maximumPromptLength) {
      const message =
        text === ''
          ? 'Please write a message.'
          : `Please write a shorter message, of at most ${maximumPromptLength} characters.`
      const error = new FlowError('INVALID_MESSAGE', message, { recoverable: true })
      emit({ type: 'error', error: error.toPayload() })
      return
    }

    if (agent) {
      const { agentTimeoutMs: timeoutMs, maximumToolCalls } = options
      const turn = { registry, engine, agent, timeoutMs, maximumToolCalls, generateId }
      await runTurn(turn, { ...input, text }, emit, outcome)
      return
    }

    const open = await engine.findOpen(input, emit)
    const [active, ...others] = open.active
    const activeFlow = active && describeActive(active, open.waiting)
    // What an overlay covers is not what the user talks about
    const otherFlows =
      active?.displayMode === 'inline'
        ? others
            .filter(({ displayMode }) => displayMode === 'inline')
            .map((other) => describeActive(other, open.waiting))
        : []
    const tools = registry.toToolDefinitions({ session, activeFlow: active?.intentId })

    /** Starts a Flow, or asks about the first entity that is missing or wrong */
    async function start({ intentId, entities, confidence }: Selection): Promise<void> {
      const flow = registry.getFlow(intentId)
      if (!flow || !tools.some((tool) => tool.intentId === intentId)) {
        reportFault(new Error(`The matcher chose "${intentId}", which it was not offered`))
        reply(describeCapabilities())
        return
      }
      const given = dropNullOptionals(flow.entities, entities)
      const parsed = core.safeParse(flow.entities, given)
      if (!parsed.success) {
        const [issue] = toIssues(parsed.error)
        emit({
          type: 'clarify',
          clarify: askFor(issue, toToolInputSchema(flow.entities), { intentId, entities: given }),
        })
        return
      }
      const selection = {
        type: 'selection',
        toolName: toolName(intentId),
        intentId,
        entities: given,
        ...(confidence !== undefined && { confidence }),
      } as const
      emit(selection)
      const instanceId = await engine.invoke(
        { intentId, entities: given, session, threadId, signal },
        suggesting(emit),
      )
      if (instanceId !== undefined) emit({ ...selection, instanceId })
    }

    function describeCapabilities(): string {
      const titles = tools.slice(0, maximumTitles).map(({ title }) => title)
      return titles.length > 0
        ? `I am not sure what you mean. I can help with: ${titles.join(', ')}.`
        : 'I am not sure what you mean, and there is nothing I can open for you right now.'
    }

    async function choose(candidates: IntentCandidate[]) {
      const ranked = candidates
        .filter(({ intentId }) => {
          const isOffered = tools.some((tool) => tool.intentId === intentId)
          if (!isOffered) {
            reportFault(new Error(`The matcher chose "${intentId}", which it was not offered`))
          }
          return isOffered
        })
        .toSorted((first, second) => second.confidence - first.confidence)
        // The best of each intent; a matcher may find one in several ways
        .filter(
          ({ intentId }, position, all) =>
            all.findIndex((other) => other.intentId === intentId) === position,
        )
      const [best] = ranked
      if (!best || !(best.confidence >= minimumConfidence)) {
        reply(describeCapabilities())
        return
      }

      const close = ranked.filter(
        // The small allowance is for sums such as 0.9 - 0.8
        ({ confidence }) => best.confidence - confidence <= ambiguityMargin + 1e-9,
      )
      if (close.length === 1) {
        await start(best)
        return
      }
      emit({
        type: 'clarify',
        clarify: {
          message: 'Which of these do you mean?',
          options: close.slice(0, maximumOptions).map(({ intentId, entities }): ClarifyOption => {
            const { title, description } = registry.getFlow(intentId)!.meta
            return {
              label: title,
              description,
              intentId,
              ...(Object.keys(entities).length > 0 && { entities }),
            }
          }),
        },
      })
    }

    async function act(given: UntypedEvent, wantedId = active?.instanceId): Promise<void> {
      const target = open.active.find(({ instanceId }) => instanceId === wantedId)
      const flow = target && registry.getFlow(target.intentId)
      if (!target || !flow) {
        reply('There is nothing open to do that in.')
        return
      }
      const schema = flow.events[given.type]
      const event = schema ? { ...dropNullOptionals(schema, given), type: given.type } : given
      const parsed = parseClientEvent(flow, event)
      if (parsed.ok) {
        const { instanceId, revision } = target
        const reader = { registry, get: (request: GetInput) => engine.get(request) }
        const asked = { snapshot: target, event: parsed.event as UntypedEvent, session, threadId }
        // The matcher chose it for the Flow as it was, and the user can click while a model matches
        const expectedRevision = (await hasConsequences(reader, asked)) ? revision : undefined
        await engine.send(
          {
            instanceId,
            event,
            eventId: generateId(),
            expectedRevision,
            session,
            threadId,
            signal,
          },
          emit,
        )
        return
      }
      if (schema) {
        emit({ type: 'clarify', clarify: askFor(parsed.issues[0], toToolInputSchema(schema)) })
        return
      }
      reportFault(new Error(`The matcher chose the event "${event.type}", which does not exist`))
      reply(`That is not possible in ${target.title}.`)
    }

    /** Whether a Flow that was offered needs the one that was closed since */
    function isGone(intentId: string, stillActive: FlowSnapshot | undefined): boolean {
      const isOffered = (tool: { intentId: string }) => tool.intentId === intentId
      const activeFlowId = stillActive?.intentId
      return (
        tools.some(isOffered) &&
        !registry.toToolDefinitions({ session, activeFlow: activeFlowId }).some(isOffered)
      )
    }

    async function dismiss(then: Selection | undefined): Promise<void> {
      if (active) {
        let isRefused = false
        const { instanceId, revision: expectedRevision } = active
        await engine.dismiss(
          { instanceId, eventId: generateId(), expectedRevision, session, threadId, signal },
          (output) => {
            isRefused ||= output.type === 'error' && output.error.instanceId === active.instanceId
            emit(output)
          },
        )
        if (isRefused) return
      }
      if (then && active && isGone(then.intentId, (await engine.findOpen(input, emit)).active[0])) {
        const { title } = registry.getFlow(then.intentId)!.meta
        reply(`I closed ${active.title}. ${title} is not possible without it.`)
      } else if (then) await start(then)
      else reply(active ? `I closed ${active.title}.` : 'There is nothing open to close.')
    }

    let result: MatchResult | undefined
    emit({ type: 'step', name: 'match', phase: 'start' })
    try {
      result = await matcher.match({
        text,
        messages: input.messages ?? [],
        tools,
        ...(activeFlow && { activeFlow }),
        ...(otherFlows.length > 0 && { otherFlows }),
        ...(signal && { signal }),
      })
    } catch (error) {
      if (!signal?.aborted) reportFault(error)
    }
    emit({ type: 'step', name: 'match', phase: 'end' })
    if (signal?.aborted) return
    if (!result) {
      reply('Sorry, I could not work out what you mean just now. Please try again.')
      return
    }

    const isUnsure =
      (result.type === 'event' || result.type === 'dismiss') &&
      !((result.confidence ?? 1) >= minimumConfidence)
    if (isUnsure) {
      reply(describeCapabilities())
      return
    }

    switch (result.type) {
      case 'candidates':
        await choose(result.candidates)
        return
      case 'event':
        await act(result.event, result.instanceId)
        return
      case 'dismiss':
        await dismiss(result.then)
        return
      case 'clarify':
        emit({ type: 'clarify', clarify: result.clarify })
        return
      case 'reply':
        reply(result.text.trim() || describeCapabilities())
    }
  }

  function describeActive(active: FlowSnapshot, waiting: FlowSnapshot[]): ActiveFlow {
    const { instanceId, intentId, title, state, props, context, dismissable } = active
    const { flow, hydrator } = registry.getRegistration(intentId) ?? {}
    const schemas = flow?.events ?? {}
    const parent = waiting.find((other) => other.instanceId === active.parentInstanceId)
    return {
      instanceId,
      intentId,
      title,
      state,
      props,
      context,
      dismissable,
      ...(hydrator?.instanceKey && { isReplaceable: true }),
      ...(parent && { parent: { intentId: parent.intentId, title: parent.title } }),
      events: active.events.map((type) => {
        const schema = schemas[type]
        return { type, ...(schema && { inputSchema: toToolInputSchema(schema) }) }
      }),
    }
  }
}

/** Turns a Flow that could not open, but knows a better one, into an offer */
function suggesting(emit: Emit): Emit {
  return (output) => {
    const offer =
      output.type === 'error' && output.error.code === 'HYDRATION_FAILED'
        ? output.error.recovery?.find(({ type, intentId }) => type === 'invoke' && intentId)
        : undefined
    if (output.type !== 'error' || !offer) {
      emit(output)
      return
    }
    const { label, intentId, entities } = offer
    emit({ type: 'text', text: output.error.message })
    emit({
      type: 'clarify',
      clarify: {
        message: `Would you like to open ${label} instead?`,
        options: [{ label, intentId, ...(entities && { entities }) }],
      },
    })
  }
}

/** Asks for one field; offers its values when it has a few and a Flow to start with them */
function askFor(
  issue: SchemaIssue | undefined,
  schema: JsonObjectSchema,
  selection?: Selection,
): ClarifyPayload {
  const field = issue?.path.split(/[.[]/)[0]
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
    ...(selection &&
      choices.length > 0 && {
        options: choices.slice(0, maximumChoices).map((choice) => ({
          label: choice,
          intentId: selection.intentId,
          entities: { ...selection.entities, [field]: choice },
        })),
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
