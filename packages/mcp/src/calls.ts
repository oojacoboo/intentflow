import {
  FlowError,
  toolName,
  toToolInputSchema,
  type FlowDefinition,
  type FlowSnapshot,
  type JsonObjectSchema,
  type Session,
} from '@intentflow/core'
import {
  eventLabel,
  leftOver,
  openingHasConsequences,
  takeReading,
  takeReplaces,
  type FlowEngineOptions,
  type FlowRegistry,
  type Reading,
} from '@intentflow/core/runtime'
import type {
  CallToolResult,
  InputRequiredResult,
  ServerContext,
} from '@modelcontextprotocol/server'
import * as z from 'zod'
import type { Confirmation, ConfirmationAnswer } from './confirmation.ts'
import { describeConfirmation, describeOpening, paragraphs } from './describe.ts'
import { canShowViews, type HostCapabilities } from './host.ts'
import { doesNotFit, isFault, Refusal } from './refusal.ts'
import {
  createReplay,
  instanceIdOf,
  parsedInput,
  type ModelEvent,
  type Replay,
  type Unanswered,
} from './replay.ts'
import type { Results } from './results.ts'
import { runForView } from './run-for-view.ts'
import type { Signer } from './signer.ts'
import { runRequestSchema, SESSION_META_KEY, type ViewMeta } from './ui-protocol.ts'

export const SEND_EVENT_TOOL = 'flow_send_event'

export type ToolResult = CallToolResult | InputRequiredResult

export interface CallsOptions extends Pick<
  FlowEngineOptions,
  'minimumConfidence' | 'whenUnmatched' | 'onDecision' | 'handlerTimeoutMs'
> {
  /** Name of the MCP server */
  name: string
  /** The Flows, with the application's API as this caller */
  registry: FlowRegistry
  session: Session
  capabilities: HostCapabilities
  context: ServerContext
  signer: Signer
  confirmation: Confirmation
  results: Results
  hasView: boolean
  confirm: 'user' | 'trust-host'
  describeFlow?: (snapshot: FlowSnapshot) => string | undefined
  isReadOnly: (intentId: string) => boolean
  onError: (error: FlowError) => void
}

/** The input of `flow_send_event` without the reading and `replaces` */
function eventCallSchema(tools: readonly string[]) {
  return z.object({
    tool: z.enum(tools).describe('The tool that opens the Flow'),
    input: z
      .record(z.string(), z.unknown())
      .describe(
        'The whole input of that tool, without "unmatched", "confidence" and "replaces", which belong beside it here',
      ),
    events: z
      .array(
        z.object({
          event: z.string().min(1).describe('One of the events the Flow lists, such as "CONFIRM"'),
          payload: z
            .record(z.string(), z.unknown())
            .optional()
            .describe('What the event asks for, if anything'),
        }),
      )
      .min(1)
      .max(20)
      .describe('What to do in the Flow, in this order'),
  })
}

export const eventCallInputSchema = (tools: readonly string[]): JsonObjectSchema =>
  toToolInputSchema(eventCallSchema(tools))

