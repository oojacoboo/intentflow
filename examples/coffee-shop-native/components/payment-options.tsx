import { Pressable, View } from 'react-native'
import { colors, printedLine } from './design.ts'
import { Handwriting } from './handwriting.tsx'
import { PrintedBox } from './marks.tsx'
import { Print } from './print.tsx'

export interface PaymentOption {
  id: string
  label: string
  note?: string
}

export interface PaymentOptionsProps {
  options: readonly PaymentOption[]
  selectedId: string | null
  /** The one that was just refused */
  declinedId?: string | null
  disabled?: boolean
  onSelect: (id: string) => void
}

/** The ways to pay, each with a printed box that the hand checks */
export function PaymentOptions({
  options,
  selectedId,
  declinedId = null,
  disabled = false,
  onSelect,
}: PaymentOptionsProps) {
  return (
    <View accessibilityRole="radiogroup">
      <Print
        accessibilityRole="header"
        size={20}
        weight={900}
        leading={1.4}
        tracking={-0.01}
        style={{ paddingBottom: 8 }}
      >
        Pay With
      </Print>
      {options.map(({ id, label, note }, position) => {
        const isDeclined = id === declinedId
        return (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityLabel={label}
            // The remark says more about the option and is not part of its name
            accessibilityHint={isDeclined ? 'Declined' : note}
            accessibilityState={{ checked: id === selectedId, disabled }}
            disabled={disabled}
            onPress={() => onSelect(id)}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'flex-start',
              gap: 12,
              minHeight: 52,
              paddingBottom: 6,
              borderTopWidth: printedLine,
              borderTopColor: colors.printBlue,
              backgroundColor: pressed ? colors.printBlueTint : 'transparent',
            })}
          >
            <PrintedBox mark={id === selectedId ? 'check' : undefined} variant={position} />
            <View style={{ flex: 1, alignItems: 'flex-start', paddingTop: 12 }}>
              <Print size={17} weight={700} color={disabled ? colors.printBlueFaded : undefined}>
                {label}
              </Print>
              {isDeclined ? (
                <Handwriting size={32} color={colors.redPen}>
                  Declined
                </Handwriting>
              ) : (
                note && (
                  <Print size={14} leading={1.43} color={colors.printBlueFaded}>
                    {note}
                  </Print>
                )
              )}
            </View>
          </Pressable>
        )
      })}
    </View>
  )
}
