import type { IntentMatcher } from './types.ts'

export interface HybridMatcherOptions {
  /** Asked first; usually `keywordMatcher()` or `embeddingMatcher(...)` */
  fast: IntentMatcher
  /** Asked when the fast one is not sure; usually a model */
  slow: IntentMatcher
  /** The confidence from which the fast answer stands. Defaults to 0.9 */
  accept?: number
  /** The confidence from which the slow matcher only chooses among the fast one's candidates. Defaults to 0.7 */
  verify?: number
}

const maximumVerified = 3

/** Spares the slow matcher the messages that the fast one is sure about */
export function hybridMatcher({
  fast,
  slow,
  accept = 0.9,
  verify = 0.7,
}: HybridMatcherOptions): IntentMatcher {
  if (verify > accept) throw new RangeError('verify must not be greater than accept')

  return {
    async match(input) {
      const answer = await fast.match(input)
      if (answer.type === 'event' || answer.type === 'dismiss') {
        return (answer.confidence ?? 1) >= accept ? answer : slow.match(input)
      }
      // It found nothing, or has to ask the user, which the slow one may not have to
      if (answer.type !== 'candidates') return slow.match(input)

      const [best, second] = answer.candidates
      if (!best || best.confidence < verify) return slow.match(input)
      const isClear = !second || best.confidence - second.confidence > 0.1
      if (best.confidence >= accept && isClear) return answer

      const likely = new Set(
        answer.candidates.slice(0, maximumVerified).map((candidate) => candidate.intentId),
      )
      return slow.match({
        ...input,
        tools: input.tools.filter((tool) => likely.has(tool.intentId)),
      })
    },
  }
}
