import { FlowError, type FlowSnapshot, type UntypedEvent } from '../../index.ts'
import type { FlowRegistration, FlowRegistry } from '../../runtime.ts'
import { createEngine, type EngineOptions, type ErrorInfo, type OpenRequest } from '../engine.ts'
import { createRunner, type FlowRunner } from '../runner.ts'
import { createShopRegistry, customer } from './registry.ts'

export interface ShopEngineOptions extends Partial<Omit<EngineOptions, 'registry'>> {
  extraFlows?: FlowRegistration[]
  /** Instead of the one of the shop */
  registry?: FlowRegistry
}

/** What a request did, step by step */
export interface Outcome {
  changes: FlowSnapshot[]
  /** What failed in it besides the request itself */
  failures: { code: string; instanceId: string }[]
  /** Why the request was refused or failed */
  error?: FlowError
}

/** Runs one request, and keeps what it did instead of throwing */
async function follow(
  request: (watcher: NonNullable<EngineOptions['watcher']>) => Promise<unknown>,
): Promise<Outcome> {
  const outcome: Outcome = { changes: [], failures: [] }
  try {
    await request({
      onChange: (snapshot) => outcome.changes.push(snapshot),
      onFailure: ({ code }, instanceId) => outcome.failures.push({ code, instanceId }),
    })
  } catch (thrown) {
    outcome.error = FlowError.from(thrown)
  }
  return outcome
}

const toEvent = (event: string | UntypedEvent): UntypedEvent =>
  typeof event === 'string' ? { type: event } : event

/** An engine over the shop, for a signed-in customer, with ids that count up and a clock that stands still */
export function createShopEngine({
  extraFlows = [],
  registry: givenRegistry,
  ...options
}: ShopEngineOptions = {}) {
  const { shop, registry: shopRegistry } = createShopRegistry(...extraFlows)
  const registry = givenRegistry ?? shopRegistry
  const { session = customer } = options
  const errors: { error: FlowError; info: ErrorInfo }[] = []
  /** What the runner was asked for, such as `order.place CONFIRM` */
  const calls: string[] = []
  const clock = { time: Date.parse('2026-01-01T09:00:00Z') }
  let ids = 0
  const engine = createEngine({
    registry,
    session,
    runner: withCalls(createRunner({ registry, session }), calls),
    generateId: () => `flow_${(ids += 1)}`,
    now: () => clock.time,
    onError: (error, info) => errors.push({ error, info }),
    ...options,
  })

  return {
    engine,
    shop,
    registry,
    errors,
    calls,
    clock,
    open: (intentId: string, entities?: object, more?: Partial<OpenRequest>) =>
      engine.open({ intentId, entities: entities as Record<string, unknown>, ...more }),
    send: (instanceId: string, event: string | UntypedEvent) =>
      engine.send({ instanceId, event: toEvent(event) }),
    followOpen: (intentId: string, more?: Partial<OpenRequest>) =>
      follow((watcher) => engine.open({ intentId, ...more }, watcher)),
    followSend: (instanceId: string, event: string | UntypedEvent) =>
      follow((watcher) => engine.send({ instanceId, event: toEvent(event) }, watcher)),
    followDismiss: (instanceId: string) =>
      follow((watcher) => engine.dismiss(instanceId, 'cancelled', watcher)),
    /** The Flows in the order of the feed, by intentId and state */
    feed: () => engine.getSnapshots().map(({ intentId, state }) => [intentId, state]),
  }
}

/** The instanceIds of the live Flows, in the order of the feed */
export const idsOf = ({ getRecords }: { getRecords: () => { instanceId: string }[] }): string[] =>
  getRecords().map(({ instanceId }) => instanceId)

/** The last snapshot of a Flow in what a request did */
export function lastOf({ changes }: Outcome, intentId: string): FlowSnapshot {
  const snapshot = changes.findLast((change) => change.intentId === intentId)
  if (!snapshot) throw new Error(`No change of ${intentId}`)
  return snapshot
}

/** What a request that has to fail was refused with */
export async function refusalOf(work: Promise<unknown> | (() => unknown)): Promise<FlowError> {
  try {
    await (typeof work === 'function' ? work() : work)
  } catch (thrown) {
    return FlowError.from(thrown)
  }
  throw new Error('It was not refused')
}

/** A promise that a test ends when it wants to, such as the answer of an API */
export function openAnswer() {
  let answer!: (value: unknown) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<unknown>((resolve, reject) => {
    answer = resolve
    fail = reject
  })
  return { promise, answer, fail }
}

/** Lets everything run that waits for nothing but promises */
export const settled = () => new Promise<void>((resolve) => void setTimeout(resolve))

function withCalls(runner: FlowRunner, calls: string[]): FlowRunner {
  return {
    ...runner,
    hydrate(request, signal) {
      calls.push(`${request.intentId} hydrate`)
      return runner.hydrate(request, signal)
    },
    handle(request, signal) {
      calls.push(`${request.instance.intentId} ${request.event.type}`)
      return runner.handle(request, signal)
    },
  }
}
