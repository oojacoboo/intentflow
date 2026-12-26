import { FlowError } from '@intentflow/core'
import * as z from 'zod'
import { customerSchema, DEMO_USER_HEADER, type Customer } from './customer.ts'
import { draftLineSchema, orderSchema, type Order, type OrderInput } from './order.ts'
import { SHOP_ERROR_CODES, ShopError } from './shop-error.ts'

export interface ShopClientOptions {
  /** Such as `http://127.0.0.1:4101`; empty for the page's own origin */
  url: string
  /** The demo customer; Alex without one */
  customerId?: string
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

/** What the Flows need of the shop's API */
export interface ShopApi {
  getCustomer(options?: { signal?: AbortSignal }): Promise<Customer>
  /** The same key never pays twice: it gets the first answer again */
  placeOrder(
    input: OrderInput,
    options: { idempotencyKey: string; signal?: AbortSignal },
  ): Promise<Order>
  /** One of the customer's own orders, the latest without an id */
  findOrder(orderId?: string, options?: { signal?: AbortSignal }): Promise<Order | undefined>
  /** An order that is cancelled already comes back as it is */
  cancelOrder(orderId: string, options?: { signal?: AbortSignal }): Promise<Order>
}

const refusalSchema = z.object({
  code: z.enum(SHOP_ERROR_CODES),
  message: z.string(),
  lines: z.array(draftLineSchema).optional(),
  paymentMethodId: z.string().optional(),
})

/** What stood in front of the shop and turned a request away, which has done nothing then */
function refusalByStatus(status: number): FlowError | undefined {
  if (status === 401 || status === 403) {
    return new FlowError('PERMISSION_DENIED', 'The shop does not let you do this.')
  }
  if (status === 429) {
    return new FlowError(
      'RATE_LIMITED',
      'The shop has too much to do right now. Please try again in a minute.',
    )
  }
  return status >= 400 && status < 500 && !unansweredStatuses.has(status)
    ? new FlowError('INVALID_PAYLOAD', 'The shop does not take this request.')
    : undefined
}

/** Request Timeout and Too Early say nothing about what became of a request */
const unansweredStatuses: ReadonlySet<number> = new Set([408, 425])

/** Asks the shop's API. A refusal is thrown as a ShopError, anything else that fails as a FlowError */
export function createShopClient({
  url,
  customerId,
  fetch = (address, init) => globalThis.fetch(address, init),
}: ShopClientOptions): ShopApi {
  async function request<Schema extends z.ZodType>(
    path: string,
    schema: Schema,
    { headers, ...init }: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
  ): Promise<z.output<Schema>> {
    let refusal: ShopError | FlowError
    try {
      const response = await fetch(`${url}/api${path}`, {
        ...init,
        headers: {
          ...headers,
          ...(customerId !== undefined && { [DEMO_USER_HEADER]: customerId }),
        },
      })
      if (response.ok) return schema.parse(await response.json())
      const { data } = refusalSchema.safeParse(await response.json().catch(() => undefined))
      const refused = data
        ? new ShopError(data.code, data.message, data)
        : refusalByStatus(response.status)
      if (!refused) throw new Error(`The shop answered with ${response.status}`)
      refusal = refused
    } catch (cause) {
      throw new FlowError('SERVICE_UNAVAILABLE', 'The shop cannot be reached. Please try again.', {
        cause,
      })
    }
    throw refusal
  }

  return {
    getCustomer: ({ signal } = {}) => request('/customer', customerSchema, { signal }),

    placeOrder: (input, { idempotencyKey, signal }) =>
      request('/orders', orderSchema, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
        body: JSON.stringify(input),
        signal,
      }),

    async findOrder(orderId = 'latest', { signal } = {}) {
      try {
        return await request(`/orders/${encodeURIComponent(orderId)}`, orderSchema, { signal })
      } catch (error) {
        if (error instanceof ShopError && error.code === 'not_found') return undefined
        throw error
      }
    },

    cancelOrder: (orderId, { signal } = {}) =>
      request(`/orders/${encodeURIComponent(orderId)}/cancellation`, orderSchema, {
        method: 'POST',
        signal,
      }),
  }
}
