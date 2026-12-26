import { FlowError } from '@intentflow/core'
import {
  isStepCount,
  jsonSchema,
  streamText,
  tool,
  type LanguageModel,
  type LanguageModelCallOptions,
  type ModelMessage,
  type RequestOptions,
  type Tool,
  type ToolExecutionOptions,
  type ToolSet,
  type UserModelMessage,
} from 'ai'
import type { AgentTurn, ConsequentialEvents, FlowAgent, FlowDescription } from '../agent/types.ts'
import { ownInstructions } from './agent-instructions.ts'
import { assertMaxHistory, recentTurns } from './history.ts'

/** What goes to the AI SDK as it is */
export type AiSdkAgentSettings = LanguageModelCallOptions &
  Pick<RequestOptions, 'maxRetries' | 'headers' | 'timeout'> &
  Pick<UserModelMessage, 'providerOptions'>

/** Whom a message comes from, as the server knows it */
export type ToolAsker = Pick<AgentTurn, 'session' | 'threadId'>

export interface AiSdkAgentOptions {
  /** Any AI SDK model that can call tools */
  model: LanguageModel
  /** Added to the agent's own instructions, such as what the application is and how it talks */
  instructions?: string
  /**
   * The application's own tools, such as a search in its help pages
   *
   * What they return goes to the user's browser as well as to the model. A tool that changes something
   * runs without asking the user; make that a Flow instead.
   *
   * A function makes them anew for each message, so that a tool knows who is asking and answers for that
   * user only. Never take that from the input of a tool, which the model writes.
   */
  tools?: ToolSet | ((asker: ToolAsker) => ToolSet | Promise<ToolSet>)
  /** Every name that `tools` can return, when it is a function: one that is used twice is found at the start */
  toolNames?: readonly string[]
  /** How often the model may be called for one message. Defaults to 8 */
  maxSteps?: number
  /**
   * How many of the earlier messages the model gets. Defaults to 20
   *
   * It reads up to 4000 characters of each and 40,000 of all of them, the latest first.
   */
  maxHistory?: number
  /**
   * Sends the props, context and output of the user's Flows to the model
   *
   * Without them it knows which Flows are open, their state and their events, but it cannot turn
   * "the second one" into an id. Defaults to true.
   */
  includeFlowData?: boolean
  /** When the agent may send an event that has consequences, such as one that places an order. Defaults to `shown` */
  consequentialEvents?: ConsequentialEvents
  /** Passed to the AI SDK as it is. Nothing is set by default, since some models refuse sampling settings */
  settings?: AiSdkAgentSettings
}

/**
 * An agent on a language model of the AI SDK, for the `agent` option of `createFlowServer`
 *
 * The server reads `includeFlowData` and `consequentialEvents` from the agent it was given. One that wraps
 * this agent has to have the same, or every message fails.
 */
