import type { ReactNode, Ref } from 'react'
import { View, type HostInstance } from 'react-native'
import { useLayout } from './layout.ts'
import { MenuItemText, type MenuItemTextProps } from './menu-items.tsx'
import { Print } from './print.tsx'
import { QuantityBox, QuantityStepper } from './quantity.tsx'

export interface ItemChoiceProps extends MenuItemTextProps {
  /** Of the name, for a screen reader to move to when the item comes in the place of the list */
  nameRef: Ref<HostInstance>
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
  nameRef,
  name,
  description,
  price,
  quantity,
  maximumQuantity,
  disabled,
  onQuantityChange,
  children,
}: ItemChoiceProps) {
  const { isTight, isStacked } = useLayout()
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: isStacked ? 'column' : 'row', gap: isTight ? 12 : 16 }}>
        {/* The odd positions lean to the right, as on the menu board */}
        <QuantityBox name={name} quantity={quantity} position={1} />
        <View style={{ flexShrink: 1, flexGrow: 1, alignItems: 'flex-start', gap: 10 }}>
          <View>
            <Print
              ref={nameRef}
              accessibilityRole="header"
              size={isTight ? 24 : 28}
              weight={900}
              leading={1.2}
              tracking={-0.02}
            >
              {name}
            </Print>
            <MenuItemText description={description} price={price} />
          </View>
          <QuantityStepper
            name={name}
            quantity={quantity}
            maximum={maximumQuantity}
            disabled={disabled}
            onChange={onQuantityChange}
          />
        </View>
      </View>
      {children}
    </View>
  )
}

export interface ItemChoicePartProps {
  title: string
  children: ReactNode
}

/** What else there is to choose about the item, with its name printed above it */
export const ItemChoicePart = ({ title, children }: ItemChoicePartProps) => (
  <View style={{ gap: 8 }}>
    <Print size={14} weight={700} leading={1.3}>
      {title}
    </Print>
    {children}
  </View>
)
