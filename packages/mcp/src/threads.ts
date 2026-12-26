import { FlowError, type Session } from '@intentflow/core'
import type { Signer } from './signer.ts'

const anonymousPrefix = 'mcp_anonymous_'

/** What a view token stands for: which instance the view shows, and in which thread it lives */
export interface ViewClaims {
  instanceId: string
  threadId: string
}

interface SealedView {
  instanceId: string
  thread: string
}

/** Who calls, as the application's `resolveSession` and `resolveThread` named them */
export interface Caller {
  session: Session
  /** The only thread this caller can act in, where the application gave it one */
  resolvedThread?: string
}

/**
 * Gives every caller its thread, because MCP itself has no sessions
 *
 * A signed-in user has one thread, derived from the userId with the server's secret, so that nobody
 * else can name it. Someone without a userId gets a new thread for each Flow they open, and has to
 * hand its name back: knowing it is all that proves the Flow is theirs. A caller that the application
 * placed in a thread has that one and no other, whatever name or view token it sends.
 */
export type Threads = ReturnType<typeof createThreads>

export function createThreads(signer: Signer) {
  const threadOfUser = async (userId: string) => `mcp_${await signer.digest('thread', userId)}`

  /** The thread a call may act in. An anonymous caller can only name an anonymous thread */
  async function find({ session: { userId }, resolvedThread }: Caller, handle: string | undefined) {
    if (resolvedThread !== undefined) return resolvedThread
    if (userId) return threadOfUser(userId)
    return handle?.startsWith(anonymousPrefix) ? handle : undefined
  }

  /**
   * A thread as the client may read it in something sealed
   *
   * The name of an anonymous thread is known to its caller, and is all that leads back to it. Any other is
   * the application's own business: whoever knows it can use what an anonymous user has there.
   */
  const coverNameOf = async (threadId: string) =>
    threadId.startsWith(anonymousPrefix) ? threadId : signer.digest('thread-name', threadId)

  /** The thread behind such a name; undefined for one that this caller has no access to */
  async function uncover(caller: Caller, coverName: string): Promise<string | undefined> {
    const threadId = await find(caller, coverName)
    if (threadId === undefined) return undefined
    return (await coverNameOf(threadId)) === coverName ? threadId : undefined
  }

  return {
    find,
    coverNameOf,
    uncover,

    /**
     * What the application's `resolveThread` returned, checked for JavaScript too
     *
     * An empty name would put everybody in one thread, and an anonymous one is open to whoever names it.
     */
    assertResolved(threadId: unknown): string | undefined {
      if (threadId === undefined) return undefined
      const isName = typeof threadId === 'string' && threadId !== ''
      if (isName && !threadId.startsWith(anonymousPrefix)) return threadId
      throw new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
        cause: new TypeError(
          `resolveThread must return undefined, or a text that is not empty and does not start with "${anonymousPrefix}"`,
        ),
      })
    },

    /** The thread a new Flow starts in */
    async start({ session: { userId }, resolvedThread }: Caller): Promise<string> {
      if (resolvedThread !== undefined) return resolvedThread
      return userId ? threadOfUser(userId) : `${anonymousPrefix}${crypto.randomUUID()}`
    },

    /** What the caller has to be told to come back to a thread; nothing unless it is anonymous */
    handleOf: (threadId: string) => (threadId.startsWith(anonymousPrefix) ? threadId : undefined),

    issueViewToken: async ({ instanceId, threadId }: ViewClaims) =>
      signer.seal('view', { instanceId, thread: await coverNameOf(threadId) }),

    /** Undefined for a forged token, and for one of a thread that this caller has no access to */
    async readViewToken(token: string, caller: Caller): Promise<ViewClaims | undefined> {
      const claims = (await signer.open('view', token)) as SealedView | undefined
      const threadId = claims && (await uncover(caller, claims.thread))
      return threadId === undefined ? undefined : { instanceId: claims!.instanceId, threadId }
    },
  }
}
