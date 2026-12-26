import { FlowError, type Session } from '../index.ts'
import { HydrationError, type HandlerResult } from './definitions.ts'
import type { FlowRegistry } from './registry.ts'
import type { FlowRunner, HandleRequest, Hydrated, HydrateRequest } from './runner.ts'
import { withTimeLimit, type TimeLimitOptions } from './time-limit.ts'

/** How long one request may take, and what ends it early */
export type RunLimits = Omit<TimeLimitOptions, 'name'>

/** Runs a hydrator within its time. Throws what the user may read, with the Flow that is offered instead */
export async function runHydrator(
  runner: Pick<FlowRunner, 'hydrate'>,
  request: HydrateRequest,
  {
    registry,
    session,
    ...limits
  }: RunLimits & {
    registry: Pick<FlowRegistry, 'getFlow' | 'checkPermissions'>
    session: Session
  },
): Promise<Hydrated> {
  const { intentId } = request
  try {
    return await withTimeLimit({ ...limits, name: `Flow "${intentId}": the hydrator` }, (signal) =>
      runner.hydrate(request, signal),
    )
  } catch (thrown) {
    if (thrown instanceof HydrationError) throw withSuggestion(thrown, registry, session)
    if (thrown instanceof FlowError) throw thrown
    const title = registry.getFlow(intentId)?.meta.title ?? intentId
    throw new FlowError('HYDRATION_FAILED', `${title} could not be opened. Please try again.`, {
      cause: thrown,
    })
  }
}

/** Runs a handler within its time. Throws what the user may read */
export async function runHandler(
  runner: Pick<FlowRunner, 'handle'>,
  request: HandleRequest,
  limits: RunLimits,
): Promise<HandlerResult> {
  const { instance, event } = request
  try {
    return await withTimeLimit(
      { ...limits, name: `Flow "${instance.intentId}": the handler of ${event.type}` },
      (signal) => runner.handle(request, signal),
    )
  } catch (thrown) {
    throw toHandlerError(thrown)
  }
}

export function toHandlerError(thrown: unknown): FlowError {
  if (thrown instanceof FlowError) return thrown
  return new FlowError('MUTATION_FAILED', 'Something went wrong. Please try again.', {
    cause: thrown,
  })
}

const unclear: ReadonlySet<string> = new Set([
  'MUTATION_FAILED',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
  'TIMEOUT',
])

/** Whether what a handler threw says that nothing was done, as a refusal of the API does and a lost connection does not */
export const isClearRefusal = (thrown: unknown): boolean =>
  thrown instanceof FlowError && !unclear.has(thrown.code)

/** Offers the Flow that a hydrator suggests instead, when this user may open it */
function withSuggestion(
  error: HydrationError,
  registry: Pick<FlowRegistry, 'getFlow' | 'checkPermissions'>,
  session: Session,
): FlowError {
  const { suggest, recovery, message } = error
  const flow = suggest === undefined ? undefined : registry.getFlow(suggest)
  if (!flow || recovery || !registry.checkPermissions(flow.intentId, session).allowed) return error
  const { recoverable, retryAfter, details, instanceId, cause } = error
  return new HydrationError(message, {
    suggest,
    recoverable,
    retryAfter,
    details,
    instanceId,
    ...(cause !== undefined && { cause }),
    recovery: [{ type: 'invoke', label: flow.meta.title, intentId: flow.intentId }],
  })
}
