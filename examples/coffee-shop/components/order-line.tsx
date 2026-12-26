import type { ReactNode } from 'react'
import { QuantityBox, QuantityStepper } from './quantity.tsx'
import { isSecondPress } from './second-press.ts'

/** The lines of an order that can still be changed, on a printed block */
export function OrderLineList({ children }: { children: ReactNode }) {
  return (
    <ul className="order-lines" aria-label="Items">
      {children}
    </ul>
  )
}

export interface OrderLineProps {
  name: string
  /** As text, "$9.50" */
  amount: string
  quantity: number
  maximumQuantity: number
  position: number
  disabled?: boolean
  onQuantityChange: (quantity: number) => void
  onRemove: () => void
  /** Below the line, such as the sizes to choose from */
  children?: ReactNode
}

/** One line of an order that can still be changed, with the quantity written in its white box */
export function OrderLine({
  name,
  amount,
  quantity,
  maximumQuantity,
  position,
  disabled = false,
  onQuantityChange,
  onRemove,
  children,
}: OrderLineProps) {
  return (
    <li className="order-line">
      <QuantityBox name={name} quantity={quantity} position={position} />
      <div className="order-line-text">
        <div>
          <span className="order-line-name">{name}</span>
          <span className="order-line-amount">{amount}</span>
        </div>
        <div className="order-line-controls">
          <QuantityStepper
            name={name}
            quantity={quantity}
            maximum={maximumQuantity}
            disabled={disabled}
            onChange={onQuantityChange}
          />
          <button
            type="button"
            className="order-line-remove"
            aria-label={`Remove ${name}`}
            disabled={disabled}
            onClick={(event) => {
              // The next line is under the pointer by then
              if (!isSecondPress(event)) onRemove()
            }}
          >
            Remove
          </button>
        </div>
      </div>
      {children}
    </li>
  )
}
