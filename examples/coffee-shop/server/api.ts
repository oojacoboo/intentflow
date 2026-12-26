import { Hono, type Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import * as z from 'zod'
import { DEMO_USER_HEADER, type Customer } from '../shop/customer.ts'
import { EXTRA_IDS, ITEM_IDS, SIZES } from '../shop/menu.ts'
import { ShopError, type ShopErrorCode } from '../shop/shop-error.ts'
import { findCustomer, type Shop } from '../shop/shop.ts'
import { defaultCustomerId } from './session.ts'

const statuses: Record<ShopErrorCode, ContentfulStatusCode> = {
  invalid_request: 400,
  declined: 402,
  unknown_customer: 403,
  not_found: 404,
  total_changed: 409,
  not_cancellable: 409,
  invalid_order: 422,
}

/** The form of an order. What the shop makes of it, such as ten of a line at most, is for the shop to say */
const orderRequestSchema = z.object({
  lines: z.array(
    z.object({
      itemId: z.enum(ITEM_IDS),
      size: z.enum(SIZES),
      quantity: z.int().min(1),
      extras: z.array(z.enum(EXTRA_IDS)),
    }),
  ),
  paymentMethodId: z.string(),
  total: z.int(),
})

/** The shop's API, which its page, its app and its MCP server ask alike */
export function createShopApi(shop: Shop) {
  const api = new Hono()

  api.onError((error, context) => {
    if (error instanceof ShopError) {
      const { code, message, lines, paymentMethodId } = error
      return context.json({ code, message, lines, paymentMethodId }, statuses[code])
    }
    console.error(error)
    return context.json({ message: 'Something went wrong in the shop. Please try again.' }, 500)
  })

  api.get('/customer', (context) => context.json(customerOf(context)))

  api.post('/orders', async (context) => {
    const { id: customerId } = customerOf(context)
    const idempotencyKey = context.req.header('idempotency-key')
    if (!idempotencyKey) {
      throw new ShopError('invalid_request', 'An order needs the header Idempotency-Key.')
    }
    const key = { customerId, idempotencyKey }
    // Whoever asks again gets the first answer, whatever the order has become in the meantime
    const order =
      (await shop.findAnswer(key)) ??
      (await shop.placeOrder({ ...(await readOrderRequest(context)), ...key }))
    return context.json(order, 201)
  })

  api.get('/orders/:id', (context) => {
    const { id: customerId } = customerOf(context)
    const id = context.req.param('id')
    const order = shop.findOrder(customerId, id === 'latest' ? undefined : id)
    if (order) return context.json(order)
    throw new ShopError(
      'not_found',
      id === 'latest' ? 'You have not ordered anything yet.' : `You have no order ${id}.`,
    )
  })

  api.post('/orders/:id/cancellation', (context) => {
    const { id: customerId } = customerOf(context)
    return context.json(shop.cancelOrder(customerId, context.req.param('id')))
  })

  api.all('*', () => {
    throw new ShopError('not_found', 'The shop has nothing at this address.')
  })

  return api
}

function customerOf(context: Context): Customer {
  const customer = findCustomer(context.req.header(DEMO_USER_HEADER) ?? defaultCustomerId)
  if (customer) return customer
  throw new ShopError('unknown_customer', 'The shop does not know this customer.')
}

async function readOrderRequest({ req }: Context): Promise<z.infer<typeof orderRequestSchema>> {
  const body: unknown = await req.json().catch(() => undefined)
  const { data } = orderRequestSchema.safeParse(body)
  if (data) return data
  throw new ShopError('invalid_request', 'The shop cannot read this order.')
}
