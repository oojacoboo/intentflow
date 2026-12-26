import { View } from 'react-native'
import { Button } from './button.tsx'
import { colors, printedLine } from './design.ts'
import { useLayout } from './layout.ts'
import { Print } from './print.tsx'

export interface MenuItemTextProps {
  description: string
  /** As text, "$4.25 to $5.25" */
  price?: string
}

/** What an item is and costs, on white paper or on a printed block */
export function MenuItemText({ description, price }: MenuItemTextProps) {
  return (
    <>
      <Print size={15} leading={1.4}>
        {description}
      </Print>
      {price && (
        <Print
          size={15}
          weight={700}
          leading={1.4}
          style={{ marginTop: 4, fontVariant: ['tabular-nums'] }}
        >
          {price}
        </Print>
      )}
    </>
  )
}

export interface MenuItemsProps<Id extends string> {
  items: readonly (MenuItemTextProps & { id: Id; name: string })[]
  onChoose: (id: Id) => void
}

/** A part of the printed menu, with a button to choose each item */
export function MenuItems<Id extends string>({ items, onChoose }: MenuItemsProps<Id>) {
  const { isTight, isStacked } = useLayout()
  return (
    <View accessibilityRole="list" style={{ marginTop: -14 }}>
      {items.map(({ id, name, description, price }, position) => (
        <View
          key={id}
          style={{
            flexDirection: isStacked ? 'column' : 'row',
            alignItems: isStacked ? 'stretch' : 'center',
            gap: isTight ? 12 : 16,
            paddingVertical: 14,
            borderTopWidth: position === 0 ? 0 : printedLine,
            borderTopColor: colors.printBlue,
          }}
        >
          <View style={isStacked ? undefined : { flex: 1 }}>
            <Print
              accessibilityRole="header"
              size={20}
              weight={900}
              leading={1.3}
              tracking={-0.015}
            >
              {name}
            </Print>
            <MenuItemText description={description} price={price} />
          </View>
          <Button
            variant="secondary"
            accessibilityLabel={`Choose ${name}`}
            onPress={() => onChoose(id)}
          >
            Choose
          </Button>
        </View>
      ))}
    </View>
  )
}
