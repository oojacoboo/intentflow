import { Handwriting } from './handwriting.tsx'
import { DoubleUnderline } from './marks.tsx'

/** What an order comes to, written by hand and underlined twice */
export function Total({ amount }: { amount: string }) {
  return (
    <div className="total">
      <span className="total-label">Total</span>
      <div className="total-amount" aria-live="polite">
        <Handwriting>{amount}</Handwriting>
        <DoubleUnderline />
      </div>
    </div>
  )
}
