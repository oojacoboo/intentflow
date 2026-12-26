import { FlowError, type Session } from '@intentflow/core'

/** The customer a session belongs to */
export function customerIdOf({ userId }: Session): string {
  if (!userId) throw new FlowError('AUTH_REQUIRED', 'Please sign in to continue.')
  return userId
}
