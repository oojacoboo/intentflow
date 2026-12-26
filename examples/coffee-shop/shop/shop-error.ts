import type { DraftLine } from './order.ts'

export const SHOP_ERROR_CODES = [
  'invalid_request',
  'declined',
  'unknown_customer',
  'not_found',
  'total_changed',
  'not_cancellable',
  'invalid_order',
] as const
export type ShopErrorCode = (typeof SHOP_ERROR_CODES)[number]

/** A refusal of the shop, in words for the customer */
export class ShopError extends Error {
  override readonly name = 'ShopError'
  readonly code: ShopErrorCode
  /** With `total_changed`: the lines of the order with the prices of now */
  readonly lines?: DraftLine[]
  /** With `declined`: what could not be charged. It can be from an earlier try with the same key */
  readonly paymentMethodId?: string

  constructor(
    code: ShopErrorCode,
    message: string,
    { lines, paymentMethodId }: { lines?: DraftLine[]; paymentMethodId?: string } = {},
  ) {
    super(message)
    this.code = code
    if (lines) this.lines = lines
    if (paymentMethodId) this.paymentMethodId = paymentMethodId
  }
}
