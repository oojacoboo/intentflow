import { FlowError } from '@intentflow/core'
import type { FlowDescription } from '@intentflow/core/runtime'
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
import { agentInstructions } from '../agent-instructions.ts'
import type { ModelAgent, ModelStep, StepMessage } from '../model-agent.ts'
import { assertMaxHistory, recentTurns, toModelMessages, type KeptRun } from './history.ts'

/** What goes to the AI SDK as it is */
export type AiSdkAgentSettings = LanguageModelCallOptions &
  Pick<RequestOptions, 'maxRetries' | 'headers' | 'timeout'> &
  Pick<UserModelMessage, 'providerOptions'>

/** Whom a message comes from, as `resolveSession` told */
export type ToolAsker = Pick<ModelStep, 'session'>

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
   * A function makes them anew for each request, so that a tool knows who is asking and answers for that
   * user only. Never take that from the input of a tool, which the model writes.
   */
  tools?: ToolSet | ((asker: ToolAsker) => ToolSet | Promise<ToolSet>)
  /** Every name that `tools` can return, when it is a function: one that is used twice is found at the start */
  toolNames?: readonly string[]
  /**
   * How often the model may be called within one request, where it uses the application's own tools. Defaults to 8
   *
   * How many requests one message may take is up to the client.
   */
  maxSteps?: number
  /**
   * How many of the earlier messages the model gets. Defaults to 20
   *
   * It reads up to 4000 characters of each and 40,000 of all of them, the latest first.
   */
  maxHistory?: number
  /** Passed to the AI SDK as it is. Nothing is set by default, since some models refuse sampling settings */
  settings?: AiSdkAgentSettings
}

/** Answers with a language model of the AI SDK, for `createAgentHandler` */
export function aiSdkAgent(options: AiSdkAgentOptions): ModelAgent {
  const { model, instructions, tools = {}, maxSteps = 8, maxHistory = 20, settings } = options
  assertMaxHistory(maxHistory)
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new RangeError('maxSteps must be a whole number from 1')
  }
  const toolNames =
    options.toolNames ?? (typeof tools === 'function' ? undefined : Object.keys(tools))
  if (!toolNames) throw new Error('aiSdkAgent needs toolNames when tools is a function')
  if (typeof tools !== 'function') assertTools(tools, toolNames)

  return {
    async run(step) {
      const { signal, session } = step
      assertNoneOfClient(toolNames, step)
      const ownTools = typeof tools === 'function' ? await tools({ session }) : tools
      assertTools(ownTools, toolNames)

      /** The AI SDK's ids of all calls, in the order in which the client is shown them */
      const calls: string[] = []
      const showCall: ShowCall = (toolCallId, toolName, input, work) => {
        calls.push(toolCallId)
        return step.runTool(toolName, input, work)
      }
      const openCalls: { toolCallId: string; toolName: string; input: unknown }[] = []

      const answer = streamText({
        ...settings,
        model,
        tools: { ...bindOwnTools(ownTools, showCall), ...clientToolsOf(step) },
        // Several current models refuse a forced tool call
        toolChoice: 'auto',
        toolCallConcurrency: 1,
        instructions: [agentInstructions, instructions].filter(Boolean).join('\n\n'),
        messages: messagesOf(step, maxHistory),
        stopWhen: isStepCount(maxSteps),
        abortSignal: signal,
        // The failure arrives in the stream too, where it ends the answer
        onError: () => {},
      })

      const providerCalls = createProviderCalls(showCall)
      let hasCalled = false
      let hasSpoken = false
      for await (const part of answer.stream) {
        // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other parts tell nothing the user needs
        switch (part.type) {
          case 'text-delta':
            hasSpoken ||= part.text.trim() !== ''
            step.write(part.text)
            break
          case 'tool-call':
            hasCalled = true
            if (part.providerExecuted) providerCalls.start(part)
            else if (part.dynamic && part.invalid) showInvalidCall(showCall, part)
            else if (!Object.hasOwn(ownTools, part.toolName)) openCalls.push(part)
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
            assertAnswered(part, {
              hasOpenCalls: openCalls.length > 0,
              hasOutput: hasCalled || hasSpoken,
              maxSteps,
            })
        }
      }

      if (openCalls.length === 0) return
      for (const { toolCallId, toolName, input } of openCalls) {
        calls.push(toolCallId)
        step.call(toolName, input)
      }
      step.keep({ messages: await answer.responseMessages, calls } satisfies KeptRun)
    },
  }
}

