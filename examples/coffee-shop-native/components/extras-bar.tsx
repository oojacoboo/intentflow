import type { ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { colors, corner, printedLine } from './design.ts'
import { Handwriting } from './handwriting.tsx'
import { useLayout } from './layout.ts'
import { Sign } from './marks.tsx'
import { OnBlueContext, Print } from './print.tsx'
import { isSecondPress } from './second-press.ts'

export interface ExtrasBarProps {
  /** The drink that the extras go into */
  name: string
  /** What is in it, by name */
  chosen: readonly string[]
  isOpen: boolean
  disabled?: boolean
  onPress: () => void
  /** The extras to choose from, which join the bar when it is open */
  children: ReactNode
}

/** What goes into a drink of an order: printed "Extras", with the chosen ones written beside it */
export function ExtrasBar({
  name,
  chosen,
  isOpen,
  disabled = false,
  onPress,
  children,
}: ExtrasBarProps) {
  const { isStacked } = useLayout()
  const ink = disabled ? colors.printBlueFaded : colors.printBlue
  const written = chosen.length > 0 && (
    <Handwriting size={28} tilt={-1.5}>
      {chosen.join(', ')}
    </Handwriting>
  )
  return (
    <OnBlueContext value={false}>
      <View style={{ backgroundColor: colors.cupWhite, borderRadius: corner, overflow: 'hidden' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name} Extras: ${chosen.join(', ') || 'None'}`}
          accessibilityState={{ expanded: isOpen, disabled }}
          disabled={disabled}
          onPress={(event) => {
            if (!isSecondPress(event)) onPress()
          }}
          style={({ pressed }) => ({
            minHeight: 48,
            justifyContent: 'center',
            paddingVertical: 8,
            paddingHorizontal: 12,
            backgroundColor: pressed || disabled ? colors.printBlueTint : 'transparent',
          })}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Print
              weight={700}
              leading={1.3}
              color={ink}
              style={isStacked ? { flex: 1 } : undefined}
            >
              Extras
            </Print>
            {!isStacked && <View style={{ flex: 1 }}>{written}</View>}
            <Sign sign={isOpen ? 'minus' : 'plus'} color={ink} />
          </View>
          {/* Large text on a phone leaves no room beside the word */}
          {isStacked && written}
        </Pressable>
        {isOpen && (
          <View style={{ borderTopWidth: printedLine, borderTopColor: colors.printBlueLine }}>
            {children}
          </View>
        )}
      </View>
    </OnBlueContext>
  )
}
