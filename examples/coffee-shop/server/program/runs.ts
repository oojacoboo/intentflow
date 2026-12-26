import { randomBytes } from 'node:crypto'
import { FlowError, type Session } from '@intentflow/core'

/** Whose message a program is answering, and in which conversation */
export interface ProgramRun {
  session: Session
  /** The thread of the browser tab */
  threadId: string
}

export type ProgramRuns = ReturnType<typeof createProgramRuns>

/** The tokens of the programs that answer right now. Each one opens one conversation, until its run ends */
export function createProgramRuns() {
  const runs = new Map<string, ProgramRun>()
  return {
    start(run: ProgramRun): { token: string; end: () => void } {
      const token = randomBytes(32).toString('base64url')
      runs.set(token, run)
      return { token, end: () => runs.delete(token) }
    },

    /**
     * The run a request belongs to; undefined for a request without a token
     *
     * Throws for any other token. A program whose run is over must not go on as an ordinary caller.
     */
    find(request: Request): ProgramRun | undefined {
      const authorization = request.headers.get('authorization')
      if (authorization === null) return undefined
      const run = runs.get(authorization.replace(/^Bearer /i, ''))
      if (!run) throw new FlowError('AUTH_REQUIRED', 'This token is not valid, or not any more.')
      return run
    },
  }
}
