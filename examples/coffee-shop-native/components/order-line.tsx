import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { colors, printedLine } from './design.ts'
import { useLayout } from './layout.ts'
import { Print } from './print.tsx'
import { QuantityBox, QuantityStepper } from './quantity.tsx'
import { isSecondPress } from './second-press.ts'

/** The lines of an order that can still be changed, on a printed block */
export const OrderLineList = ({ children }: { children: ReactNode }) => (
  <View accessibilityRole="list" style={{ marginTop: -20 }}>
    {children}
  </View>
)

export interface OrderLineProps {
  name: string
  /** As text, "$9.50" */
  amount: string
  quantity: number
  maximumQuantity: number
  position: number
  isLast: boolean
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
  isLast,
  disabled = false,
  onQuantityChange,
  onRemove,
  children,
}: OrderLineProps) {
  const { isNarrow, isTight, isStacked } = useLayout()
  const between = {
    flexDirection: 'row',
    flexWrap: isStacked ? 'wrap' : 'nowrap',
    justifyContent: 'space-between',
    gap: isTight ? 8 : 12,
  } as const
  return (
    <View
      style={{
        gap: 12,
        paddingTop: 20,
        paddingBottom: isLast ? 0 : 20,
        borderTopWidth: position === 0 ? 0 : printedLine,
        borderTopColor: colors.printBlueLine,
      }}
    >
      <View style={{ flexDirection: isStacked ? 'column' : 'row', gap: isTight ? 12 : 16 }}>
        <QuantityBox name={name} quantity={quantity} position={position} />
        <View style={{ flexShrink: 1, flexGrow: 1, justifyContent: 'space-between', gap: 8 }}>
          <View accessible style={[between, { alignItems: 'baseline' }]}>
            <Print
              size={isTight ? 18 : isNarrow ? 24 : 28}
              weight={900}
              leading={1.25}
              tracking={-0.02}
              style={{ flexShrink: 1 }}
            >
              {name}
            </Print>
            <Print
              size={isTight ? 16 : 20}
              weight={700}
              leading={1.25}
              style={{ fontVariant: ['tabular-nums'] }}
            >
              {amount}
            </Print>
          </View>
          <View style={[between, { alignItems: 'center' }]}>
            <QuantityStepper
              name={name}
              quantity={quantity}
              maximum={maximumQuantity}
              disabled={disabled}
              onChange={onQuantityChange}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${name}`}
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={(event) => {
                // The next line is under the finger by then
                if (!isSecondPress(event)) onRemove()
              }}
              style={{ minHeight: 44, justifyContent: 'center' }}
            >
              <Print
                size={15}
                weight={600}
                color={disabled ? colors.printBlueOff : undefined}
                style={{ textDecorationLine: disabled ? 'none' : 'underline' }}
              >
                Remove
              </Print>
            </Pressable>
          </View>
        </View>
      </View>
      {children}
    </View>
  )
}
