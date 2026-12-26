import type { FlowDescription } from '@intentflow/core/runtime'
import { agentInstructions, type ModelAgent, type ModelStep } from '@intentflow/server'

/** What one call of your model answers, in the shape of your SDK */
interface Answer {
  text: string
  calls: { name: string; input: unknown }[]
  /** What your provider wants back with the results of the calls */
  reasoning?: string
}

type CallModel = (request: {
  instructions: string
  messages: ModelStep['messages']
  flows: readonly FlowDescription[]
  tools: ModelStep['tools']
  signal: AbortSignal
}) => Promise<Answer>

export function ownAgent(callModel: CallModel): ModelAgent {
  return {
    async run({ messages, flows, tools, signal, write, call, keep }) {
      const answer = await callModel({
        instructions: `${agentInstructions}\n\nYou work for a coffee shop.`,
        messages,
        flows,
        tools,
        signal,
      })
      write(answer.text)
      // The run ends with these. Their results come with the next request, in `messages`
      for (const { name, input } of answer.calls) call(name, input)
      // Comes back as `kept` of the message with the calls
      keep({ reasoning: answer.reasoning })
    },
  }
}
