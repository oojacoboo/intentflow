import { Fragment } from 'react'
import { Pressable, View } from 'react-native'
import { colors, corner, printedLine } from './design.ts'
import { useLayout } from './layout.ts'
import { Ring } from './marks.tsx'
import { OnBlueContext, Print } from './print.tsx'
import { isSecondPress } from './second-press.ts'

export interface Option<Id extends string> {
  id: Id
  label: string
  /** Printed below the label, such as a price */
  note?: string
  /**
   * What a screen reader says instead of both, such as "Large Latte"
   *
   * It has to say what is chosen too, as iOS does not read out the name of a group.
   */
  accessibilityLabel: string
}

export interface OptionStripProps<Id extends string> {
  options: readonly Option<Id>[]
  selectedId: Id
  disabled?: boolean
  /** Position of the strip among others, so that rings below each other differ */
  position?: number
  onSelect: (id: Id) => void
}

/** A printed strip of options, with a ring drawn round the chosen one */
export function OptionStrip<Id extends string>({
  options,
  selectedId,
  disabled = false,
  position = 0,
  onSelect,
}: OptionStripProps<Id>) {
  const { isTight, isStacked } = useLayout()
  return (
    <OnBlueContext value={false}>
      <View
        style={{
          flexDirection: isStacked ? 'column' : 'row',
          backgroundColor: disabled ? colors.printBlueTint : colors.cupWhite,
          borderRadius: corner,
          overflow: 'hidden',
        }}
      >
        {options.map(({ id, label, note, accessibilityLabel }, index) => (
          <Fragment key={id}>
            {index > 0 && (
              <View
                style={{
                  [isStacked ? 'height' : 'width']: printedLine,
                  backgroundColor: colors.printBlue,
                }}
              />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={accessibilityLabel}
              accessibilityState={{ selected: id === selectedId, disabled }}
              disabled={disabled}
              onPress={(event) => {
                if (!isSecondPress(event, accessibilityLabel)) onSelect(id)
              }}
              style={({ pressed }) => ({
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: isStacked ? 'auto' : 0,
                minHeight: note ? 64 : 48,
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 6,
                paddingHorizontal: 4,
                backgroundColor: pressed ? colors.printBlueTint : 'transparent',
              })}
            >
              <Print
                size={isTight ? 15 : 16}
                weight={700}
                leading={1.3}
                color={disabled ? colors.printBlueFaded : undefined}
                style={{ textAlign: 'center' }}
              >
                {label}
              </Print>
              {note && (
                <Print
                  size={14}
                  weight={600}
                  leading={1.3}
                  color={disabled ? colors.printBlueFaded : undefined}
                  style={{ textAlign: 'center', fontVariant: ['tabular-nums'] }}
                >
                  {note}
                </Print>
              )}
              {id === selectedId && (
                <Ring
                  variant={position + index + 2}
                  style={{
                    top: 3,
                    bottom: 3,
                    left: isTight ? 2 : 8,
                    right: isTight ? 2 : 8,
                  }}
                />
              )}
            </Pressable>
          </Fragment>
        ))}
      </View>
    </OnBlueContext>
  )
}
