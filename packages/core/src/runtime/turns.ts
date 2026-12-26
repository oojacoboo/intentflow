import type { ClarifyPayload } from '../index.ts'
import { isSameJson } from '../json.ts'

/** Why a request led to a question, and what had no place in it */
export interface Refusal {
  reason: 'unmatched' | 'confidence'
  unmatched: readonly string[]
}

/** One message of the user while it is being answered */
export interface Turn {
  readonly text: string
  /** Whether the user was asked something, after which nothing more is done for this message */
  readonly hasAsked: boolean
  /** Shows the user a question */
  ask: (clarify: ClarifyPayload) => void
  /** Calls back once the user was asked */
  whenAsked: (listener: () => void) => void
  /** Remembers a request that was refused, by what it would have done */
  refuse: (request: unknown, refusal: Refusal) => void
  /** Why the same request was refused before */
  findRefusal: (request: unknown) => Refusal | undefined
  end: () => void
}

/** Keeps the messages of one user that are being answered now */
export function createTurns() {
  let turns: readonly Turn[] = []

  return {
    /** `show` puts a question before the user */
    begin(text: string, show: (clarify: ClarifyPayload) => void): Turn {
      const refused: { request: unknown; refusal: Refusal }[] = []
      const listeners: (() => void)[] = []
      let hasAsked = false
      const find = (request: unknown) => {
        const wanted = asJson(request)
        return refused.find((other) => isSameJson(other.request, wanted))
      }
      const turn: Turn = {
        text,
        get hasAsked() {
          return hasAsked
        },
        ask(clarify) {
          hasAsked = true
          show(clarify)
          for (const listener of listeners) listener()
        },
        whenAsked(listener) {
          listeners.push(listener)
        },
        refuse(request, refusal) {
          const known = find(request)
          if (known) known.refusal = refusal
          else refused.push({ request: asJson(request), refusal })
        },
        findRefusal: (request) => find(request)?.refusal,
        end() {
          turns = turns.filter((other) => other !== turn)
        },
      }
      turns = [...turns, turn]
      return turn
    },

    /** The message that is being answered; the latest, if there are several */
    find: (): Turn | undefined => turns.at(-1),
  }
}

export type Turns = ReturnType<typeof createTurns>

/** Without the fields that are undefined, which say the same as those that are missing */
const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value))
