import type { FlowError, FlowSnapshot, Session } from '@intentflow/core'
import { createTurnOutcome } from './agent/outcome.ts'
import type { FlowAgent } from './agent/types.ts'
import {
  createEngine,
  type DismissInput,
  type ErrorInfo,
  type InvokeInput,
  type SendInput,
  type SyncInput,
} from './engine.ts'
import { keywordMatcher } from './matching/keyword.ts'
import type { IntentMatcher } from './matching/types.ts'
import { streamOutputs, type Emit, type FlowOutput } from './output.ts'
import { createPrompt, type PromptInput } from './prompt.ts'
import { CLARIFY_TOOL, DISMISS_TOOL, SEND_EVENT_TOOL, type FlowRegistry } from './registry.ts'
import { createMemoryStore, type InstanceStore } from './store.ts'
import { assertDelay } from './time-limit.ts'
import { createWatchers, type Cause, type WatchedOutput, type WatchInput } from './watchers.ts'

export interface FlowServerOptions {
  registry: FlowRegistry
  /** Defaults to `createMemoryStore()` */
  store?: InstanceStore
  /** Finds the intent a message asks for. Defaults to `keywordMatcher()`; not together with an `agent` */
  matcher?: IntentMatcher
  /** Answers messages in place of a matcher: it can talk, and take several steps for one message */
  agent?: FlowAgent
  /** How long the agent may take for one message. Defaults to 5 minutes; `Infinity` sets no limit */
  agentTimeoutMs?: number
  /** How many tools the agent may call for one message, its own included. Defaults to 50; `Infinity` sets no limit */
  maximumToolCalls?: number
  /** How long an instance lives after its last change. Defaults to 30 minutes */
  instanceTtlMs?: number
  /**
   * How long a handler or hydrator may take before it fails with TIMEOUT. Defaults to 60 seconds
   *
   * Nothing else can change an instance while its handler runs. `Infinity` sets no limit.
   */
  handlerTimeoutMs?: number
  /** Characters in a prompt; a longer one is refused. Defaults to 4000; `Infinity` sets no limit */
  maximumPromptLength?: number
  /** The confidence a match needs, from 0 to 1. Defaults to 0.5 */
  minimumConfidence?: number
  /** Matches this close to the best one lead to a question; from 0 to 1. Defaults to 0.1 */
  ambiguityMargin?: number
  /** Sends error details and causes to the client. Never in production */
  debug?: boolean
  /** Receives faults of the application, not refusals. Defaults to `console.error` */
  onError?: (error: FlowError, info: ErrorInfo) => void
  generateId?: () => string
  /** Milliseconds since the epoch */
  now?: () => number
}

export interface GetInput {
  instanceId: string
  session: Session
  /** Without one, whoever knows the instanceId of an anonymous session's instance can read it */
  threadId?: string
}

/**
 * Runs the Flows of a registry for clients that are not trusted
 *
 * Every method but `get` starts when its first output is read, reports a failure as an `error`
 * output, and finishes and saves what it started even when the reader stops.
 */
export interface FlowServer {
  readonly registry: FlowRegistry
  /** Starts a Flow */
  invoke(input: InvokeInput): AsyncIterable<FlowOutput>
  /** Sends a client's event to an instance */
  send(input: SendInput): AsyncIterable<FlowOutput>
  /** Closes an instance and the child Flows it started */
  dismiss(input: DismissInput): AsyncIterable<FlowOutput>
  /**
   * Returns every live instance of a thread that the session may see, oldest first
   *
   * One whose handler is at work comes again when that has finished, as far as this process runs it.
   * With `instanceIds`, only those come, with the child Flows below them.
   */
  sync(input: SyncInput): AsyncIterable<FlowOutput>
  /** Answers what a user wrote */
  prompt(input: PromptInput): AsyncIterable<FlowOutput>
  /** Throws a FlowError when the session may not read the instance */
  get(input: GetInput): Promise<FlowSnapshot>
  /**
   * Returns every change of a Flow in a thread from now on, whoever caused it, as far as this process makes it
   *
   * It lets one request show what another one did. Unlike the others it starts when it is called, and it
   * ends with its signal or when the reader stops: read it, or abort it. What another user did, and a
   * Flow that this session may not use, are left out.
   */
  watch(input: WatchInput): AsyncIterable<WatchedOutput>
}

const oneMinute = 60 * 1000
const thirtyMinutes = 30 * oneMinute

