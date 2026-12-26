import {
  dropNullOptionals,
  FlowError,
  parseClientEvent,
  type FlowErrorPayload,
  type FlowSnapshot,
  type Session,
  type UntypedEvent,
} from '@intentflow/core'
import { hasConsequences, openingHasConsequences, type FlowServer } from '@intentflow/server'
import type {
  CallToolResult,
  InputRequiredResult,
  ServerContext,
} from '@modelcontextprotocol/server'
import type * as z from 'zod'
import * as core from 'zod/v4/core'
import { collect, type Answer } from './answer.ts'
import type { Confirmation } from './confirmation.ts'
import { toWords } from './describe.ts'
import { canShowViews, type HostCapabilities } from './host.ts'
import type { Results } from './results.ts'
import type { Caller, Threads } from './threads.ts'
import type { UiAnswer, uiRequestSchema } from './ui-protocol.ts'

export const GET_TOOL = 'flow_get'
export const SEND_EVENT_TOOL = 'flow_send_event'

export type ToolResult = CallToolResult | InputRequiredResult

export interface CallsOptions {
  flows: FlowServer
  threads: Threads
  results: Results
  confirmation: Confirmation
  hasView: boolean
  confirm: 'user' | 'trust-host'
  isReadOnly: (intentId: string) => boolean
}

/** An instance as a model names it */
interface InstanceInput {
  instanceId: string
  /** The thread of an anonymous caller */
  thread?: string
}

export interface ModelEventInput extends InstanceInput {
  event: string
  payload?: Record<string, unknown>
}

/** Who calls, and through which host */
export interface Call extends Caller {
  capabilities: HostCapabilities
  context: ServerContext
}

/** A caller with the thread its call acts in */
interface Access {
  session: Session
  threadId: string
}

