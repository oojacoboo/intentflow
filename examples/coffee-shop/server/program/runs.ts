import { randomBytes } from 'node:crypto'
import { FlowError } from '@intentflow/core'
import type { ModelStep } from '@intentflow/server'
import type { UsualOrder } from '../usual-order.ts'

/** What a program that is answering one request may use */
export interface ProgramRun {
  /** Those of the page, which carries them out itself */
  tools: ModelStep['tools']
  /** For the customer who wrote */
  findUsualOrder: () => Promise<UsualOrder>
}

export interface OpenProgramRun extends ProgramRun {
  /** Aborted when the run is over */
  over: AbortSignal
}

export type ProgramRuns = ReturnType<typeof createProgramRuns>

/** The tokens of the programs that answer right now. Each one opens the tools of one request, until its run ends */
export function createProgramRuns() {
  const runs = new Map<string, OpenProgramRun>()
  return {
    start(run: ProgramRun): { token: string; end: () => void } {
      const token = randomBytes(32).toString('base64url')
      const controller = new AbortController()
      runs.set(token, { ...run, over: controller.signal })
      return {
        token,
        end() {
          runs.delete(token)
          controller.abort()
        },
      }
    },

    /** The run that a request belongs to. Throws without the token of one, or once it is over */
    find(request: Request): OpenProgramRun {
      const token = request.headers.get('authorization')?.replace(/^Bearer /i, '')
      const run = token === undefined ? undefined : runs.get(token)
      if (!run) throw new FlowError('AUTH_REQUIRED', 'This token is not valid, or not any more.')
      return run
    },
  }
}