/** Without `execute`, so the AI SDK leaves their calls open and ends its loop */
function clientToolsOf({ tools }: ModelStep): ToolSet {
  return Object.fromEntries(
    tools.map(({ name, description, inputSchema }) => [
      name,
      tool({
        description,
        inputSchema: jsonSchema(inputSchema as Parameters<typeof jsonSchema>[0]),
      }),
    ]),
  )
}

/** What was said before, the user's latest words with their Flows, and what was done for them so far */
function messagesOf({ messages, flows }: ModelStep, maxHistory: number): ModelMessage[] {
  const latest = messages.findLastIndex(({ role }) => role === 'user')
  const { content: text } = messages[latest] as Extract<StepMessage, { role: 'user' }>
  const earlier = messages.slice(0, latest).filter((message) => message.role !== 'tool')
  return [
    ...recentTurns(earlier, maxHistory),
    { role: 'user', content: contentOf(text, flows) },
    ...toModelMessages(messages.slice(latest + 1)),
  ]
}

/** Shows the client a call that is answered here, and its result */
type ShowCall = (
  toolCallId: string,
  toolName: string,
  input: unknown,
  work: () => unknown,
) => Promise<unknown>

function assertNoneOfClient(toolNames: readonly string[], { tools }: ModelStep): void {
  const name = toolNames.find((own) => tools.some((clientTool) => clientTool.name === own))
  if (name !== undefined) throw new Error(`The tool "${name}" has the name of a tool of the client`)
}

function assertTools(tools: ToolSet, toolNames: readonly string[]): void {
  for (const [name, ownTool] of Object.entries(tools)) {
    assertUsable(name, ownTool)
    if (!toolNames.includes(name)) throw new Error(`The tool "${name}" is missing in toolNames`)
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

function bindOwnTools(ownTools: ToolSet, showCall: ShowCall): ToolSet {
  return Object.fromEntries(
    Object.entries(ownTools).map(([name, ownTool]) => {
      const { execute } = ownTool as Tool<unknown, unknown>
      if (!execute) return [name, ownTool]
      const bound = {
        ...ownTool,
        async execute(input: unknown, options: ToolExecutionOptions<never>) {
          return showCall(options.toolCallId, name, input, async () =>
            lastOf(await execute(input, options)),
          )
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
function createProviderCalls(showCall: ShowCall) {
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
      // Nothing waits for it when the answer has ended
      result.promise.catch(() => {})
      running.set(toolCallId, result)
      showCall(toolCallId, toolName, input, () => result.promise).catch(() => {})
    },
    finish: (toolCallId: string, output: unknown) => running.get(toolCallId)?.resolve(output),
    fail: (toolCallId: string, error: unknown) => running.get(toolCallId)?.reject(error),
  }
}

/** The AI SDK tells the model what was wrong with the call, and the model can try again */
function showInvalidCall(
  showCall: ShowCall,
  { toolCallId, toolName, input }: { toolCallId: string; toolName: string; input: unknown },
): void {
  showCall(toolCallId, toolName, input, () => {
    throw new FlowError('INVALID_PAYLOAD', 'The input does not fit the tool.')
  }).catch(() => {})
}

/** Throws when the user is left without an answer, or with half of one */
function assertAnswered(
  { finishReason, stoppedBy }: { finishReason: string; stoppedBy?: string },
  {
    hasOpenCalls,
    hasOutput,
    maxSteps,
  }: { hasOpenCalls: boolean; hasOutput: boolean; maxSteps: number },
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
  if (hasOpenCalls) return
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
function contentOf(text: string, flows: readonly FlowDescription[]): UserModelMessage['content'] {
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