/** What one call does, for whoever made it. Nothing is kept after it */
export function createCalls(options: CallsOptions) {
  const { registry, session, capabilities, context, signer, confirmation, results, isReadOnly } =
    options
  const asker = { session, capabilities, context }
  const showsViews = options.hasView && canShowViews(capabilities)
  const reported = new WeakSet<FlowError>()

  /** The engine reports a fault and throws it too, and the application is to hear of it once */
  function report(error: FlowError): void {
    if (reported.has(error)) return
    reported.add(error)
    options.onError(error)
  }

  /** Whatever was thrown, as an error that is safe to send */
  function toError(thrown: unknown): FlowError {
    const error = FlowError.from(thrown)
    if (isFault(error)) report(error)
    return error
  }

  const start = (flow: FlowDefinition, instanceId: string): Replay =>
    createReplay({
      ...options,
      flow,
      instanceId,
      signal: context.mcpReq.signal,
      onError: report,
    })

  /** The id is the one of the question after a yes, and tells the same call again where nobody is asked */
  async function idOf(
    flow: FlowDefinition,
    asked: ConfirmationAnswer | undefined,
    call: { replaces?: string; input: Record<string, unknown>; events: readonly ModelEvent[] },
  ): Promise<string> {
    if (asked) return asked.instanceId
    const { replaces } = call
    return options.confirm === 'trust-host' && replaces !== undefined
      ? instanceIdOf(flow, { ...call, replaces })
      : crypto.randomUUID()
  }

  /** What the view needs besides the snapshot. It tells the user of an event that is `unanswered` */
  async function viewOf(
    replay: Replay,
    replaces: string | undefined,
    unanswered: Unanswered | undefined,
  ): Promise<ViewMeta> {
    const intentIds = registry.getFlows({ session }).map(({ intentId }) => intentId)
    const { _meta: meta } = context.mcpReq
    const conversation = meta?.[SESSION_META_KEY]
    return {
      token: await signer.seal('view', { userId: session.userId ?? null }),
      records: replay.getRecords().map((record) => ({
        ...record,
        displayMode: 'inline',
        ...(record.instanceId === unanswered?.instanceId && { unfinished: unanswered.event }),
      })),
      handles: Object.fromEntries(
        intentIds.map((intentId) => [
          intentId,
          [...(registry.getRegistration(intentId)?.handlers.keys() ?? [])],
        ]),
      ),
      readOnly: intentIds.filter(isReadOnly),
      server: options.name,
      ...(replaces !== undefined && { replaces }),
      ...(typeof conversation === 'string' && { session: conversation }),
    }
  }

  /** The Flow that a call opened, as it is now */
  async function ofOpened(
    snapshot: FlowSnapshot,
    replay: Replay,
    replaces: string | undefined,
    advice: (string | undefined)[],
    unanswered?: Unanswered,
  ): Promise<CallToolResult> {
    return results.ofFlow(snapshot, replay.getSnapshots(), {
      advice: paragraphs(advice),
      ...(showsViews && { view: await viewOf(replay, replaces, unanswered) }),
    })
  }

  /**
   * Runs the step that can change something, and says what came of it
   *
   * A handler that gave no answer may have done it. A press in the card has the key of this try, so the API can
   * tell that it is the same one. A new call would have a key of its own, so the model is told to send none.
   */
  async function ofLastStep(
    replay: Replay,
    replaces: string | undefined,
    reading: Reading,
    step: () => Promise<FlowSnapshot>,
  ): Promise<CallToolResult> {
    const outcome = await step().catch(toError)
    const unanswered = replay.findUnanswered()
    if (!unanswered) {
      if (outcome instanceof FlowError) throw outcome
      return ofOpened(outcome, replay, replaces, [afterOpening, leftOver(reading)])
    }
    const snapshot = replay.getSnapshot()
    if (showsViews && snapshot) {
      const advice = [notSeen, inCard, leftOver(reading)]
      return ofOpened(snapshot, replay, replaces, advice, unanswered)
    }
    const code = outcome instanceof FlowError ? outcome.code : 'MUTATION_FAILED'
    const refusal = new Refusal(code, `${notSeen} ${checkFirst}`)
    return results.ofFailure(refusal, { snapshots: replay.getSnapshots() })
  }

  /** The Flow before its last event, for the user to do that in the card. Refused where nobody would see one */
  function leaveToUser(
    replay: Replay,
    replaces: string | undefined,
    reading: Reading,
  ): Promise<CallToolResult> {
    const snapshot = replay.getSnapshot()
    if (!showsViews || !snapshot) throw new Refusal('PERMISSION_DENIED', cannotAsk)
    return ofOpened(snapshot, replay, replaces, [lastStepIsTheirs, leftOver(reading)])
  }

  async function readAnswer(call: unknown): Promise<ConfirmationAnswer | undefined> {
    return options.confirm === 'user' ? confirmation.readAnswer(call, asker) : undefined
  }

  const afterOpening = showsViews ? shownToUser : notShownToUser

  return {
    /** Opens a Flow */
    async open(intentId: string, given: Record<string, unknown>): Promise<ToolResult> {
      const flow = registry.getFlow(intentId)!
      const tool = toolName(intentId)
      try {
        const { input: rest, replaces } = takeReplaces(given)
        const { input, reading } = takeReading(rest)
        const call = { tool, given }
        const asked = await readAnswer(call)
        const replay = start(flow, await idOf(flow, asked, { replaces, input, events: [] }))
        replay.checkOpening(input, reading)

        const needsYes =
          options.confirm === 'user' &&
          openingHasConsequences({ registry }, { intentId, isReadOnly })
        if (needsYes && asked?.reply !== 'yes') {
          if (asked) throw notOpened(asked.reply === 'no' ? 'declined' : 'unanswered')
          const { meta, entities: schema } = flow
          const question = describeOpening({ title: meta.title, schema }, parsedInput(flow, input))
          const { instanceId } = replay
          const proposal = { call, instanceId, flow: null, question }
          const result = await confirmation.ask(proposal, asker)
          if (result) return result
          throw notOpened('unavailable')
        }
        return await ofLastStep(replay, replaces, reading, () => replay.open(input, reading))
      } catch (thrown) {
        const error = toError(thrown)
        return results.ofFailure(error, { advice: howToAsk(error, tool) })
      }
    },

    /** Builds a Flow and sends events in it, the last one once the user agreed to it where that is needed */
    async sendEvent(given: Record<string, unknown>): Promise<ToolResult> {
      let replay: Replay | undefined
      try {
        const { input: rest, replaces } = takeReplaces(given)
        const { input: said, reading } = takeReading(rest)
        const tools = registry.toToolDefinitions({ session }).map(({ name }) => name)
        const { data, error: misfit } = eventCallSchema(tools).safeParse(said)
        if (!data) throw doesNotFit('INVALID_PAYLOAD', misfit)
        const { tool, input, events } = data
        const flow = registry.getFlow(registry.resolveToolName(tool)!)!

        const call = { tool: SEND_EVENT_TOOL, given }
        const asked = await readAnswer(call)
        if (asked?.reply === 'no') throw notConfirmed(events.at(-1)!.event)
        if (asked?.reply === 'none') throw new Refusal('PERMISSION_DENIED', unanswered)

        replay = start(flow, await idOf(flow, asked, { replaces, input, events }))
        const { event, needsYes } = await replay.build(input, events, reading)
        if (needsYes && options.confirm === 'user') {
          const before = replay.getSnapshot()!
          const { state, props, context: machineContext } = before
          const standing = { state, props, context: machineContext }
          // A yes counts for what the user read, and a price may have changed since
          if (!asked || !(await confirmation.isStillTrue(asked, standing))) {
            const schema = flow.events[event.type]
            const ownWords = options.describeFlow?.(before)
            const question = describeConfirmation(before, event, schema, ownWords)
            const { instanceId } = replay
            const proposal = { call, instanceId, flow: standing, question }
            const result = await confirmation.ask(proposal, asker)
            return result ?? (await leaveToUser(replay, replaces, reading))
          }
        }
        const last = replay
        return await ofLastStep(last, replaces, reading, () => last.finish(event, reading))
      } catch (thrown) {
        const error = toError(thrown)
        const advice = howToAsk(error, SEND_EVENT_TOOL)
        return results.ofFailure(error, { snapshots: replay?.getSnapshots(), advice })
      }
    },

    /** Runs a hydrator or a handler for a view, and always answers in the same form */
    async run({ viewToken, ...given }: Record<string, unknown>): Promise<CallToolResult> {
      try {
        await assertIsView(viewToken)
        const { data: request, error } = runRequestSchema.safeParse(given)
        if (!request) {
          // A mistake in the application's own page, such as an old one
          const cause = new Error('The view sent a request that cannot be read', { cause: error })
          throw new FlowError('INVALID_MESSAGE', 'This could not be read.', { cause })
        }
        const result = await runForView(request, {
          registry,
          session,
          signal: context.mcpReq.signal,
          handlerTimeoutMs: options.handlerTimeoutMs,
          onError: report,
        })
        return results.ofRun({ result }, request.intentId)
      } catch (thrown) {
        return results.ofRun({ error: toError(thrown).toPayload() })
      }
    },
  }

  /** A host that shows no views has nobody who could hold a token, and may show this tool to its model */
  async function assertIsView(token: unknown): Promise<void> {
    const claims =
      typeof token === 'string' && canShowViews(capabilities)
        ? ((await signer.open('view', token)) as { userId?: string | null } | undefined)
        : undefined
    if (claims && claims.userId === (session.userId ?? null)) return
    throw new FlowError(
      'PERMISSION_DENIED',
      'This can only be done from an open card. If you see one, ask for it again in the chat.',
    )
  }
}

