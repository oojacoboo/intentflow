import type { ExtraId } from '@intentflow/coffee-shop/shop/menu.ts'
import { Pressable, View } from 'react-native'
import { colors, corner, printedLine } from './design.ts'
import { useLayout } from './layout.ts'
import { PrintedBox } from './marks.tsx'
import { OnBlueContext, Print } from './print.tsx'
import { isSecondPress } from './second-press.ts'

export interface ExtraOption {
  id: ExtraId
  label: string
  /** Printed below the label, "+$0.75"; only where it costs something */
  note?: string
  /** What a screen reader says instead of both, "Oat Milk, $0.75 more" */
  accessibilityLabel: string
}

export interface ExtraOptionsProps {
  /** What they go into, for a screen reader */
  label: string
  options: readonly ExtraOption[]
  selectedIds: readonly ExtraId[]
  disabled?: boolean
  /** Which line it belongs to, so that no two hand-drawn marks are the same */
  position: number
  onToggle: (id: ExtraId) => void
}

/** What can go into a drink, each with a printed box that the hand checks */
export function ExtraOptions({
  label,
  options,
  selectedIds,
  disabled = false,
  position,
  onToggle,
}: ExtraOptionsProps) {
  const { isTight } = useLayout()
  const columns = isTight ? 1 : 2
  const rows = Array.from({ length: Math.ceil(options.length / columns) }, (_, row) =>
    options.slice(row * columns, (row + 1) * columns),
  )
  return (
    <OnBlueContext value={false}>
      <View
        accessibilityRole="list"
        accessibilityLabel={label}
        style={{
          backgroundColor: disabled ? colors.printBlueTint : colors.cupWhite,
          borderRadius: corner,
          overflow: 'hidden',
        }}
      >
        {rows.map((row, rowIndex) => (
          <View
            key={row[0]?.id}
            style={{
              flexDirection: 'row',
              borderTopWidth: rowIndex === 0 ? 0 : printedLine,
              borderTopColor: colors.printBlueLine,
            }}
          >
            {row.map((option, column) => (
              <Option
                key={option.id}
                option={option}
                isSelected={selectedIds.includes(option.id)}
                isFirst={column === 0}
                disabled={disabled}
                variant={position + rowIndex * columns + column}
                onPress={() => onToggle(option.id)}
              />
            ))}
          </View>
        ))}
      </View>
    </OnBlueContext>
  )
}

interface OptionProps {
  option: ExtraOption
  isSelected: boolean
  /** In its row */
  isFirst: boolean
  disabled: boolean
  /** Which of the hand's check marks it gets */
  variant: number
  onPress: () => void
}

function Option({ option, isSelected, isFirst, disabled, variant, onPress }: OptionProps) {
  const { label, note, accessibilityLabel } = option
  const ink = disabled ? colors.printBlueFaded : undefined
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: isSelected, disabled }}
      disabled={disabled}
      onPress={(event) => {
        if (!isSecondPress(event, accessibilityLabel)) onPress()
      }}
      style={({ pressed }) => ({
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minHeight: 48,
        paddingVertical: 6,
        paddingHorizontal: 8,
        borderLeftWidth: isFirst ? 0 : printedLine,
        borderLeftColor: colors.printBlueLine,
        backgroundColor: pressed ? colors.printBlueTint : 'transparent',
      })}
    >
      <PrintedBox
        mark={isSelected ? 'check' : undefined}
        variant={variant}
        width={28}
        height={31}
      />
      <View style={{ flex: 1 }}>
        <Print size={15} weight={700} leading={1.3} color={ink}>
          {label}
        </Print>
        {note && (
          <Print
            size={14}
            weight={600}
            leading={1.3}
            color={ink}
            style={{ fontVariant: ['tabular-nums'] }}
          >
            {note}
          </Print>
        )}
      </View>
    </Pressable>
  )
}
