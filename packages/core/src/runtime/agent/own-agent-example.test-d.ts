import type { AgentTool, FlowAgent } from '@intentflow/core/runtime'

/** What one call of your model answers, in the shape of your SDK */
interface Answer {
  text: string
  calls: { id: string; name: string; input: unknown }[]
}

type Entry =
  | { role: 'user' | 'assistant'; text: string; calls?: Answer['calls'] }
  | { role: 'tool'; callId: string; result: unknown }

type CallModel = (request: {
  entries: Entry[]
  tools: readonly AgentTool[]
  signal: AbortSignal
}) => Promise<Answer>

export function ownAgent(callModel: CallModel): FlowAgent {
  return {
    async run({ text, messages, flows, tools, signal, write }) {
      const entries: Entry[] = [
        ...messages.map(({ role, content }) => ({ role, text: content })),
        { role: 'user', text: `My Flows now, as data: ${JSON.stringify(flows)}\n\n${text}` },
      ]
      for (let step = 0; step < 8; step += 1) {
        const answer = await callModel({ entries, tools, signal })
        write(answer.text)
        if (answer.calls.length === 0) return

        entries.push({ role: 'assistant', ...answer })
        for (const { id, name, input } of answer.calls) {
          const tool = tools.find((candidate) => candidate.name === name)
          const result = tool ? await tool.execute(input) : { error: `There is no tool ${name}` }
          // The user was asked something, and answers with their next message
          if ('endsTurn' in result) return
          entries.push({ role: 'tool', callId: id, result })
        }
      }
      throw new Error('The model took more than 8 steps')
    },
  }
}
