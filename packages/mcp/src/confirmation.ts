import {
  FlowError,
  type FlowDefinition,
  type FlowSnapshot,
  type UntypedEvent,
} from '@intentflow/core'
import {
  acceptedContent,
  inputRequired,
  inputResponse,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server'
import * as z from 'zod'
import { describeConfirmation, describeOpening } from './describe.ts'
import { canAskUser, type HostCapabilities } from './host.ts'
import type { Signer } from './signer.ts'
import type { Caller, Threads } from './threads.ts'

/** Something a model wants to do, as the user is asked to confirm it */
interface Proposal {
  /** The answer counts for exactly this */
  subject:
    | { instanceId: string; event: UntypedEvent }
    | { intentId: string; entities: Record<string, unknown> }
  /** Where it would happen */
  threadId: string
  /** What the instance shows, at which the user confirms it */
  revision?: number
  /** Undefined when it does not fit in one */
  question: string | undefined
}

/** What the server signs when it asks, so that the answer can only be for that question. The client can read it */
interface ConfirmationClaims extends Pick<Proposal, 'subject' | 'revision'> {
  thread: string
  eventId: string
  /** Milliseconds since the epoch */
  expiresAt: number
}

export type ConfirmationOutcome =
  /**
   * `eventId` is the one of the question, so an answer that arrives twice is applied once. The user
   * agreed to it at `revision`; the Flow server has to refuse it at any other. `threadId` is where the
   * question said it would happen
   */
  | { type: 'confirmed'; eventId: string; threadId: string; revision?: number }
  | { type: 'declined' }
  /** Closed without a yes or a no, by the user or by a program that has nobody to ask */
  | { type: 'unanswered' }
  /** The host cannot ask its user */
  | { type: 'unavailable' }
  | { type: 'question'; result: InputRequiredResult }

const answerKey = 'confirm'
const answerSchema = z.object({
  // Not required: Claude would otherwise not let the user send the form with the box left empty
  confirm: z.boolean().optional().meta({ title: 'Yes, go ahead' }),
})
const tenMinutes = 10 * 60 * 1000

/** Who made the call that needs a confirmation, and through which host */
interface Asker extends Caller {
  capabilities: HostCapabilities
  context: ServerContext
}

/** Has the user confirm what a model does, through the host: asks, or reads the answer to an earlier question */
export type Confirmation = ReturnType<typeof createConfirmation>

export function createConfirmation(signer: Signer, threads: Threads) {
  return {
    ofEvent: (
      {
        flow,
        snapshot,
        event,
        threadId,
      }: { flow: FlowDefinition; snapshot: FlowSnapshot; event: UntypedEvent; threadId: string },
      asker: Asker,
    ) => {
      const { instanceId, revision } = snapshot
      const question = describeConfirmation(snapshot, event, flow.events[event.type])
      return confirm({ subject: { instanceId, event }, threadId, revision, question }, asker)
    },

    ofOpening: (
      {
        flow: { intentId, meta, entities: schema },
        entities,
        threadId,
      }: { flow: FlowDefinition; entities: Record<string, unknown>; threadId: string },
      asker: Asker,
    ) => {
      const question = describeOpening({ title: meta.title, schema }, entities)
      return confirm({ subject: { intentId, entities }, threadId, question }, asker)
    },
  }

  async function confirm(
    { subject, threadId, revision, question }: Proposal,
    { context, capabilities, ...caller }: Asker,
  ): Promise<ConfirmationOutcome> {
    const instanceId = 'instanceId' in subject ? subject.instanceId : undefined
    const { inputResponses } = context.mcpReq
    const response = inputResponse(inputResponses, answerKey)

    if (response.kind === 'missing') {
      if (!canAskUser(capabilities)) return { type: 'unavailable' }
      if (question === undefined) {
        throw new FlowError(
          instanceId === undefined ? 'INVALID_ENTITIES' : 'INVALID_PAYLOAD',
          'This has more details than the user can be shown to confirm. Send fewer.',
          { instanceId },
        )
      }
      const claims: ConfirmationClaims = {
        subject,
        thread: await threads.coverNameOf(threadId),
        revision,
        eventId: crypto.randomUUID(),
        expiresAt: Date.now() + tenMinutes,
      }
      const result = inputRequired({
        inputRequests: {
          [answerKey]: inputRequired.elicit({ message: question, requestedSchema: answerSchema }),
        },
        requestState: await signer.seal('confirmation', claims),
      })
      return { type: 'question', result }
    }

    const sealed = context.mcpReq.requestState<string>()
    const asked =
      typeof sealed === 'string'
        ? ((await signer.open('confirmation', sealed)) as ConfirmationClaims | undefined)
        : undefined
    const askedThread = asked && (await threads.uncover(caller, asked.thread))
    const isAnswerToThis =
      askedThread !== undefined &&
      // An anonymous caller gets a new thread for each opening, so there the one of the question counts
      (instanceId === undefined || askedThread === threadId) &&
      JSON.stringify(asked?.subject) === JSON.stringify(subject)
    if (!asked || !isAnswerToThis || asked.expiresAt < Date.now()) {
      throw new FlowError('PERMISSION_DENIED', 'The confirmation is not valid any more.', {
        instanceId,
      })
    }
    if (response.kind !== 'elicit' || response.action === 'cancel') return { type: 'unanswered' }
    if (acceptedContent(inputResponses, answerKey, answerSchema)?.confirm !== true) {
      return { type: 'declined' }
    }
    const { eventId, revision: askedRevision } = asked
    return { type: 'confirmed', eventId, threadId: askedThread, revision: askedRevision }
  }
}
