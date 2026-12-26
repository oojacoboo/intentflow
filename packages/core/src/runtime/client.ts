import { FlowError, type ClarifyPayload, type DismissReason, type UntypedEvent } from '../index.ts'
import { isSameJson } from '../json.ts'
import { runTurn, type PromptInput } from './agent/turn.ts'
import type {
  FlowClient,
  FlowClientEvent,
  FlowClientOptions,
  FlowClientState,
  InvokeOptions,
} from './client-types.ts'
import { faultOfFraction } from './definitions.ts'
import { createEngine, isList, type Engine, type EngineWatcher } from './engine.ts'
import { createFeed, type Answer } from './feed.ts'
import { defaultMinimumConfidence } from './gate.ts'
import { actOnMatch } from './prompt.ts'
import { randomId, type FlowRecord } from './records.ts'
import { createRunner } from './runner.ts'
import { revisionsOf } from './seen.ts'
import { createKeeper, type StoredConversation } from './storage.ts'
import { assertDelay } from './time-limit.ts'
import { createTurns, type Turn } from './turns.ts'

/** A prompt whose answer has not ended */
interface OpenPrompt {
  controller: AbortController
  /** Resolves when nothing of it is at work any more */
  ended: Promise<void>
  /** Resolves when it has ended or was stopped, so that the next one can begin */
  over: Promise<unknown>
}

const consequentialEventsChoices: readonly unknown[] = ['shown', 'never', 'always']

