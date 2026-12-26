import type { ToolDefinition } from '../registry.ts'
import {
  isQuestion,
  isRefusal,
  matchOpenFlows,
  otherRequest,
  requestAfterDismissal,
  settle,
} from './active-flow.ts'
import { readRequest, requestPattern } from './entities.ts'
import { askToOpen, replacing } from './questions.ts'
import { identifierWords, indexOfPhrase, isAmountWord, isFiller, words } from './text.ts'
import type { IntentCandidate, IntentMatcher, MatchInput, MatchResult } from './types.ts'

const maximumCandidates = 5
/** Below this a candidate is noise */
const minimumScore = 0.2
/** How much an example counts when the message has other values in it, next to 1 for the example itself */
const samePatternScore = 0.85

/** From this confidence on, the matcher takes an intent to be meant */
const meantFrom = 0.5

/** Matches by keywords and example requests, with no model. The same text always gets the same answer */
export function keywordMatcher(): IntentMatcher {
  return { match: async (input) => matchByKeywords(input) }
}

function matchByKeywords(input: MatchInput): MatchResult {
  const { text, tools, activeFlow, otherFlows } = input
  if (activeFlow?.dismissable) {
    const request = requestAfterDismissal(text, activeFlow)
    if (request !== undefined) {
      const found = answerQuestion(request, rankCandidates(request, tools), tools)
      // The Flow that is given up closes with the answer, not before it
      if (found.type === 'clarify') {
        return { type: 'clarify', clarify: replacing(found.clarify, activeFlow.instanceId) }
      }
      const [next] = found.candidates
      if (next && next.confidence >= meantFrom) {
        const { confidence, ...then } = next
        // Not a promise: `then` holds data here
        // oxlint-disable-next-line unicorn/no-thenable
        return { type: 'dismiss', then, confidence }
      }
    }
  }
  if (!activeFlow) return answerQuestion(text, rankCandidates(text, tools), tools)
  const open = matchOpenFlows(text, activeFlow, otherFlows)
  if (open.matches.length === 0 && isRefusal(text)) {
    return { type: 'reply', text: `Nothing was changed in ${activeFlow.title}.` }
  }
  const request = otherRequest(text, open.flow, open.matches)
  const result = settle(open, rankCandidates(request, tools, text), input)
  return result.type === 'candidates' ? answerQuestion(text, result.candidates, tools) : result
}

/**
 * Keeps a question from opening a Flow that only takes orders: "What is in a chai?" is no order for one
 *
 * An intent answers questions when there is one among its examples. Any other becomes a question back.
 */
function answerQuestion(
  text: string,
  candidates: IntentCandidate[],
  tools: ToolDefinition[],
): Extract<MatchResult, { type: 'candidates' | 'clarify' }> {
  const [best] = candidates
  if (!best || !isQuestion(text)) return { type: 'candidates', candidates }
  const toolOf = ({ intentId }: IntentCandidate) =>
    tools.find((tool) => tool.intentId === intentId)!
  const answering = candidates.filter((candidate) => {
    const tool = toolOf(candidate)
    return tool.examples.some(isQuestion) || isLikeExample(text, tool)
  })
  if (answering.includes(best) || best.confidence < meantFrom) {
    return { type: 'candidates', candidates: answering }
  }
  const found = [...new Set([...answering, ...candidates])]
    .filter(({ confidence }) => confidence >= meantFrom)
    .map((candidate) => {
      const { intentId, title, inputSchema } = toolOf(candidate)
      const { entities, unmatched } = candidate
      return { intentId, title, inputSchema, entities, unmatched }
    })
  return { type: 'clarify', clarify: askToOpen(found) }
}

/** Whether a message is an example of the intent, or one with other values in it */
function isLikeExample(text: string, { examples, inputSchema }: ToolDefinition): boolean {
  const pattern = requestPattern(text, inputSchema)
  return examples.some((example) => requestPattern(example, inputSchema) === pattern)
}

interface Vocabulary {
  tool: ToolDefinition
  keywords: string[][]
  /** Each example in full */
  examples: string[]
  /** Each example with placeholders for its values */
  patterns: string[]
  /** Meaningful words of each example, and of the title */
  requests: string[][]
  all: Set<string>
}

/** Ranks the intents for a request, with entities from the whole message it is part of */
function rankCandidates(
  request: string,
  tools: ToolDefinition[],
  text = request,
): IntentCandidate[] {
  const said = words(request)
  const telling = [...new Set(said.filter((word) => !isFiller(word)))]
  // "Two of them" asks for nothing by itself, although an intent may have "Two lattes" as an example
  const isOnlyAmount =
    telling.some(isAmountWord) && telling.every((word) => isAmountWord(word) || word === 'add')
  const meaningful = isOnlyAmount ? [] : telling
  const vocabularies = tools.map(vocabularyOf)

  /** 1 for a word only one intent uses, less for one that many share; low for a word none knows */
  const weigh = (word: string): number => {
    const users = vocabularies.filter(({ all }) => all.has(word)).length
    return users === 0 ? 0.3 : 1 / users
  }

  return vocabularies
    .map(({ tool, keywords, examples, patterns, requests }) => {
      const byKeyword = keywords
        .filter((keyword) => indexOfPhrase(said, keyword) >= 0)
        // A phrase is as telling as its rarest word
        .map((keyword) => 0.3 + 0.45 * Math.max(...keyword.map(weigh)))
      // "What do you have?" holds no meaningful word, and is an example all the same
      const byExample = examples.includes(said.join(' '))
        ? 1
        : Math.max(
            patterns.includes(requestPattern(request, tool.inputSchema)) ? samePatternScore : 0,
            ...requests.map((other) => overlap(meaningful, other, weigh)),
          )
      const doubt = byKeyword.reduce((rest, evidence) => rest * (1 - evidence), 1)
      const confidence = 1 - doubt * (1 - 0.95 * byExample)
      // A Flow that is offered only here is more likely meant here
      const boost = tool.contextRequires && confidence >= minimumScore ? 0.15 : 0
      return { tool, confidence: Math.min(1, confidence + boost) }
    })
    .filter(({ confidence }) => confidence >= minimumScore)
    .sort((first, second) => second.confidence - first.confidence)
    .slice(0, maximumCandidates)
    .map(({ tool, confidence }) => ({
      intentId: tool.intentId,
      confidence: Math.round(confidence * 1000) / 1000,
      ...readRequest(text, tool),
    }))
}

function vocabularyOf(tool: ToolDefinition): Vocabulary {
  const keywords = tool.keywords.map(words).filter((keyword) => keyword.length > 0)
  const examples = tool.examples.map(words)
  const requests = [...examples, words(tool.title), identifierWords(tool.intentId)]
    .map((request) => [...new Set(request.filter((word) => !isFiller(word)))])
    .filter((request) => request.length > 0)
  return {
    tool,
    keywords,
    examples: examples.map((example) => example.join(' ')),
    patterns: tool.examples.map((example) => requestPattern(example, tool.inputSchema)),
    requests,
    all: new Set([...keywords.flat(), ...requests.flat()]),
  }
}

/** Cosine similarity of two sets of weighted words */
function overlap(first: string[], second: string[], weigh: (word: string) => number): number {
  const total = (list: string[]) => list.reduce((sum, word) => sum + weigh(word), 0)
  const shared = total(first.filter((word) => second.includes(word)))
  return shared === 0 ? 0 : shared / Math.sqrt(total(first) * total(second))
}
