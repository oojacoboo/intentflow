import type { ToolDefinition } from '../registry.ts'
import { matchOpenFlows, otherRequest, settle, type OpenFlowMatch } from './active-flow.ts'
import { readRequest } from './entities.ts'
import type { IntentCandidate, IntentMatcher } from './types.ts'

/** Turns texts into vectors, one for each text and in the same order */
export type Embed = (texts: string[], signal?: AbortSignal) => Promise<number[][]>

export interface EmbeddingMatcherOptions {
  embed: Embed
  /**
   * The cosine similarity that counts as a confidence of 0.5. Defaults to 0.5
   *
   * Models differ in how alike they rate unrelated texts, so tune it on your own examples.
   */
  threshold?: number
}

/** Matches by the similarity of the message to the closest example request of each intent */
export function embeddingMatcher({
  embed,
  threshold = 0.5,
}: EmbeddingMatcherOptions): IntentMatcher {
  if (!(threshold > 0 && threshold < 1)) throw new RangeError('threshold must be between 0 and 1')
  const vectorByExample = new Map<string, number[]>()

  return {
    async match(input) {
      const { text, tools, activeFlow, otherFlows, signal } = input
      // "Yes" and "cancel" resemble no example, and need no model
      const open: OpenFlowMatch | undefined =
        activeFlow && matchOpenFlows(text, activeFlow, otherFlows)
      if (open && (open.matches[0]?.confidence ?? 0) >= 0.95) return settle(open, [], input)
      const request = open ? otherRequest(text, open.flow, open.matches) : text
      // Nothing to compare: the message only mentions what the open Flow can do
      if (open && request === '') return settle(open, [], input)

      const missing = [...new Set(tools.flatMap((tool) => tool.examples))].filter(
        (example) => !vectorByExample.has(example),
      )
      const vectors = await embed([request, ...missing], signal)
      if (vectors.length !== missing.length + 1) {
        throw new Error(`embed returned ${vectors.length} vectors for ${missing.length + 1} texts`)
      }
      const [textVector = [], ...exampleVectors] = vectors
      missing.forEach((example, position) => {
        vectorByExample.set(example, exampleVectors[position] ?? [])
      })

      const confidenceOf = ({ examples }: ToolDefinition): number => {
        const similarity = Math.max(
          0,
          ...examples.map((example) =>
            cosineSimilarity(textVector, vectorByExample.get(example) ?? []),
          ),
        )
        const confidence =
          similarity < threshold
            ? (0.5 * similarity) / threshold
            : 0.5 + (0.5 * (similarity - threshold)) / (1 - threshold)
        return Math.min(1, confidence)
      }
      const candidates: IntentCandidate[] = tools
        .map((tool) => ({
          intentId: tool.intentId,
          confidence: confidenceOf(tool),
          entities: readRequest(text, tool),
        }))
        .toSorted((first, second) => second.confidence - first.confidence)
      return open ? settle(open, candidates, input) : { type: 'candidates', candidates }
    },
  }
}

function cosineSimilarity(first: number[], second: number[]): number {
  if (first.length !== second.length) {
    throw new Error(`embed returned vectors of ${first.length} and ${second.length} dimensions`)
  }
  let product = 0
  let firstSquares = 0
  let secondSquares = 0
  first.forEach((value, dimension) => {
    const other = second[dimension] ?? 0
    product += value * other
    firstSquares += value * value
    secondSquares += other * other
  })
  const lengths = Math.sqrt(firstSquares * secondSquares)
  return lengths === 0 ? 0 : product / lengths
}