/** Holds the Flows of one user and runs them. Failures land in the state; no method rejects */
export function createFlowClient(options: FlowClientOptions): FlowClient {
  const {
    registry,
    agent,
    matcher,
    session = {},
    storage,
    storageKey = 'intentflow',
    generateId = randomId,
    ambiguityMargin = 0.1,
    consequentialEvents = 'shown',
    includeFlowData = true,
    agentTimeoutMs = 5 * 60_000,
    maximumToolCalls = 50,
    maximumPromptLength = 4000,
  } = options
  const { minimumConfidence = defaultMinimumConfidence } = options
  if (agent && matcher) throw new Error('A Flow client takes a matcher or an agent, not both')
  if (matcher && isList(registry)) {
    throw new Error('A matcher needs the intents, so give the registry and not the definitions')
  }
  const fault = faultOfFraction(ambiguityMargin)
  if (fault) throw new RangeError(`ambiguityMargin ${fault}`)
  if (!consequentialEventsChoices.includes(consequentialEvents)) {
    throw new RangeError("consequentialEvents must be 'shown', 'never' or 'always'")
  }
  assertDelay('agentTimeoutMs', agentTimeoutMs)
  assertCount('maximumToolCalls', maximumToolCalls)
  assertCount('maximumPromptLength', maximumPromptLength)

  const runner =
    options.runner ?? (isList(registry) ? undefined : createRunner({ registry, session }))
  const turns = createTurns()
  const feed = createFeed()
  const engine = createEngine({
    ...options,
    runner,
    turns,
    // Those of the options come after what was stored
    records: [],
    watcher: {
      onFailure: showError,
      onUnanswered: (instanceId, eventType) => interrupted.set(instanceId, eventType),
      onMove: (instanceId) => feed.move(inlineFamilyOf(instanceId)),
    },
  })
  const keeper =
    storage &&
    createKeeper({
      storage,
      key: storageKey,
      collect: () => ({ ...feed.getKept(), records: getRecords() }),
      report: (error, operation, record) => engine.report(error, { operation, ...record }),
    })
  /**
   * The event whose handler gave no answer, or was at work before a reload, by instanceId, until the Flow changes
   *
   * Firefox and Safari end the requests of a page before they leave it, so there a reload comes after the failure.
   */
  const interrupted = new Map<string, string>()

  /** Oldest first */
  let openPrompts: readonly OpenPrompt[] = []
  /** Grows with each act by which the user goes on to something else */
  let topic = 0
  let isLoading = false

  // The state

  // Replaced, never changed, so that a listener may subscribe or unsubscribe while others are called
  let listeners: readonly (() => void)[] = []
  let state = readState()
  engine.subscribe(refresh)

  function readState(previous?: FlowClientState): FlowClientState {
    const flows = engine.getSnapshots()
    feed.follow(flows)
    const pending = engine.getPending()
    const isAnswering = openPrompts.length > 0
    return {
      ...feed.getContent(),
      flows: previous && isSameList(previous.flows, flows) ? previous.flows : flows,
      status: isAnswering || isLoading || engine.isBusy() ? 'running' : 'idle',
      isAnswering,
      pending: previous && isSameJson(previous.pending, pending) ? previous.pending : pending,
    }
  }

  /** Tells the listeners when something is not as it was */
  function refresh(): void {
    const next = readState(state)
    if (isSameState(state, next)) return
    state = next
    keeper?.save()
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        reportListenerError(error)
      }
    }
  }

  function showError(error: FlowError, instanceId?: string): void {
    feed.follow(engine.getSnapshots())
    feed.fail(error, instanceId)
  }

  /** The inline Flows of a family from its top, in the order of the feed */
  function inlineFamilyOf(topId: string): string[] {
    const flows = engine.getSnapshots()
    const isWithin = (instanceId: string | undefined): boolean =>
      instanceId === topId ||
      (instanceId !== undefined &&
        isWithin(flows.find((flow) => flow.instanceId === instanceId)?.parentInstanceId))
    return flows
      .filter(({ instanceId, displayMode }) => displayMode === 'inline' && isWithin(instanceId))
      .map(({ instanceId }) => instanceId)
  }

  function getRecords(): FlowRecord[] {
    return engine.getRecords().map((record) => {
      const unfinished = record.unfinished ?? interrupted.get(record.instanceId)
      return unfinished === undefined ? record : { ...record, unfinished }
    })
  }

  // Requests

  /**
   * The first change that a request makes to a Flow ends its last error. What fails after it is news
   *
   * A request that fails puts its Flow back, and what is not known of an earlier try is still not known then.
   */
  async function clearing<Result>(
    watcher: EngineWatcher | undefined,
    act: (watcher: EngineWatcher) => Promise<Result>,
  ): Promise<Result> {
    const cleared = new Map<string, string | undefined>()
    try {
      return await act({
        ...watcher,
        onChange(snapshot) {
          const { instanceId } = snapshot
          if (!cleared.has(instanceId)) {
            cleared.set(instanceId, interrupted.get(instanceId))
            interrupted.delete(instanceId)
            feed.clearError(instanceId)
          }
          watcher?.onChange?.(snapshot)
        },
      })
    } catch (thrown) {
      for (const [instanceId, eventType] of cleared) {
        if (eventType !== undefined) interrupted.set(instanceId, eventType)
      }
      throw thrown
    }
  }

  const acting: Engine = {
    ...engine,
    open: (request, watcher, conditions) =>
      clearing(watcher, (clearer) => engine.open(request, clearer, conditions)),
    send: (request, watcher, conditions) =>
      clearing(watcher, (clearer) => engine.send(request, clearer, conditions)),
    dismiss: (instanceId, reason, watcher, conditions) =>
      clearing(watcher, (clearer) => engine.dismiss(instanceId, reason, clearer, conditions)),
  }

  /** Runs what the user does, and shows at once what it changed at once. False when it was refused or failed */
  async function perform(
    act: () => Promise<unknown>,
    onError: (error: FlowError) => void,
  ): Promise<boolean> {
    feed.beginAct()
    const work = act()
    refresh()
    try {
      await work
      return true
    } catch (thrown) {
      onError(FlowError.from(thrown))
      return false
    } finally {
      refresh()
    }
  }

  function sendEvent(instanceId: string, event: UntypedEvent): Promise<boolean> {
    let hasBegun = false
    const watcher: EngineWatcher = {
      onChange(snapshot) {
        hasBegun ||= snapshot.instanceId === instanceId
      },
    }
    return perform(
      () => acting.send({ instanceId, event }, watcher),
      (error) => {
        const intentId = engine.get(instanceId)?.intentId
        // The Flow took the event, so this is what its handler says, whatever the code
        if (hasBegun && intentId !== undefined) {
          showError(error, instanceId)
          return
        }
        if (error.code === 'INVALID_EVENT') {
          const cause = new Error(`Flow "${intentId}" has no event "${event.type}" for the user`)
          const { code, message } = error
          engine.report(new FlowError(code, message, { cause }), {
            operation: 'send',
            intentId,
            instanceId,
          })
        }
        // The Flow shows what is possible in it, and why the event before this one failed
        if (!saysNothingToUser.has(error.code)) showError(error, instanceId)
      },
    )
  }

  // Prompts

  async function ask(text: string, seen: PromptInput['seen']): Promise<void> {
    const messageId = generateId()
    topic += 1
    const ownTopic = topic
    feed.addPrompt(messageId, text)

    const controller = new AbortController()
    const { signal } = controller
    const stopped = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    })
    const previous = openPrompts.at(-1)
    const answer = createAnswer(messageId, signal, () => topic === ownTopic)

    async function work(): Promise<void> {
      if (previous) await Promise.race([previous.over, stopped])
      feed.startPrompt(messageId)
      if (signal.aborted) return
      const turn = turns.begin(text, answer.ask)
      const messages = feed.getHistory(messageId)
      try {
        await answerPrompt({ text, messages, seen, signal, answer }, turn)
      } catch (thrown) {
        const error = FlowError.from(thrown)
        engine.report(error, { operation: 'prompt' })
        answer.fail(error)
      } finally {
        turn.end()
        feed.endCalls(messageId)
      }
    }

    // It begins in a moment, when it is among the open ones
    const ended = Promise.resolve().then(work)
    const open: OpenPrompt = { controller, ended, over: Promise.race([ended, stopped]) }
    openPrompts = [...openPrompts, open]
    refresh()
    await open.over
    close(open)
    // What a stopped answer still did may end later
    void ended.then(refresh)
  }

  function close(open: OpenPrompt): void {
    openPrompts = openPrompts.filter((other) => other !== open)
    refresh()
  }

  async function answerPrompt(input: PromptInput, turn: Turn): Promise<void> {
    const setting = { engine: acting, session, consequentialEvents, generateId }
    if (matcher && !isList(registry)) {
      const limits = { minimumConfidence, ambiguityMargin }
      await actOnMatch({ ...setting, ...limits, registry, matcher }, input, turn)
    } else if (agent) {
      await runTurn(
        {
          ...setting,
          agent,
          ...(isList(registry)
            ? { getFlow: (intentId) => registry.find((flow) => flow.intentId === intentId) }
            : { registry, getFlow: (intentId) => registry.getFlow(intentId) }),
          includeFlowData,
          agentTimeoutMs,
          maximumToolCalls,
        },
        input,
        turn,
      )
    } else {
      throw new FlowError('SERVICE_UNAVAILABLE', 'Nothing here can answer a message.', {
        recoverable: false,
      })
    }
  }

  const show =
    <Given extends unknown[]>(put: (...given: Given) => void) =>
    (...given: Given): void => {
      put(...given)
      refresh()
    }

  /** Nothing is said any more for a prompt that was stopped, but what it did in the Flows is still shown */
  function createAnswer(messageId: string, signal: AbortSignal, isLatest: () => boolean): Answer {
    const say = <Given extends unknown[]>(put: (...given: Given) => void) =>
      show((...given: Given) => {
        if (!signal.aborted) put(...given)
      })
    return {
      write: say((id: string, delta: string) => feed.write(id, delta)),
      say: say((text: string) => feed.write(generateId(), text)),
      ask: say((clarify: ClarifyPayload) => feed.ask(generateId(), clarify, isLatest())),
      startCall: show((call) => feed.startCall({ ...call, messageId })),
      endCall: show((id, result) => feed.endCall(id, result)),
      fail: show(showError),
    }
  }

  // Starting with what was kept

  function start(kept: StoredConversation | undefined): void {
    const { records: stored = [], ...content } = kept ?? {}
    if (kept) feed.restore({ messages: [], toolCalls: [], ...content })
    const isStored = ({ instanceId }: FlowRecord) =>
      stored.some((record) => record.instanceId === instanceId)
    const records = [...stored, ...(options.records ?? []).filter((record) => !isStored(record))]
    void engine.load(records).then(refresh)
    for (const { instanceId, intentId, unfinished } of records) {
      if (unfinished === undefined || !engine.get(instanceId)) continue
      if (runner?.isReadOnly(intentId)) continue
      interrupted.set(instanceId, unfinished)
      showError(new FlowError('SERVICE_UNAVAILABLE', wasInterrupted), instanceId)
    }
    isLoading = false
    refresh()
    keeper?.begin()
  }
  const kept = keeper?.read()
  let ready: Promise<void> | undefined
  if (kept && 'then' in kept) {
    isLoading = true
    ready = kept.then(start).finally(() => {
      ready = undefined
    })
    refresh()
  } else {
    start(kept)
  }

  return {
    getState: () => state,

    subscribe(listener) {
      // The same function may listen twice, and each of them ends by itself
      const entry = () => listener()
      listeners = [...listeners, entry]
      return () => {
        listeners = listeners.filter((other) => other !== entry)
      }
    },

    async prompt(given) {
      const text = given.trim()
      if (text === '') return
      // Before anything is waited for: a Flow that a slow storage brings back later was not on the screen
      const seen = revisionsOf(engine.getSnapshots())
      if (ready) await ready
      feed.beginAct()
      try {
        if (text.length > maximumPromptLength) {
          const message = `Please write a shorter message, of at most ${maximumPromptLength} characters.`
          throw new FlowError('INVALID_MESSAGE', message)
        }
        await ask(text, seen)
      } catch (thrown) {
        // Or the application's own `generateId` failed
        const error = FlowError.from(thrown)
        engine.report(error, { operation: 'prompt' })
        showError(error)
        refresh()
      }
    },

    async stop() {
      const [oldest] = openPrompts
      if (!oldest) return
      oldest.controller.abort()
      close(oldest)
      await oldest.ended
    },

    async invoke(intentId, entities, { displayMode, replaces }: InvokeOptions = {}) {
      if (ready) await ready
      const { clarification: question } = feed.getContent()
      topic += 1
      const ownTopic = topic
      await perform(
        () => acting.open({ intentId, entities: { ...entities }, displayMode, replaces }),
        (error) => {
          showError(error)
          // Nothing came of the answer, so the user can press it again
          if (question && error.recoverable && topic === ownTopic) feed.offer(question)
        },
      )
    },

    async send(instanceId, given: string | FlowClientEvent) {
      const event = (typeof given === 'string' ? { type: given } : { ...given }) as UntypedEvent
      if (ready) await ready
      return sendEvent(instanceId, event)
    },

    async dismiss(instanceId, reason = 'user_cancelled') {
      if (ready) await ready
      const dismissReason: DismissReason = reason === 'timeout' ? 'expired' : 'cancelled'
      await perform(
        () => acting.dismiss(instanceId, dismissReason),
        (error) => {
          // Nothing is left to close, which is what the user wanted
          if (error.code !== 'INSTANCE_NOT_FOUND') showError(error, instanceId)
        },
      )
    },

    getRecords,
  }
}

