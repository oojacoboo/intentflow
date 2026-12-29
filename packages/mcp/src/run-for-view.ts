import type { FlowError, Session } from '@intentflow/core'
import {
  createRunner,
  runHandler,
  runHydrator,
  withTimeLimit,
  type FlowRegistry,
  type RunLimits,
} from '@intentflow/core/runtime'
import type { z } from 'zod'
import { assertWanted } from './refusal.ts'
import type { runRequestSchema } from './ui-protocol.ts'

export interface RunForViewOptions {
  registry: FlowRegistry
  session: Session
  /** Aborted when the host no longer waits for the call */
  signal: AbortSignal
  handlerTimeoutMs?: number
  /** Receives a handler that finished after its time, because its answer is lost */
  onError: (error: FlowError) => void
}

/**
 * Runs one hydrator, handler or reader with what the view sent. Null for a handler that answers nothing
 *
 * The view holds the Flow, so nothing of it is known here. What it sends is parsed by the Flow's schemas.
 */
export async function runForView(
  request: z.output<typeof runRequestSchema>,
  { registry, session, signal, handlerTimeoutMs = 60_000, onError }: RunForViewOptions,
): Promise<object | null> {
  assertWanted(signal)
  const runner = createRunner({ registry, session })
  const limits: RunLimits = { signal, milliseconds: handlerTimeoutMs }
  const { intentId } = request

  if (request.type === 'hydrate') {
    const { entities, parent } = request
    const asked = { intentId, entities, parent, unmatched: [] }
    const hydrated = await runHydrator(runner, asked, { ...limits, registry, session })
    return { ...hydrated, openedAt: new Date().toISOString() }
  }

  if (request.type === 'read') {
    const name = `Flow "${intentId}": the reader of its record`
    const value = await withTimeLimit({ ...limits, name }, (readSignal) =>
      runner.read?.({ intentId, id: request.id }, readSignal),
    )
    // JSON has no undefined, which says that there is no such record
    return value === undefined ? {} : { value }
  }

  const { instanceId, parentInstanceId, event, props, context, state, idempotencyKey } = request
  const instance = { instanceId, intentId, ...(parentInstanceId && { parentInstanceId }) }
  const handled = { instance, event, props, context, state: state as string, idempotencyKey }
  return (await runHandler(runner, handled, { ...limits, onLate: onError })) ?? null
}
