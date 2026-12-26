import { FlowError } from '@intentflow/core'
import { createAgentHandler } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { tool, type LanguageModel } from 'ai'
import * as z from 'zod'

/** Stands in for your own sign-in and help pages */
export interface Shop {
  findUser: (cookie: string | null) => Promise<{ id: string } | undefined>
  searchHelpPages: (query: string) => Promise<{ title: string; text: string }[]>
}

/** `(request: Request) => Promise<Response>`, for any runtime or framework with fetch-style handlers */
export function createEndpoint(model: LanguageModel, shop: Shop) {
  return createAgentHandler(
    aiSdkAgent({
      model,
      instructions: 'You work for a coffee shop that is open from 7 to 18.',
      tools: {
        search_help: tool({
          description: 'Search the help pages about opening hours, allergens and refunds',
          inputSchema: z.object({ query: z.string() }),
          execute: async ({ query }) => shop.searchHelpPages(query),
        }),
      },
    }),
    {
      // Each request costs you money, so find out who asks
      resolveSession: async (request) => {
        const user = await shop.findUser(request.headers.get('cookie'))
        if (!user) throw new FlowError('AUTH_REQUIRED', 'Please sign in.')
        return { userId: user.id }
      },
    },
  )
}
