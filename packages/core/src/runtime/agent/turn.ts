import { FlowError, type FlowDefinition } from '../../index.ts'
import type { Answer } from '../feed.ts'
import { waitsForUser } from '../gate.ts'
import type { ConversationMessage } from '../matching/types.ts'
import type { FlowRegistry } from '../registry.ts'
import type { SeenRevisions } from '../seen.ts'
import { untilAborted, withTimeLimit } from '../time-limit.ts'
import type { Turn } from '../turns.ts'
import { createTurnOutcome } from './outcome.ts'
import { createEmptyToolbox, createToolbox, type AgentSetting } from './toolbox.ts'
import type { AgentTurn, FlowAgent } from './types.ts'

export interface TurnOptions extends Omit<AgentSetting, 'registry'> {
  agent: FlowAgent
  /** The number that the agent gets */
  conversation: number
  /** Without one the agent gets no tools, because the intents describe them */
  registry?: FlowRegistry
  getFlow: (intentId: string) => FlowDefinition | undefined
  agentTimeoutMs: number
  maximumToolCalls: number
}

/** A message to answer */
export interface PromptInput {
  text: string
  /** What was said before it, oldest first */
  messages: ConversationMessage[]
  /** The Flows as they were when the user wrote */
  seen: SeenRevisions
  /** Aborted when the user stops the answer */
  signal: AbortSignal
  answer: Answer
}

/** Lets an agent answer one message, and tells the user when it cannot */
export async function runTurn(
  options: TurnOptions,
  { text, messages, seen, signal, answer }: PromptInput,
  message: Turn,
): Promise<void> {
  const { agent, conversation, registry, engine, agentTimeoutMs, maximumToolCalls, generateId } =
    options

  const outcome = createTurnOutcome()
  /** A message that is being written */
  let messageId: string | undefined
  let runningTools = 0
  let callCount = 0
  /** Whether the user has words to go on that no tool call follows */
  let hasText = false
  /** What an agent still does after its turn has ended reaches nobody */
  let isOver = false

  /** What was written before a call only announced it, whether the call is carried out or not */
  function endMessage(): void {
    messageId = undefined
    hasText = false
  }
  function startTool(): void {
    endMessage()
    runningTools += 1
  }
  function endTool(): void {
    runningTools -= 1
    if (message.hasAsked) endAfterQuestion()
  }
  /** The agent is stopped, but what a tool is still doing is waited for */
  const asked = new AbortController()
  function endAfterQuestion(): void {
    if (runningTools === 0) asked.abort()
  }
  message.whenAsked(endAfterQuestion)
  function countCall(): void {
    callCount += 1
    if (callCount <= maximumToolCalls) return
    endMessage()
    throw new FlowError('RATE_LIMITED', tooManyCalls)
  }

  const toolbox = registry
    ? createToolbox({
        ...options,
        registry,
        turn: message,
        answer,
        seen,
        signal,
        countCall,
        onStart: startTool,
        onEnd(done) {
          done?.changes.forEach(outcome.note)
          endTool()
        },
      })
    : createEmptyToolbox(options)

  const turn: Omit<AgentTurn, 'signal'> = {
    text,
    messages,
    conversation,
    tools: toolbox.tools,
    flows: toolbox.flows,

    write(written) {
      if (isOver || message.hasAsked) return
      // Models put empty lines before a tool call, which are no message
      const delta = messageId === undefined ? written.trimStart() : written
      if (delta === '') return
      messageId ??= generateId()
      hasText ||= delta.trim() !== ''
      answer.write(messageId, delta)
    },

    async runTool(name, input, work) {
      if (message.hasAsked) throw waitsForUser()
      countCall()
      const id = generateId()
      const finish = (result: unknown) => {
        if (isOver) return
        answer.endCall(id, toJson(result))
        endTool()
      }
      if (!isOver) {
        startTool()
        answer.startCall({ id, name, input: toJson(input) ?? {} })
      }
      try {
        const result = await work()
        finish(result)
        return result
      } catch (thrown) {
        const error =
          thrown instanceof FlowError
            ? thrown
            : new FlowError('MUTATION_FAILED', `${name} did not work.`, { cause: thrown })
        if (!isOver) engine.report(error, { operation: 'prompt' })
        finish({ error: { code: error.code, message: error.message } })
        throw error
      }
    },
  }

  let failure: unknown
  let isAnsweredElsewhere = false
  try {
    const over = AbortSignal.any([signal, asked.signal])
    const limit = { milliseconds: agentTimeoutMs, name: 'The agent', signal: over }
    const ended = await untilAborted(
      over,
      withTimeLimit(limit, (turnSignal) => agent.run({ ...turn, signal: turnSignal })),
    )
    isAnsweredElsewhere = ended?.isAnsweredElsewhere === true
  } catch (thrown) {
    failure = thrown ?? new Error('The agent failed without an error')
  }
  isOver = true
  await toolbox.close()
  if (signal.aborted) return
  const report = (error: FlowError) => engine.report(error, { operation: 'prompt' })
  if (failure === undefined) {
    const limit =
      callCount > maximumToolCalls
        ? new Error(
            `The agent asked for more than ${maximumToolCalls} tool calls (maximumToolCalls)`,
          )
        : undefined
    if (hasText || message.hasAsked || outcome.hasFlow() || isAnsweredElsewhere) {
      if (limit) report(FlowError.from(limit))
      return
    }
    failure = new Error('The agent ended its turn without an answer', { cause: limit })
  }

  report(FlowError.from(failure))
  if (message.hasAsked) return
  // What a FlowError says can need more than words, such as a sign-in
  if (failure instanceof FlowError) answer.fail(failure)
  else answer.say('Sorry, I could not answer that just now. Please try again.')
}

const tooManyCalls =
  'This was not done, because one message can take only so many steps. The rest needs another message.'

/** The value as the client keeps it. An application's tool may return what JSON cannot hold */
function toJson(value: unknown): unknown {
  try {
    const json = JSON.stringify(value)
    return json === undefined ? null : JSON.parse(json)
  } catch {
    return String(value)
  }
}
