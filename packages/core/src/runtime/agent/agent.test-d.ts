import { expectTypeOf } from 'vitest'
import type { FlowSnapshot, JsonObjectSchema } from '../../index.ts'
import {
  createFlowClient,
  defineEventHandlers,
  hasConsequences,
  openingHasConsequences,
  type AgentToolResult,
  type AgentTurn,
  type ConversationMessage,
  type FlowAgent,
  type FlowClient,
  type FlowDescription,
  type FlowReader,
  type FlowRegistry,
} from '../../runtime.ts'
import { trackOrderFlow } from '../testing/registry.ts'

declare const registry: FlowRegistry
declare const reader: FlowReader
declare const snapshot: FlowSnapshot

expectTypeOf(
  createFlowClient({
    registry,
    agentTimeoutMs: 1000,
    agent: {
      async run({ text, messages, flows, tools, runTool, write, signal }) {
        expectTypeOf(text).toEqualTypeOf<string>()
        expectTypeOf(messages).toEqualTypeOf<ConversationMessage[]>()
        expectTypeOf(flows).toEqualTypeOf<readonly FlowDescription[]>()
        expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
        expectTypeOf(tools[0]!.inputSchema).toEqualTypeOf<JsonObjectSchema>()
        expectTypeOf(await tools[0]!.execute({})).toEqualTypeOf<AgentToolResult>()
        expectTypeOf(await runTool('count', {}, async () => 1)).toEqualTypeOf<number>()
        expectTypeOf(await runTool('count', {}, () => 1)).toEqualTypeOf<number>()
        write('Done')
      },
    },
  }),
).toEqualTypeOf<FlowClient>()
expectTypeOf<FlowClient['clear']>().toEqualTypeOf<() => Promise<void>>()

const elsewhere: FlowAgent = { run: async () => ({ isAnsweredElsewhere: true }) }
createFlowClient({
  registry,
  agent: elsewhere,
  consequentialEvents: 'never',
  includeFlowData: false,
})
// @ts-expect-error not one of the three
createFlowClient({ registry, agent: elsewhere, consequentialEvents: 'sometimes' })
// @ts-expect-error the client has the settings of an agent, not the agent
export const withSettings: FlowAgent = { run: async () => {}, consequentialEvents: 'never' }
// @ts-expect-error there is no thread, and nobody else than the user of the client
export const threadOf = ({ threadId }: AgentTurn) => threadId
expectTypeOf<AgentTurn['conversation']>().toEqualTypeOf<number>()

expectTypeOf(
  hasConsequences(reader, { snapshot, event: { type: 'CONFIRM' } }),
).toEqualTypeOf<boolean>()
expectTypeOf(openingHasConsequences).returns.toEqualTypeOf<boolean>()

defineEventHandlers({ flow: trackOrderFlow, readOnly: true, handlers: { REFRESH: () => {} } })
