import type { FlowError, FlowErrorPayload, FlowSnapshot, UntypedEvent } from '../../index.ts'
import {
  createFlowClient,
  type AgentToolResult,
  type AgentTurn,
  type ErrorInfo,
  type FlowAgent,
  type FlowClientOptions,
  type FlowRegistration,
  type InvokeOptions,
  type MatchInput,
  type MatchResult,
} from '../../runtime.ts'
import { openAnswer } from './engine.ts'
import { createShopRegistry, customer } from './registry.ts'

export interface ShopClientOptions extends Partial<FlowClientOptions> {
  extraFlows?: FlowRegistration[]
  /** The ids count up from here, so that those of a second client over the same storage are its own */
  firstId?: number
}

/** A message that is answered when a test says so, for what happens while another one waits */
const holdingMessage = 'Hold on'

/** A client over the shop, for a signed-in customer, with ids that count up and a clock that stands still */
export function createShopClient({
  extraFlows = [],
  firstId = 1,
  ...options
}: ShopClientOptions = {}) {
  const { shop, registry } = createShopRegistry(...extraFlows)
  const errors: { error: FlowError; info: ErrorInfo }[] = []
  const clock = { time: Date.parse('2026-01-01T09:00:00Z') }
  let nextId = firstId
  let hold: Promise<unknown> = Promise.resolve()
  const { agent, matcher } = options
  const client = createFlowClient({
    registry,
    session: customer,
    generateId: () => `id_${nextId++}`,
    now: () => clock.time,
    onError: (error, info) => errors.push({ error, info }),
    ...options,
    ...(agent && {
      agent: {
        async run(turn: AgentTurn) {
          if (turn.text !== holdingMessage) return agent.run(turn)
          await hold
          turn.write('Go on.')
          return undefined
        },
      },
    }),
    ...(matcher && {
      matcher: {
        async match(input: MatchInput): Promise<MatchResult> {
          if (input.text !== holdingMessage) return matcher.match(input)
          await hold
          return { type: 'reply', text: 'Go on.' }
        },
      },
    }),
  })

  const find = (intentId: string): FlowSnapshot | undefined =>
    client.getState().flows.findLast((snapshot) => snapshot.intentId === intentId)
  function flow(intentId: string): FlowSnapshot {
    const found = find(intentId)
    if (found) return found
    throw new Error(`${intentId} is not open: ${JSON.stringify(client.getState().errors)}`)
  }

  return {
    client,
    shop,
    registry,
    errors,
    clock,
    find,
    /** The last live Flow of an intent */
    flow,
    open: async (
      intentId: string,
      entities?: object,
      invoking?: InvokeOptions,
    ): Promise<FlowSnapshot> => {
      await client.invoke(intentId, entities, invoking)
      return flow(intentId)
    },
    send: (instanceId: string, event: string | UntypedEvent) => client.send(instanceId, event),
    /** Has the client answer a message only after what `change` did, although the user wrote it before */
    promptBefore: async (change: () => unknown, text = 'hello'): Promise<void> => {
      const { promise, answer } = openAnswer()
      hold = promise
      const answered = [client.prompt(holdingMessage), client.prompt(text)]
      await change()
      answer(undefined)
      await Promise.all(answered)
    },
    /** The feed as text: what the user said after `>`, and the Flows by intentId and state in brackets */
    feed: (): string[] =>
      client.getState().messages.map((message) => {
        if (message.role !== 'flow') {
          return message.role === 'user' ? `> ${message.text}` : message.text
        }
        const shown = client
          .getState()
          .flows.find(({ instanceId }) => instanceId === message.instanceId)
        return `[${shown?.intentId} ${JSON.stringify(shown?.state).replaceAll('"', '')}]`
      }),
    /** What the client said, without the answers of `promptBefore` */
    texts: (): string[] =>
      client
        .getState()
        .messages.flatMap((message) =>
          message.role === 'assistant' && message.text !== 'Go on.' ? [message.text] : [],
        ),
    /** The results of the tool calls, oldest first */
    results: (): AgentToolResult[] =>
      client.getState().toolCalls.map(({ result }) => result as AgentToolResult),
    /** The error that belongs to no live Flow */
    lastError: (): FlowErrorPayload | undefined => client.getState().errors[''],
  }
}

/** Calls a tool of the turn, with a reading that says that the input holds all that the user asked for */
export type Call = (name: string, input?: unknown) => Promise<AgentToolResult>

/** An agent that does what a test says, and what failed in it, which would else be one more agent that failed */
export function scriptedAgent(run: (call: Call, turn: AgentTurn) => unknown) {
  const failedChecks: unknown[] = []
  const agent: FlowAgent = {
    async run(turn) {
      const call: Call = async (name, input = {}) => {
        const tool = turn.tools.find((candidate) => candidate.name === name)
        if (!tool) throw new Error(`There is no tool ${name}`)
        return tool.execute(withFit(name, input))
      }
      try {
        await run(call, turn)
      } catch (thrown) {
        if ((thrown as Error).name === 'AssertionError') failedChecks.push(thrown)
        throw thrown
      }
    },
  }
  return {
    agent,
    /** Throws the first check that failed while the agent was at work */
    verify: (): void => {
      if (failedChecks.length > 0) throw failedChecks[0]
    },
  }
}

/** A matcher that gives these answers in turn, and what it was asked */
export function scriptedMatcher(
  ...answers: (MatchResult | Error | ((input: MatchInput) => unknown))[]
) {
  const inputs: MatchInput[] = []
  return {
    inputs,
    matcher: {
      async match(input: MatchInput): Promise<MatchResult> {
        inputs.push(input)
        const next = answers.shift() ?? new Error('no answer left')
        const answer = typeof next === 'function' ? await next(input) : next
        if (answer instanceof Error) throw answer
        return answer as MatchResult
      },
    },
  }
}

/** The input of a tool with a reading that says it holds all the user asked for, where the tool needs one */
export function withFit(toolName: string, input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input
  const isNeeded =
    toolName === 'dismiss_flow'
      ? Boolean((input as { next_tool?: unknown }).next_tool)
      : toolName !== 'ask_clarification'
  return isNeeded ? { unmatched: [], confidence: 1, ...input } : input
}
