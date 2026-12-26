import { FlowError, type Session } from '@intentflow/core'
import { findCustomer } from '../shop/shop.ts'

/** Header that picks another demo customer. A real application reads a cookie or token instead */
export const DEMO_USER_HEADER = 'x-demo-user'

export function demoSession(customerId = 'alex'): Session {
  if (!findCustomer(customerId)) {
    throw new FlowError('AUTH_REQUIRED', `There is no demo customer "${customerId}".`)
  }
  return { userId: customerId }
}

export function resolveDemoSession(request: Request): Session {
  return demoSession(request.headers.get(DEMO_USER_HEADER) ?? undefined)
}
