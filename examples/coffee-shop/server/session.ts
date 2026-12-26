import { FlowError, type Session } from '@intentflow/core'
import { createShopClient, type ShopApi, type ShopClientOptions } from '../shop/client.ts'
import { DEMO_USER_HEADER } from '../shop/customer.ts'
import { findCustomer } from '../shop/shop.ts'

export const defaultCustomerId = 'alex'

export function demoSession(customerId = defaultCustomerId): Session {
  if (!findCustomer(customerId)) {
    throw new FlowError('AUTH_REQUIRED', `There is no demo customer "${customerId}".`)
  }
  return { userId: customerId }
}

export function resolveDemoSession(request: Request): Session {
  return demoSession(request.headers.get(DEMO_USER_HEADER) ?? undefined)
}

/** Asks the shop's API as the customer of a session */
export type ConnectToShop = (session: Session) => ShopApi

export const connectToShop =
  (options: Omit<ShopClientOptions, 'customerId'>): ConnectToShop =>
  ({ userId }) =>
    createShopClient({ ...options, customerId: userId })