export function aiSdkAgent(options: AiSdkAgentOptions): FlowAgent {
  const { model, instructions, tools = {}, maxSteps = 8, maxHistory = 20, settings } = options
  const { includeFlowData, consequentialEvents } = options
  assertMaxHistory(maxHistory)
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new RangeError('maxSteps must be a whole number from 1')
  }
  const toolNames =
    options.toolNames ?? (typeof tools === 'function' ? undefined : Object.keys(tools))
  if (!toolNames) throw new Error('aiSdkAgent needs toolNames when tools is a function')
  if (typeof tools !== 'function') assertTools(tools, toolNames)

  return {
    toolNames,
    includeFlowData: includeFlowData ?? true,
    consequentialEvents: consequentialEvents ?? 'shown',

    async run(turn) {
      const { signal, session, threadId } = turn
      assertApplied({ includeFlowData, consequentialEvents }, turn)
      const ownTools = typeof tools === 'function' ? await tools({ session, threadId }) : tools
      assertTools(ownTools, toolNames, turn)
      let hasAsked = false

      const flowTools = turn.tools.map(({ name, description, inputSchema, execute }) => {
        const flowTool = tool({
          description,
          inputSchema: jsonSchema(inputSchema),
          async execute(input: unknown) {
            const result = await execute(input)
            hasAsked ||= result.endsTurn === true
            return result
          },
        })
        return [name, flowTool] as const
      })

      const answer = streamText({
        ...settings,
        model,
        tools: { ...bindOwnTools(ownTools, turn), ...Object.fromEntries(flowTools) },
        // Several current models refuse a forced tool call
        toolChoice: 'auto',
        toolCallConcurrency: 1,
        instructions: [ownInstructions, instructions].filter(Boolean).join('\n\n'),
        messages: [
          ...recentTurns(turn.messages, maxHistory),
          { role: 'user', content: contentOf(turn) },
        ] satisfies ModelMessage[],
        stopWhen: [isStepCount(maxSteps), () => hasAsked],
        abortSignal: signal,
        // The failure arrives in the stream too, where it ends the turn
        onError: () => {},
      })

      const providerCalls = createProviderCalls(turn)
      let hasCalled = false
      let hasSpoken = false
      for await (const part of answer.stream) {
        // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other parts tell nothing the user needs
        switch (part.type) {
          case 'text-delta':
            hasSpoken ||= part.text.trim() !== ''
            turn.write(part.text)
            break
          case 'tool-call':
            hasCalled = true
            if (part.providerExecuted) providerCalls.start(part)
            else if (part.dynamic && part.invalid) showInvalidCall(turn, part)
            break
          case 'tool-result':
            if (part.providerExecuted && !part.preliminary) {
              providerCalls.finish(part.toolCallId, part.output)
            }
            break
          case 'tool-error':
            if (part.providerExecuted) providerCalls.fail(part.toolCallId, part.error)
            break
          case 'abort':
            if (signal.aborted) return
            throw new FlowError('TIMEOUT', 'This took too long. Please try again.', {
              cause: new Error('The model did not answer within the timeout in the settings'),
            })
          case 'error':
            throw part.error
          case 'finish':
            assertAnswered(part, { hasAsked, hasOutput: hasCalled || hasSpoken, maxSteps })
        }
      }
    },
  }
}

/** Throws when a wrapped agent has a setting that the server did not read from its wrapper */
function assertApplied(
  own: Pick<FlowAgent, 'includeFlowData' | 'consequentialEvents'>,
  turn: AgentTurn,
): void {
  for (const name of ['includeFlowData', 'consequentialEvents'] as const) {
    if (own[name] === undefined || own[name] === turn[name]) continue
    throw new Error(
      `aiSdkAgent has ${name}: ${JSON.stringify(own[name])}, but the server applies ${JSON.stringify(turn[name])}. Set it on the agent that createFlowServer gets too`,
    )
  }
}

function assertTools(tools: ToolSet, toolNames: readonly string[], turn?: AgentTurn): void {
  for (const [name, ownTool] of Object.entries(tools)) {
    assertUsable(name, ownTool)
    if (!toolNames.includes(name)) throw new Error(`The tool "${name}" is missing in toolNames`)
    // The server finds this at the start, unless a wrapper leaves out the toolNames
    if (turn?.tools.some((flowTool) => flowTool.name === name)) {
      throw new Error(`The tool "${name}" has the name of a tool that acts on the Flows`)
    }
  }
}

/** Finds a tool that could never answer, before a user does */
function assertUsable(name: string, { execute, type, needsApproval }: Tool): void {
  if (execute === undefined && type !== 'provider') {
    throw new Error(`The tool "${name}" needs an execute function`)
  }
  if (needsApproval !== undefined && needsApproval !== false) {
    throw new Error(
      `The tool "${name}" needs an approval, for which there is no screen. Make it a Flow, which the user confirms`,
    )
  }
}

interface Deferred<Value> {
  promise: Promise<Value>
  resolve: (value: Value) => void
  reject: (error: unknown) => void
}

