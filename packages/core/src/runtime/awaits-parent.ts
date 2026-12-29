import type { FlowSnapshot } from '../index.ts'
import type { FlowClientState } from './client-types.ts'

/**
 * Whether a child Flow has ended, and stays only until the handler of the Flow that opened it has taken that in
 *
 * It takes no events and closes by itself. The parent begins with it once the child's own handler has answered, which
 * until then can still take the end back.
 */
export const awaitsParent = (
  { status, parentInstanceId }: Pick<FlowSnapshot, 'status' | 'parentInstanceId'>,
  { pending }: Pick<FlowClientState, 'pending'>,
): boolean =>
  status === 'done' &&
  parentInstanceId !== undefined &&
  (pending[parentInstanceId] ?? []).some((type) => type.startsWith('done.'))
