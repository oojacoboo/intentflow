import type { RecordReference } from '../index.ts'
import { untilAborted } from './time-limit.ts'

/** One request for a record, until every Flow about it has the answer */
interface Reading {
  /** Ends the request that is under way: something may have changed the record since, so its answer does not count */
  request: AbortController
  isAnswered: boolean
  ended: Promise<void>
}

/** What was read, for one Flow */
export interface GivenRecord {
  about: RecordReference
  value: unknown
  /** What the Flow held when the record was asked for. Something else came later, from the Flow's own handler */
  held: unknown
  /** False once the record has been asked for anew, because that answer is the one to wait for */
  isLatest: () => boolean
}

export interface RefresherOptions {
  /** What each live Flow about a record holds of it now, by instanceId */
  holdings: (about: RecordReference) => ReadonlyMap<string, unknown>
  /** Asks the application's API. Undefined when that has no such record, or no Flow is about it any more */
  read: (about: RecordReference, signal: AbortSignal) => Promise<unknown>
  /** Hears why a record could not be read */
  fail: (about: RecordReference, thrown: unknown) => void
  /** Gives a Flow the record in its turn. False when the Flow keeps a later answer of its own, which is another */
  give: (instanceId: string, given: GivenRecord) => Promise<boolean>
}

export const recordKey = ({ record, id }: RecordReference): string => JSON.stringify([record, id])

export const isSameRecord = (
  first: RecordReference | undefined,
  second: RecordReference | undefined,
): boolean => first !== undefined && second !== undefined && recordKey(first) === recordKey(second)

/** Asks for each record once at a time, however many Flows are about it, and gives them all the answer */
export function createRefresher({ holdings, read, fail, give }: RefresherOptions) {
  /** By the key of the record, the last one of each */
  const readings = new Map<string, Reading>()

  /** Resolves when the Flows about the record have it, or it could not be read */
  function ask(about: RecordReference): Promise<void> {
    const key = recordKey(about)
    const running = readings.get(key)
    if (running && !running.isAnswered) {
      running.request.abort()
      return running.ended
    }
    const reading: Reading = {
      request: new AbortController(),
      isAnswered: false,
      ended: Promise.resolve(),
    }
    readings.set(key, reading)
    reading.ended = run(about, reading)
    return reading.ended
  }

  async function run(about: RecordReference, reading: Reading): Promise<void> {
    const key = recordKey(about)
    const isLatest = () => readings.get(key) === reading
    let held: ReadonlyMap<string, unknown>
    let value: unknown
    let failure: { thrown: unknown } | undefined
    let signal: AbortSignal
    do {
      reading.request = new AbortController()
      signal = reading.request.signal
      value = undefined
      failure = undefined
      held = holdings(about)
      try {
        // oxlint-disable-next-line no-await-in-loop -- once more, for what has changed in the meantime
        value = await untilAborted(signal, read(about, signal))
      } catch (thrown) {
        failure = { thrown }
      }
    } while (signal.aborted)

    // From here on a new reason starts a new reading, because a payment can keep a Flow busy for long
    reading.isAnswered = true
    if (failure) fail(about, failure.thrown)
    const given =
      value === undefined
        ? []
        : await Promise.all(
            [...holdings(about).keys()].map((instanceId) =>
              give(instanceId, {
                about,
                value,
                held: held.has(instanceId) ? held.get(instanceId) : notThere,
                isLatest,
              }),
            ),
          )
    if (!isLatest()) {
      await readings.get(key)?.ended
      return
    }
    readings.delete(key)
    if (given.includes(false)) await ask(about)
  }

  return {
    ask,

    /** Ends the requests that are under way. Called when no Flow is left */
    end(): void {
      for (const { request } of readings.values()) request.abort()
    },
  }
}

/** What a Flow that opened later held: nothing that is the same as anything */
const notThere = Symbol('not there')
