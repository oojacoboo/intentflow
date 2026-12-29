/** The client that an application gives to its page: the feed, prompts, and what outlasts a reload */

export { awaitsParent } from '../awaits-parent.ts'
export { createFlowClient } from '../client.ts'
export type {
  ChatMessage,
  FlowClient,
  FlowClientEvent,
  FlowClientOptions,
  FlowClientState,
  FlowStorage,
  InvokeOptions,
  ToolCall,
} from '../client-types.ts'