export function createFlowServer(options: FlowServerOptions): FlowServer {
  const { registry, matcher = keywordMatcher(), agent, now = Date.now } = options
  const generateId = options.generateId ?? (() => crypto.randomUUID())
  const debug = options.debug ?? false
  const { handlerTimeoutMs = oneMinute, agentTimeoutMs = 5 * oneMinute } = options
  const { maximumToolCalls = 50, maximumPromptLength = 4000 } = options
  const { instanceTtlMs = thirtyMinutes } = options
  const { minimumConfidence = 0.5, ambiguityMargin = 0.1 } = options
  assertDelay('handlerTimeoutMs', handlerTimeoutMs)
  assertDelay('agentTimeoutMs', agentTimeoutMs)
  assertLifetime('instanceTtlMs', instanceTtlMs)
  assertCount('maximumToolCalls', maximumToolCalls)
  assertCount('maximumPromptLength', maximumPromptLength)
  assertFraction('minimumConfidence', minimumConfidence)
  assertFraction('ambiguityMargin', ambiguityMargin)
  if (agent) {
    if (options.matcher) throw new Error('A Flow server takes a matcher or an agent, not both')
    assertToolNames(agent, registry)
  }
  const engine = createEngine({
    registry,
    store: options.store ?? createMemoryStore({ now }),
    instanceTtlMs,
    handlerTimeoutMs,
    debug,
    onError: options.onError ?? logError,
    generateId,
    now,
  })
  const prompt = createPrompt({
    registry,
    engine,
    matcher,
    agent,
    agentTimeoutMs,
    maximumToolCalls,
    minimumConfidence,
    ambiguityMargin,
    maximumPromptLength,
    generateId,
    debug,
  })

  const watchers = createWatchers(registry)

  /** Streams an operation to its caller, and to those who watch the thread */
  const stream = <Input extends Cause>(
    input: Input,
    work: (input: Input, emit: Emit) => Promise<unknown>,
  ) =>
    streamOutputs(async (emit) => {
      await work(input, (output) => {
        emit(output)
        watchers.tell(output, input)
      })
    })

  /** An agent can act through another connection, such as MCP, so its answer includes what that did */
  const promptAgent = (input: PromptInput) =>
    streamOutputs(async (emit) => {
      const outcome = createTurnOutcome()
      const stopWatching = watchers.add(input, (output, cause) => {
        if (cause === input) return
        if (!cause.byUser) outcome.note(output.snapshot)
        emit(output)
      })
      const tell = (output: FlowOutput) => {
        emit(output)
        watchers.tell(output, input)
      }
      try {
        await prompt(input, tell, outcome)
      } finally {
        stopWatching()
      }
    })

  return Object.freeze<FlowServer>({
    registry,
    invoke: (input) => stream(input, (given, emit) => engine.invoke(given, emit)),
    send: (input) => stream(input, (given, emit) => engine.send(given, emit)),
    dismiss: (input) => stream(input, (given, emit) => engine.dismiss(given, emit)),
    // A page asks for it, and what it gets is no answer of an agent
    sync: (input) => stream({ ...input, byUser: true }, (given, emit) => engine.sync(given, emit)),
    prompt: (input) =>
      agent ? promptAgent(input) : stream(input, (given, emit) => prompt(given, emit)),
    get: (input) => engine.get(input),
    watch: (input) => watchers.watch(input),
  })
}

/** An instance is stored with the date on which it expires, so its lifetime has to lead to one */
function assertLifetime(name: string, milliseconds: number): void {
  if (milliseconds > 0 && Number.isFinite(new Date(Date.now() + milliseconds).getTime())) return
  throw new RangeError(`${name} must be a positive number of milliseconds, and not Infinity`)
}

function assertCount(name: string, count: number): void {
  if (count === Infinity || (Number.isInteger(count) && count > 0)) return
  throw new RangeError(`${name} must be a whole number from 1, or Infinity`)
}

function assertFraction(name: string, fraction: number): void {
  if (fraction >= 0 && fraction <= 1) return
  throw new RangeError(`${name} must be between 0 and 1`)
}

/** Refuses an agent whose own tool has the name of one that acts on the Flows */
function assertToolNames({ toolNames = [] }: FlowAgent, registry: FlowRegistry): void {
  const taken = toolNames.find(
    (name) =>
      [SEND_EVENT_TOOL, DISMISS_TOOL, CLARIFY_TOOL].includes(name) ||
      registry.resolveToolName(name) !== undefined,
  )
  if (taken !== undefined) {
    throw new Error(`The agent's tool "${taken}" has the name of a tool that acts on the Flows`)
  }
}

function logError(error: FlowError, info: ErrorInfo): void {
  console.error(`IntentFlow ${info.operation} failed`, info, error)
}
