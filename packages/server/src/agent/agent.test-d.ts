import type { FlowSnapshot, JsonObjectSchema, Session } from '@intentflow/core'
import { tool, type LanguageModel } from 'ai'
import { expectTypeOf } from 'vitest'
import * as z from 'zod'
import { aiSdkAgent } from '../ai-sdk.ts'
import {
  createFlowServer,
  defineEventHandlers,
  hasConsequences,
  type AgentToolResult,
  type FlowAgent,
  type FlowRegistry,
  type WatchedOutput,
} from '../index.ts'
import { trackOrderFlow } from '../testing/fixtures.ts'

declare const model: LanguageModel
declare const registry: FlowRegistry
declare const snapshot: FlowSnapshot

const agent = aiSdkAgent({
  model,
  instructions: 'You work for a coffee shop.',
  tools: {
    search: tool({
      inputSchema: z.object({ query: z.string() }),
      execute: ({ query }) => query.length,
    }),
  },
  maxSteps: 4,
  maxHistory: 10,
  includeFlowData: false,
  consequentialEvents: 'never',
  settings: { maxOutputTokens: 100, maxRetries: 1, timeout: { stepMs: 1000 }, headers: { a: 'b' } },
})
expectTypeOf(agent).toEqualTypeOf<FlowAgent>()

aiSdkAgent({
  model,
  toolNames: ['who_am_i'],
  tools: async ({ session, threadId }) => {
    expectTypeOf(session).toEqualTypeOf<Session>()
    expectTypeOf(threadId).toEqualTypeOf<string>()
    return { who_am_i: tool({ inputSchema: z.object({}), execute: () => session.userId }) }
  },
})

// @ts-expect-error a model is needed
aiSdkAgent({})
// @ts-expect-error not one of the three
aiSdkAgent({ model, consequentialEvents: 'sometimes' })
// @ts-expect-error the agent never forces a tool call
aiSdkAgent({ model, settings: { toolChoice: 'required' } })

const flows = createFlowServer({ registry, agent, agentTimeoutMs: 1000 })
expectTypeOf(
  flows.watch({ threadId: 'one', session: {}, signal: new AbortController().signal }),
).toEqualTypeOf<AsyncIterable<WatchedOutput>>()
// @ts-expect-error who watches is not optional
flows.watch({ threadId: 'one' })

expectTypeOf(
  hasConsequences(flows, { snapshot, event: { type: 'CONFIRM' }, session: {} }),
).toEqualTypeOf<Promise<boolean>>()
// @ts-expect-error who asks is not optional
void hasConsequences(flows, { snapshot })

defineEventHandlers({ flow: trackOrderFlow, readOnly: true, handlers: { REFRESH: () => {} } })

createFlowServer({
  registry,
  agent: {
    async run({ tools, runTool, write }) {
      expectTypeOf(tools[0]!.inputSchema).toEqualTypeOf<JsonObjectSchema>()
      expectTypeOf(await tools[0]!.execute({})).toEqualTypeOf<AgentToolResult>()
      expectTypeOf(await runTool('count', {}, async () => 1)).toEqualTypeOf<number>()
      write('Done')
    },
  },
})
