import type { Session } from '@intentflow/core'
import {
  acceptedContent,
  inputRequired,
  inputResponse,
  type InputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server'
import * as z from 'zod'
import { hashOf } from './hash.ts'
import { canAskUser, type HostCapabilities } from './host.ts'
import { RefusalForUser } from './refusal.ts'
import type { Signer } from './signer.ts'

/** What the server signs when it asks, so that the answer can only be for that question. The client can read it */
interface ConfirmationClaims {
  /** Who asked. Null for someone who is not signed in */
  userId: string | null
  /** The one the Flow gets after a yes, so that an answer that arrives twice has one idempotency key */
  instanceId: string
  /** Hash of everything that the call says */
  call: string
  /** Hash of the Flow as the question showed it */
  flow: string
  /** Milliseconds since the epoch */
  expiresAt: number
}

/** What came back with a call that was asked about */
export interface ConfirmationAnswer extends Pick<ConfirmationClaims, 'instanceId' | 'flow'> {
  /** `none` when the question was closed without a yes or a no, by the user or by a program that has nobody to ask */
  reply: 'yes' | 'no' | 'none'
}

export interface Proposal {
  /** The call as it came, with the name of its tool. The yes counts for exactly this */
  call: unknown
  instanceId: string
  /** The Flow as it was built, or nothing when it is only to open. A yes counts for no other */
  flow: unknown
  /** Undefined when it does not fit in one */
  question: string | undefined
}

/** Who made the call that needs a yes, and through which host */
export interface Asker {
  session: Session
  capabilities: HostCapabilities
  context: ServerContext
}

const answerKey = 'confirm'
const answerSchema = z.object({
  // Not required: Claude would otherwise not let the user send the form with the box left empty
  confirm: z.boolean().optional().meta({ title: 'Yes, go ahead' }),
})
const tenMinutes = 10 * 60 * 1000
const notValid =
  'The yes of the user is not valid any more, so nothing was done. Do not send it again unless they ask for it.'

/** Has the user confirm what a model does, through the host. Nothing is stored: the question goes out sealed */
export type Confirmation = ReturnType<typeof createConfirmation>

export function createConfirmation(signer: Signer) {
  return {
    /**
     * The answer that came with a call, or undefined when nobody was asked yet
     *
     * Throws PERMISSION_DENIED for one to another call, of somebody else, or that is too old.
     */
    async readAnswer(
      call: unknown,
      { session, context }: Asker,
    ): Promise<ConfirmationAnswer | undefined> {
      const { inputResponses } = context.mcpReq
      const response = inputResponse(inputResponses, answerKey)
      if (response.kind === 'missing') return undefined

      const sealed = context.mcpReq.requestState<string>()
      const asked =
        typeof sealed === 'string'
          ? ((await signer.open('confirmation', sealed)) as ConfirmationClaims | undefined)
          : undefined
      const isAnswerToThis =
        asked !== undefined &&
        asked.userId === (session.userId ?? null) &&
        asked.call === (await hashOf(call)) &&
        asked.expiresAt >= Date.now()
      if (!isAnswerToThis) {
        throw new RefusalForUser('PERMISSION_DENIED', notValid)
      }
      const { instanceId, flow } = asked
      if (response.kind !== 'elicit' || response.action === 'cancel') {
        return { instanceId, flow, reply: 'none' }
      }
      const content = acceptedContent(inputResponses, answerKey, answerSchema)
      return { instanceId, flow, reply: content?.confirm === true ? 'yes' : 'no' }
    },

    /** Whether a yes was given to the Flow as it is now */
    isStillTrue: async ({ flow }: ConfirmationAnswer, now: unknown): Promise<boolean> =>
      flow === (await hashOf(now)),

    /** The question for the host, or undefined when it cannot ask it: it has no form, or not all of it fits */
    async ask(
      { call, instanceId, flow, question }: Proposal,
      { session, capabilities }: Asker,
    ): Promise<InputRequiredResult | undefined> {
      if (!canAskUser(capabilities) || question === undefined) return undefined
      const claims: ConfirmationClaims = {
        userId: session.userId ?? null,
        instanceId,
        call: await hashOf(call),
        flow: await hashOf(flow),
        expiresAt: Date.now() + tenMinutes,
      }
      return inputRequired({
        inputRequests: {
          [answerKey]: inputRequired.elicit({ message: question, requestedSchema: answerSchema }),
        },
        requestState: await signer.seal('confirmation', claims),
      })
    },
  }
}
