import type { ReactNode } from 'react'
import { MenuItemText, type MenuItemTextProps } from './menu-items.tsx'
import { QuantityBox, QuantityStepper } from './quantity.tsx'

export interface ItemChoiceProps extends MenuItemTextProps {
  name: string
  quantity: number
  maximumQuantity: number
  disabled?: boolean
  onQuantityChange: (quantity: number) => void
  /** Below the item, such as the sizes to choose from */
  children?: ReactNode
}

/** One item of the menu before it is taken, on a printed block, with the quantity in its white box */
export function ItemChoice({
  name,
  description,
  price,
  quantity,
  maximumQuantity,
  disabled,
  onQuantityChange,
  children,
}: ItemChoiceProps) {
  return (
    <div className="item-choice">
      {/* The odd positions lean to the right, as on the menu board */}
      <QuantityBox name={name} quantity={quantity} position={1} />
      <div className="item-choice-text">
        <div>
          {/* Takes focus, to be read out when the item comes in the place of the list */}
          <h3 className="item-choice-name" tabIndex={-1}>
            {name}
          </h3>
          <MenuItemText description={description} price={price} />
        </div>
        <QuantityStepper
          name={name}
          quantity={quantity}
          maximum={maximumQuantity}
          disabled={disabled}
          onChange={onQuantityChange}
        />
      </div>
      {children}
    </div>
  )
}

export interface ItemChoicePartProps {
  title: string
  children: ReactNode
}

/** What else there is to choose about the item, with its name printed above it */
export function ItemChoicePart({ title, children }: ItemChoicePartProps) {
  return (
    <div className="item-choice-part">
      {/* For the eyes; the choices in it have a name of their own */}
      <span aria-hidden="true">{title}</span>
      {children}
    </div>
  )
}