const wasInterrupted =
  'This was interrupted, and we could not see whether it went through. Press again to find out.'

/** Refusals of an event that need no words: the Flow is gone, has moved on, or shows another error already */
const saysNothingToUser: ReadonlySet<string> = new Set([
  'INSTANCE_NOT_FOUND',
  'INVALID_EVENT',
  'INVALID_TRANSITION',
  'STATE_CONFLICT',
])

function assertCount(name: string, count: number): void {
  if (count === Infinity || (Number.isInteger(count) && count > 0)) return
  throw new RangeError(`${name} must be a whole number from 1, or Infinity`)
}

const isSameList = (first: readonly unknown[], second: readonly unknown[]): boolean =>
  first.length === second.length && first.every((entry, index) => entry === second[index])

const isSameState = (first: FlowClientState, second: FlowClientState): boolean =>
  first.flows === second.flows &&
  first.messages === second.messages &&
  first.toolCalls === second.toolCalls &&
  first.status === second.status &&
  first.isAnswering === second.isAnswering &&
  first.clarification === second.clarification &&
  first.errors === second.errors &&
  first.pending === second.pending

/** Lets the application's error handling see it, without failing the request or the listeners that follow */
function reportListenerError(error: unknown): void {
  // Not every runtime has it
  if (typeof reportError === 'function') reportError(error)
  else {
    queueMicrotask(() => {
      throw error
    })
  }
}
