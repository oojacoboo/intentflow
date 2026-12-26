import type { IntentMatcher, MatchInput, MatchResult } from '@intentflow/core/runtime'
import { llmMatcher } from '@intentflow/server/ai-sdk'
import type { LanguageModel } from 'ai'

/** On your server, behind your own sign-in */
export function createMatchRoute(model: LanguageModel) {
  const matcher = llmMatcher({ model, instructions: 'You work for a coffee shop.' })
  return async (request: Request): Promise<Response> => {
    const input = (await request.json()) as MatchInput
    return Response.json(await matcher.match({ ...input, signal: request.signal }))
  }
}

/** In the page, for the `matcher` option of `createFlowClient` */
export const remoteMatcher: IntentMatcher = {
  async match({ signal, ...input }) {
    const response = await fetch('/api/match', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    })
    if (!response.ok) throw new Error(`The matcher answered with ${response.status}`)
    return (await response.json()) as MatchResult
  },
}
