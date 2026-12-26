import * as z from 'zod'
import { itemChoiceSchema } from './order.ts'

/** Header that picks another demo customer. A real application has a cookie or a token instead */
export const DEMO_USER_HEADER = 'x-demo-user'

export const paymentMethodSchema = z.object({
  id: z.string(),
  label: z.string(),
  note: z.string().optional(),
})
export type PaymentMethod = z.infer<typeof paymentMethodSchema>

export const customerSchema = z.object({
  id: z.string(),
  firstName: z.string(),
  paymentMethods: z.array(paymentMethodSchema),
  /** What they order most often; empty for somebody who has no habit yet */
  usualOrder: z.array(itemChoiceSchema),
})
export type Customer = z.infer<typeof customerSchema>