/** What the tools do, for the caller that the application named */
export function createCalls(options: CallsOptions) {
  const { flows, threads, results, confirmation, isReadOnly } = options

  const showsViews = ({ capabilities }: Call) => options.hasView && canShowViews(capabilities)

  async function accessOf(caller: Caller, handle: string | undefined): Promise<Access> {
    const threadId = await threads.find(caller, handle)
    if (threadId === undefined) {
      throw new FlowError(
        'INSTANCE_NOT_FOUND',
        'This is not available without the thread that came with it.',
      )
    }
    return { session: caller.session, threadId }
  }

  /** The event as the Flow would take it; throws when the Flow has no such event */
  function parseEvent({ instanceId, intentId }: FlowSnapshot, event: UntypedEvent): UntypedEvent {
    const flow = flows.registry.getFlow(intentId)
    if (!flow) throw new FlowError('FLOW_NOT_FOUND', 'This is no longer available.', { instanceId })
    const parsed = parseClientEvent(flow, event)
    if (parsed.ok) return parsed.event as UntypedEvent
    if (parsed.code === 'INVALID_EVENT') {
      throw new FlowError(parsed.code, `This Flow has no event "${event.type}".`, { instanceId })
    }
    throw new FlowError(parsed.code, 'Some of the details are missing or not valid.', {
      instanceId,
      details: { issues: parsed.issues },
    })
  }

  /** Nobody said no, so the model must not tell the user that they did */
  function needsUser(
    reason: 'unavailable' | 'unanswered',
    instanceId: string,
    call: Call,
  ): FlowErrorPayload {
    const message = showsViews(call)
      ? 'Only the user can do this. Ask them to use the Flow that is shown to them, and do not send it again.'
      : reason === 'unavailable'
        ? 'Only the user can do this, and this host cannot ask them to confirm it. Tell them to do it in the application itself.'
        : 'Only the user can do this, and the question to them was closed without an answer, so nothing changed. Tell them that it still needs their yes, and do not send it again unless they ask for it.'
    return new FlowError('PERMISSION_DENIED', message, { instanceId }).toPayload()
  }

  /** Whether the user has to agree before a Flow opens, because that can already run a handler */
  function needsYesToOpen(
    intentId: string,
    entities: Record<string, unknown>,
    { session }: Call,
  ): boolean {
    const { registry } = flows
    const flow = registry.getFlow(intentId)
    if (options.confirm === 'trust-host' || !flow) return false
    if (!openingHasConsequences(registry, { intentId, isReadOnly })) return false
    // Nobody should confirm what will be refused
    return (
      registry.checkPermissions(intentId, session).allowed &&
      core.safeParse(flow.entities, dropNullOptionals(flow.entities, entities)).success
    )
  }

  /** Runs what the user did in the view. The view's token tells that it was not the model */
  async function runViewMessage(
    { viewTokens, message }: z.infer<typeof uiRequestSchema>,
    call: Call,
  ): Promise<{ answer: UiAnswer; threadId: string }> {
    const { session, context } = call
    // In a host that shows no views, whoever has a token is not one
    const tokens = showsViews(call) ? viewTokens : []
    const read = await Promise.all(tokens.map((token) => threads.readViewToken(token, call)))
    const claims = read.filter((claim) => claim !== undefined)
    const named =
      message.type === 'event' || message.type === 'dismiss' ? message.instanceId : undefined
    const claim = claims.find(({ instanceId }) => named === undefined || instanceId === named)
    if (!claim) {
      throw new FlowError('PERMISSION_DENIED', 'This can only be used from the Flow itself.', {
        instanceId: named,
        ...(message.type !== 'sync' && { eventId: message.eventId }),
      })
    }

    const { threadId } = claim
    const request = { session, threadId, signal: context.mcpReq.signal, byUser: true }
    switch (message.type) {
      case 'event': {
        const { instanceId, event, eventId, expectedRevision, pendingEventIds } = message
        const seen = { expectedRevision, pendingEventIds }
        const sent = flows.send({ ...request, instanceId, event, eventId, ...seen })
        return { answer: await collect(sent), threadId }
      }
      case 'dismiss': {
        const { instanceId, reason, eventId, expectedRevision, pendingEventIds } = message
        const seen = { expectedRevision, pendingEventIds }
        const dismissed = flows.dismiss({ ...request, instanceId, reason, eventId, ...seen })
        return { answer: await collect(dismissed), threadId }
      }
      case 'invoke': {
        const { intentId, entities, eventId } = message
        const invoked = flows.invoke({
          ...request,
          intentId,
          entities,
          eventId,
          displayMode: 'inline',
        })
        return { answer: await collect(invoked), threadId }
      }
      case 'sync': {
        const shown = claims.filter((other) => other.threadId === threadId)
        const instanceIds = shown.map(({ instanceId }) => instanceId)
        return { answer: await collect(flows.sync({ ...request, instanceIds })), threadId }
      }
      default:
        return message satisfies never
    }
  }

  return {
    async open(
      intentId: string,
      entities: Record<string, unknown>,
      call: Call,
    ): Promise<ToolResult> {
      const { session, context } = call
      const { signal } = context.mcpReq
      let threadId = await threads.start(call)
      let eventId: string | undefined
      if (needsYesToOpen(intentId, entities, call)) {
        const flow = flows.registry.getFlow(intentId)!
        const outcome = await confirmation.ofOpening({ flow, entities, threadId }, call)
        if (outcome.type === 'question') return outcome.result
        if (outcome.type !== 'confirmed') return results.ofFailure(notOpened(outcome.type))
        ;({ threadId, eventId } = outcome)
      }
      const answer = await collect(
        // A host shows each call by itself, so no Flow takes the place of another
        flows.invoke({
          intentId,
          entities,
          session,
          threadId,
          displayMode: 'inline',
          eventId,
          signal,
        }),
      )
      const [opened] = answer.snapshots
      if (!opened) return results.ofFailure(answer.errors[0] ?? cancelled(), answer, threadId)
      const isShown = showsViews(call)
      const advice = isShown
        ? `If your host shows Flows, the user sees this one and acts on it there; call \`${GET_TOOL}\` before you say how it stands. Otherwise tell the user what it shows and what they can do.`
        : call.resolvedThread !== undefined
          ? `The application may show this to the user, who then acts on it there; call \`${GET_TOOL}\` before you say how it stands.`
          : `The user does not see this. Tell them what it shows and what they can do, and send what they choose with \`${SEND_EVENT_TOOL}\`.`
      return {
        ...results.ofFlow(opened, answer, threadId, advice),
        ...(isShown && (await results.viewMeta(answer.snapshots, threadId))),
      }
    },

    async read({ instanceId, thread }: InstanceInput, call: Call): Promise<ToolResult> {
      const access = await accessOf(call, thread)
      const snapshot = await flows.get({ instanceId, ...access })
      // What it waits for may be a child Flow, and only a sync tells of those
      const { snapshots: family } = await collect(
        flows.sync({ ...access, instanceIds: [instanceId] }),
      )
      const current = family.find((member) => member.instanceId === instanceId) ?? snapshot
      const shown = family.length > 0 ? family : [current]
      return results.ofFlow(current, { snapshots: shown, errors: [] }, access.threadId)
    },

    /** Applies an event that the model sent, once the user agreed to it where that is needed */
    async sendModelEvent(
      { instanceId, thread, event: type, payload }: ModelEventInput,
      call: Call,
    ): Promise<ToolResult> {
      const { context } = call
      const access = await accessOf(call, thread)
      const { threadId } = access
      const snapshot = await flows.get({ instanceId, ...access })
      const unchanged: Answer = { snapshots: [snapshot], errors: [] }

      const isAnswer = context.mcpReq.inputResponses !== undefined
      let event: UntypedEvent
      let eventId: string = crypto.randomUUID()
      let expectedRevision: number | undefined
      try {
        event = parseEvent(snapshot, { ...payload, type })
        // Nobody should confirm what will be refused. An answer that comes twice finds the state changed
        if (!isAnswer && !snapshot.events.includes(type)) {
          throw new FlowError('INVALID_TRANSITION', 'This is not possible right now.', {
            instanceId,
          })
        }
        if (options.confirm !== 'trust-host') {
          // What has no consequences now may have some once the Flow has changed
          expectedRevision = snapshot.revision
          // An answer always counts: it can be a no to something that has none any more
          if (
            isAnswer ||
            (await hasConsequences(flows, { snapshot, event, isReadOnly, ...access }))
          ) {
            const flow = flows.registry.getFlow(snapshot.intentId)!
            const outcome = await confirmation.ofEvent({ flow, snapshot, threadId, event }, call)
            if (outcome.type === 'question') return outcome.result
            if (outcome.type === 'declined') {
              const advice = `The user did not confirm "${toWords(type)}", so nothing changed. Do not send it again unless they ask for it.`
              return results.ofFlow(snapshot, unchanged, threadId, advice)
            }
            if (outcome.type === 'unavailable' || outcome.type === 'unanswered') {
              const error = needsUser(outcome.type, instanceId, call)
              return results.ofFailure(error, { ...unchanged, errors: [error] }, threadId)
            }
            eventId = outcome.eventId
            expectedRevision = outcome.revision
          }
        }
      } catch (thrown) {
        const error = results.toPayload(thrown)
        return results.ofFailure(error, { ...unchanged, errors: [error] }, threadId)
      }

      const { signal } = context.mcpReq
      const answer = await collect(
        flows.send({ instanceId, event, eventId, expectedRevision, ...access, signal }),
      )
      const [error] = answer.errors
      if (error) return results.ofFailure(error, answer, threadId)
      const current = answer.snapshots.find((changed) => changed.instanceId === instanceId)
      return current
        ? results.ofFlow(current, answer, threadId)
        : results.ofFailure(cancelled(), undefined, threadId)
    },

    /** Answers the view, always in the same form, whatever went wrong */
    async answerView(request: z.infer<typeof uiRequestSchema>, call: Call): Promise<ToolResult> {
      try {
        const { answer, threadId } = await runViewMessage(request, call)
        return {
          ...results.ofView(answer, threadId),
          ...(await results.viewMeta(answer.snapshots, threadId)),
        }
      } catch (thrown) {
        return results.ofView({ snapshots: [], errors: [results.toPayload(thrown)] })
      }
    },
  }
}

/** Why a Flow that can act as soon as it opens did not */
function notOpened(reason: 'unavailable' | 'unanswered' | 'declined'): FlowErrorPayload {
  const messages = {
    unavailable:
      'Only the user can open this, because it can change something as soon as it opens, and this host cannot ask them to confirm it. Tell them to do it in the application itself.',
    unanswered:
      'Only the user can open this, and the question to them was closed without an answer, so nothing was opened. Tell them that it still needs their yes, and do not call it again unless they ask for it.',
    declined:
      'The user did not confirm this, so nothing was opened. Do not call it again unless they ask for it.',
  }
  return new FlowError('PERMISSION_DENIED', messages[reason]).toPayload()
}

/** The Flow server says nothing at all when the host cancelled the call before it began */
function cancelled(): FlowErrorPayload {
  return new FlowError('SERVICE_UNAVAILABLE', 'The call was cancelled.').toPayload()
}
