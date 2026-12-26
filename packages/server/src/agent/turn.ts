import { FlowError, type FlowSnapshot } from '@intentflow/core'
import type { Engine } from '../engine.ts'
import type { Emit } from '../output.ts'
import type { PromptInput } from '../prompt.ts'
import type { FlowRegistry } from '../registry.ts'
import { withTimeLimit } from '../time-limit.ts'
import { createTurnOutcome, type TurnOutcome } from './outcome.ts'
import { createToolbox, type Toolbox } from './toolbox.ts'
import type { AgentToolResult, AgentTurn, FlowAgent } from './types.ts'

export interface TurnOptions {
  registry: FlowRegistry
  engine: Engine
  agent: FlowAgent
  timeoutMs: number
  maximumToolCalls: number
  generateId: () => string
}

/**
 * Lets an agent answer one message, and tells the user when it cannot
 *
 * `outcome` also hears of the Flows that the agent changes in another way than through this turn's tools.
 */
export async function runTurn(
  { registry, engine, agent, timeoutMs, maximumToolCalls, generateId }: TurnOptions,
  input: PromptInput,
  emit: Emit,
  outcome: TurnOutcome = createTurnOutcome(),
): Promise<void> {
  const { threadId, session, messages = [], text, signal } = input
  const open = await engine.findOpen(input, emit)

  /** A message that is being written */
  let messageId: string | undefined
  let runningTools = 0
  let callCount = 0
  let isThinking = false
  /** Whether the user has something to go on: words that no tool call follows, a question, or a Flow */
  let hasText = false
  let hasQuestion = false
  /** What an agent still does after its turn has ended reaches nobody */
  let isOver = false
  const show: Emit = (output) => {
    if (!isOver) emit(output)
  }

  /** The user waits for the agent whenever no tool is at work */
  function setThinking(isWanted: boolean): void {
    if (isThinking === isWanted) return
    isThinking = isWanted
    emit({ type: 'step', name: 'think', phase: isWanted ? 'start' : 'end' })
  }
  /** What was written before a call only announced it, whether the call is carried out or not */
  function endMessage(): void {
    messageId = undefined
    hasText = false
  }
  function startTool(): void {
    endMessage()
    setThinking(false)
    runningTools += 1
  }
  function endTool(): void {
    runningTools -= 1
    // After a question the user is the one who thinks
    if (runningTools === 0 && !toolbox.isTurnOver()) setThinking(true)
  }
  function countCall(): void {
    callCount += 1
    if (callCount <= maximumToolCalls) return
    endMessage()
    throw new FlowError('RATE_LIMITED', tooManyCalls)
  }

  /** What the call at work has shown of the Flows */
  let shown: FlowSnapshot[] = []
  const toolbox: Toolbox = await createToolbox({
    registry,
    engine,
    agent,
    input,
    open,
    countCall,
    generateId,
    // What a tool of the server has started is saved, so it is shown to its end
    emit(output) {
      if (output.type === 'toolCall') {
        shown = []
        startTool()
      }
      if (output.type === 'flow') shown.push(output.snapshot)
      hasQuestion ||= output.type === 'clarify'
      emit(output)
      if (output.type !== 'toolResult') return
      if (!isRefusal(output.result as AgentToolResult)) shown.forEach(outcome.note)
      endTool()
    },
  })
  if (signal?.aborted) return

  const turn: Omit<AgentTurn, 'signal'> = {
    text,
    messages,
    session,
    threadId,
    consequentialEvents: toolbox.consequentialEvents,
    includeFlowData: toolbox.includeFlowData,
    tools: toolbox.tools,
    flows: toolbox.flows,

    write(written) {
      if (isOver || toolbox.isTurnOver()) return
      // Models put empty lines before a tool call, which are no message
      const delta = messageId === undefined ? written.trimStart() : written
      if (delta === '') return
      messageId ??= generateId()
      hasText ||= delta.trim() !== ''
      show({ type: 'textDelta', messageId, delta })
    },

    async runTool(toolName, toolInput, work) {
      countCall()
      const toolCallId = generateId()
      const finish = (result: unknown) => {
        if (isOver) return
        emit({ type: 'toolResult', toolCallId, result: toJson(result) })
        endTool()
      }
      if (!isOver) {
        startTool()
        emit({ type: 'toolCall', toolCallId, toolName, input: toJson(toolInput) ?? {} })
      }
      try {
        const result = await work()
        finish(result)
        return result
      } catch (thrown) {
        const error =
          thrown instanceof FlowError
            ? thrown
            : new FlowError('MUTATION_FAILED', `${toolName} did not work.`, { cause: thrown })
        if (error.cause !== undefined && !isOver) {
          engine.report(error, { operation: 'prompt', threadId })
        }
        const { code, message } = error
        finish({ error: { code, message } })
        throw error
      }
    },
  }

  setThinking(true)
  let failure: unknown
  try {
    const limit = { milliseconds: timeoutMs, name: 'The agent', signal }
    await untilAborted(
      signal,
      withTimeLimit(limit, (turnSignal) => agent.run({ ...turn, signal: turnSignal })),
    )
  } catch (thrown) {
    failure = thrown ?? new Error('The agent failed without an error')
  }
  isOver = true
  await toolbox.close()
  setThinking(false)
  if (signal?.aborted) return
  const report = (error: FlowError) => engine.report(error, { operation: 'prompt', threadId })
  if (failure === undefined) {
    const limit =
      callCount > maximumToolCalls
        ? new Error(
            `The agent asked for more than ${maximumToolCalls} tool calls (maximumToolCalls)`,
          )
        : undefined
    if (hasText || hasQuestion || outcome.hasFlow()) {
      if (limit) report(FlowError.from(limit))
      return
    }
    failure = new Error('The agent ended its turn without an answer', { cause: limit })
  }

  report(FlowError.from(failure))
  emit({
    type: 'text',
    text:
      failure instanceof FlowError
        ? failure.message
        : 'Sorry, I could not answer that just now. Please try again.',
  })
}

const tooManyCalls =
  'This was not done, because one message can take only so many steps. The rest needs another message.'

/** Whether a call only brought the Flow as somebody else had changed it */
const isRefusal = ({ error }: AgentToolResult) =>
  error?.code === 'INVALID_TRANSITION' || error?.code === 'STATE_CONFLICT'

/** Stops waiting for work once nobody is interested in it, whether it listens to its signal or not */
async function untilAborted(signal: AbortSignal | undefined, work: Promise<void>): Promise<void> {
  if (!signal) {
    await work
    return
  }
  let stopWaiting!: () => void
  const aborted = new Promise<void>((resolve) => {
    stopWaiting = resolve
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', stopWaiting, { once: true })
  })
  try {
    await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', stopWaiting)
  }
}

/** The value as a client gets it. An application's tool may return what JSON cannot hold */
function toJson(value: unknown): unknown {
  try {
    const json = JSON.stringify(value)
    return json === undefined ? null : JSON.parse(json)
  } catch {
    return String(value)
  }
}
