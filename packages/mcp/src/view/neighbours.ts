import type { RecordReference } from '@intentflow/core'
import * as z from 'zod'
import { readStored, store } from './browser-storage.ts'

const maximumStored = 50

const recordSchema = z.object({ record: z.string(), id: z.string() })

const neighbourSchema = z.object({
  instanceId: z.string(),
  intentId: z.string(),
  instanceKey: z.string().optional(),
  /** By the clock of the MCP server. That of the user's device is never compared with it */
  openedAt: z.string(),
  /** The Flow that this one takes the place of */
  replaces: z.string().optional(),
  /** The record of the application's API that it shows, once it has one */
  about: recordSchema.optional(),
})
/** A Flow without a parent in one of the views of a conversation, as they tell each other of it */
export type Neighbour = z.infer<typeof neighbourSchema>

const newsSchema = z.union([
  z.object({ opened: neighbourSchema }),
  z.object({ closed: z.string() }),
  /** A handler that may have changed this record has ended */
  z.object({ changed: recordSchema }),
])
export type News = z.infer<typeof newsSchema>

export type Neighbours = ReturnType<typeof joinNeighbours>

/**
 * Shares what is open with the other views of the conversation, as far as the host lets them hear each other
 *
 * The list in `localStorage` is for a view that is drawn later, and a `BroadcastChannel` for those that are
 * there. Each of them may be missing. `onNews` hears what another view tells.
 */
export function joinNeighbours(name: string, onNews: (news: News) => void) {
  const key = `intentflow.neighbours:${name}`
  /** What this view added or heard of, by instanceId, for a host without storage */
  const heard = new Map<string, Neighbour>()
  const channel = openChannel(key, (news) => {
    if ('opened' in news) heard.set(news.opened.instanceId, news.opened)
    else if ('closed' in news) heard.delete(news.closed)
    onNews(news)
  })

  const readList = () => readStored(key, z.array(neighbourSchema)) ?? []

  function tell(news: News): void {
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a channel has one origin
      channel?.postMessage(news)
    } catch {
      // The view is on its way out
    }
  }

  return {
    /** Every Flow it knows of, oldest first */
    list(): Neighbour[] {
      const all = new Map(readList().map((neighbour) => [neighbour.instanceId, neighbour]))
      for (const [instanceId, neighbour] of heard) all.set(instanceId, neighbour)
      return [...all.values()].toSorted(byAge)
    },

    open(neighbour: Neighbour): void {
      heard.set(neighbour.instanceId, neighbour)
      const others = readList().filter(({ instanceId }) => instanceId !== neighbour.instanceId)
      store(key, [...others, neighbour].toSorted(byAge).slice(-maximumStored))
      tell({ opened: neighbour })
    },

    close(instanceId: string): void {
      heard.delete(instanceId)
      store(
        key,
        readList().filter((other) => other.instanceId !== instanceId),
      )
      tell({ closed: instanceId })
    },

    /** Not in the list: a view that is drawn later asks for its records anyway */
    change: (about: RecordReference) => tell({ changed: about }),

    leave: () => channel?.close(),
  }
}

/** Whether another Flow has the place of this one: it names it, or it is newer and shows the same thing */
export function isReplaced(own: Neighbour, all: readonly Neighbour[]): boolean {
  return all.some(
    (other) =>
      other.replaces === own.instanceId ||
      (own.instanceKey !== undefined &&
        other.instanceKey === own.instanceKey &&
        other.intentId === own.intentId &&
        byAge(own, other) < 0),
  )
}

/** Oldest first. Equal times are ordered by instanceId, so that all views agree */
function byAge(first: Neighbour, second: Neighbour): number {
  const difference = Date.parse(first.openedAt) - Date.parse(second.openedAt)
  if (difference !== 0) return difference
  if (first.instanceId === second.instanceId) return 0
  return first.instanceId < second.instanceId ? -1 : 1
}

/** Undefined where the sandbox of the host has none */
function openChannel(name: string, receive: (news: News) => void): BroadcastChannel | undefined {
  try {
    const channel = new BroadcastChannel(name)
    channel.addEventListener('message', ({ data }) => {
      const { data: news } = newsSchema.safeParse(data)
      if (news) receive(news)
    })
    return channel
  } catch {
    return undefined
  }
}