const shownToUser =
  'If your host shows Flows, the user sees this one and acts on it there. You learn of that only from what the screen reports. Otherwise tell the user what it shows and what they can do.'
const notShownToUser = `The user does not see this. Tell them what it shows and what they can do, and send what they choose with \`${SEND_EVENT_TOOL}\`.`

const lastStepIsTheirs =
  'Only the user can do this last step. If your host shows Flows, it is shown to them with everything before it done, and they press the button there. Otherwise tell them to do it in the application itself. Do not send it again.'
const cannotAsk =
  'Only the user can do this, and this host cannot ask them to confirm it. Tell them to do it in the application itself.'
const unanswered =
  'Only the user can do this, and the question to them was closed without an answer, so nothing changed. Tell them that it still needs their yes, and do not send it again unless they ask for it.'

const notSeen = 'It could not be seen whether this went through. Do not send it again.'
const checkFirst = 'Tell the user to check it in the application first.'
const inCard = `If your host shows Flows, the user sees this one, which says so to them. Otherwise: ${checkFirst}`

const notConfirmed = (event: string) =>
  new Refusal(
    'PERMISSION_DENIED',
    `The user did not confirm "${eventLabel(event)}", so nothing changed. Do not send it again unless they ask for it.`,
  )

/** How the model asks the user, once a call was refused because they have to be asked */
function howToAsk({ code }: FlowError, tool: string): string | undefined {
  if (code !== 'NEEDS_CLARIFICATION') return undefined
  return `Ask in your own words and end your turn. When they have answered, call ${tool} again with what they chose.`
}

/** Why a Flow that can act as soon as it opens did not */
function notOpened(reason: 'unavailable' | 'unanswered' | 'declined'): Refusal {
  const messages = {
    unavailable:
      'Only the user can open this, because it can change something as soon as it opens, and this host cannot ask them to confirm it. Tell them to do it in the application itself.',
    unanswered:
      'Only the user can open this, and the question to them was closed without an answer, so nothing was opened. Tell them that it still needs their yes, and do not call it again unless they ask for it.',
    declined:
      'The user did not confirm this, so nothing was opened. Do not call it again unless they ask for it.',
  }
  return new Refusal('PERMISSION_DENIED', messages[reason])
}
