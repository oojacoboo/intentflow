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

/** Words that fit many payment methods, so they do not say which one is meant */
const vagueWords = new Set('a an the my one card ending in with by pay please'.split(' '))

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu))

/**
 * The payment method that a customer means, by its id or by their words for it
 *
 * None when two fit equally well, or when they say a number that the best one does not have: they are told
 * that it was not found, which is better than the wrong one.
 */
export function findPaymentMethod(
  paymentMethods: readonly PaymentMethod[],
  said: string,
): PaymentMethod | undefined {
  const withId = paymentMethods.find(({ id }) => id === said)
  if (withId) return withId
  const telling = [...wordsOf(said)].filter((word) => !vagueWords.has(word))
  const matches = paymentMethods.map((method) => {
    const words = wordsOf(`${method.label} ${method.id}`)
    const missing = telling.filter((word) => !words.has(word))
    return {
      method,
      shared: telling.length - missing.length,
      lacksNumber: missing.some((word) => /\p{N}/u.test(word)),
    }
  })
  const most = Math.max(...matches.map(({ shared }) => shared))
  const [best, ...equals] = matches.filter(({ shared }) => shared === most)
  if (!best || most === 0 || equals.length > 0 || best.lacksNumber) return undefined
  return best.method
}

export const customerSchema = z.object({
  id: z.string(),
  firstName: z.string(),
  paymentMethods: z.array(paymentMethodSchema),
  /** What they order most often; empty for somebody who has no habit yet */
  usualOrder: z.array(itemChoiceSchema),
})
export type Customer = z.infer<typeof customerSchema>
