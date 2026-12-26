import type { Session } from '@intentflow/core'
import type { FlowOutput } from './output.ts'
import type { FlowRegistry } from './registry.ts'

/** Who caused an output, or who wants to know about it */
export interface ThreadUser {
  threadId: string
  session: Session
}

/** Whose request caused an output */
export interface Cause extends ThreadUser {
  /** Whether the user acted themselves, so that it is not the work of an agent */
  byUser?: boolean
}

/** An instance as it is now. The other outputs belong to the request that caused them */
export type WatchedOutput = Extract<FlowOutput, { type: 'flow' }>

export type Watcher = (output: WatchedOutput, cause: Cause) => void

export interface WatchInput extends ThreadUser {
  /** Ends the watch */
  signal?: AbortSignal
}

/** How many changes wait for a reader before the watch gives up on it */
const maximumWaiting = 1000

/** Tells those who watch a thread how the Flows in it change, as far as this process does it */
export function createWatchers(registry: FlowRegistry) {
  const watchersByThread = new Map<string, Set<Watcher>>()

  /** A user hears of what they did themselves, and of what was done without a user */
  function add(user: ThreadUser, watcher: Watcher): () => void {
    const { threadId, session } = user
    const mayHear: Watcher = (output, cause) => {
      const { userId } = cause.session
      if (userId !== undefined && userId !== session.userId) return
      const { intentId } = output.snapshot
      const isHidden =
        registry.hasFlow(intentId) && !registry.checkPermissions(intentId, session).allowed
      if (!isHidden) watcher(output, cause)
    }
    const watchers = watchersByThread.get(threadId) ?? new Set()
    watchersByThread.set(threadId, watchers.add(mayHear))
    return () => {
      watchers.delete(mayHear)
      if (watchers.size === 0) watchersByThread.delete(threadId)
    }
  }

  return {
    add,

    tell(output: FlowOutput, cause: Cause): void {
      if (output.type !== 'flow') return
      for (const watcher of watchersByThread.get(cause.threadId) ?? []) watcher(output, cause)
    },

    /**
     * Starts at once, not at the first read, so nothing in between is missed
     *
     * Rejects once when nobody has read it for so long that too much waits, and is over then.
     */
    watch(input: WatchInput): AsyncIterableIterator<WatchedOutput, void, undefined> {
      const { signal } = input
      const waiting: WatchedOutput[] = []
      const readers: ((result: IteratorResult<WatchedOutput, void>) => void)[] = []
      let isOver = false
      let failure: Error | undefined

      const remove = add(input, (output) => {
        const reader = readers.shift()
        if (reader) {
          reader({ done: false, value: output })
          return
        }
        waiting.push(output)
        if (waiting.length <= maximumWaiting) return
        failure = new Error(
          `A watch ended because ${maximumWaiting} changes waited for its reader. Read it, or abort its signal`,
        )
        waiting.length = 0
        stop()
      })
      const stop = () => {
        isOver = true
        remove()
        signal?.removeEventListener('abort', stop)
        for (const reader of readers.splice(0)) reader({ done: true, value: undefined })
      }
      if (signal?.aborted) stop()
      else signal?.addEventListener('abort', stop, { once: true })

      return {
        [Symbol.asyncIterator]() {
          return this
        },
        next() {
          if (failure) {
            const error = failure
            failure = undefined
            return Promise.reject(error)
          }
          const output = waiting.shift()
          if (output) return Promise.resolve({ done: false, value: output })
          if (isOver) return Promise.resolve({ done: true, value: undefined })
          return new Promise((resolve) => {
            readers.push(resolve)
          })
        },
        return() {
          stop()
          waiting.length = 0
          failure = undefined
          return Promise.resolve({ done: true, value: undefined })
        },
      }
    },
  }
}