function createDeferred<Value>(): Deferred<Value> {
  let resolve!: Deferred<Value>['resolve']
  let reject!: Deferred<Value>['reject']
  const promise = new Promise<Value>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

function bindOwnTools(ownTools: ToolSet, turn: AgentTurn): ToolSet {
  return Object.fromEntries(
    Object.entries(ownTools).map(([name, ownTool]) => {
      const { execute } = ownTool as Tool<unknown, unknown>
      if (!execute) return [name, ownTool]
      const bound = {
        ...ownTool,
        async execute(input: unknown, options: ToolExecutionOptions<never>) {
          return turn.runTool(name, input, async () => lastOf(await execute(input, options)))
        },
      }
      return [name, bound as Tool]
    }),
  )
}

/** A tool may yield values while it works, of which the last one is its result */
async function lastOf(output: unknown): Promise<unknown> {
  if (typeof output !== 'object' || output === null || !(Symbol.asyncIterator in output)) {
    return output
  }
  let last: unknown
  for await (const value of output as AsyncIterable<unknown>) last = value
  return last
}

/** Shows the client the tools that the provider runs itself, such as a web search */
function createProviderCalls(turn: AgentTurn) {
  const running = new Map<string, Deferred<unknown>>()
  return {
    start({
      toolCallId,
      toolName,
      input,
    }: {
      toolCallId: string
      toolName: string
      input: unknown
    }) {
      const result = createDeferred<unknown>()
      // Nothing waits for it when the turn has no call left
      result.promise.catch(() => {})
      running.set(toolCallId, result)
      turn.runTool(toolName, input, () => result.promise).catch(() => {})
    },
    finish: (toolCallId: string, output: unknown) => running.get(toolCallId)?.resolve(output),
    fail: (toolCallId: string, error: unknown) => running.get(toolCallId)?.reject(error),
  }
}

/** The AI SDK tells the model what was wrong with the call, and the model can try again */
function showInvalidCall(
  turn: AgentTurn,
  { toolName, input }: { toolName: string; input: unknown },
): void {
  turn
    .runTool(toolName, input, () => {
      throw new FlowError('INVALID_PAYLOAD', 'The input does not fit the tool.')
    })
    .catch(() => {})
}

/** Throws when the user is left without an answer, or with half of one */
function assertAnswered(
  { finishReason, stoppedBy }: { finishReason: string; stoppedBy?: string },
  { hasAsked, hasOutput, maxSteps }: { hasAsked: boolean; hasOutput: boolean; maxSteps: number },
): void {
  if (finishReason === 'content-filter') {
    throw new FlowError('SERVICE_UNAVAILABLE', 'Sorry, I cannot help with that.', {
      cause: new Error('The model declined to answer, or a filter of its provider stopped it'),
    })
  }
  if (finishReason === 'length') {
    throw new FlowError('SERVICE_UNAVAILABLE', 'My answer became too long, so it stops here.', {
      cause: new Error('The model reached its limit of output tokens'),
    })
  }
  if (hasAsked) return
  if (stoppedBy === 'stop-condition') {
    throw new FlowError(
      'SERVICE_UNAVAILABLE',
      'This takes more steps than I can do at once. Tell me to go on, or ask for less.',
      { cause: new Error(`The model did not finish within ${maxSteps} steps (maxSteps)`) },
    )
  }
  if (finishReason === 'error' || !hasOutput) {
    throw new Error(`The model gave no answer (finish reason "${finishReason}")`)
  }
}

/** The user's words, after the state of their Flows */
function contentOf({ text, flows }: AgentTurn): UserModelMessage['content'] {
  if (flows.length === 0) return text
  return [
    { type: 'text', text: describeFlows(flows) },
    { type: 'text', text },
  ]
}

/** Text from other people is in there, so nothing in it may look like the end of the block */
function describeFlows(flows: readonly FlowDescription[]): string {
  return `<flows>\n${JSON.stringify(flows).replaceAll('<', String.raw`\u003c`)}\n</flows>`
}
