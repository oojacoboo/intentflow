import { useContext, type Ref } from 'react'
import {
  Pressable,
  type GestureResponderEvent,
  type HostInstance,
  type ViewStyle,
} from 'react-native'
import { colors, corner } from './design.ts'
import { ButtonBox, PrintedBox, Sign } from './marks.tsx'
import { OnBlueContext, Print } from './print.tsx'
import { isSecondPress } from './second-press.ts'

/** A ghost takes something away. A link leads somewhere */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'link' | 'destructive'

export interface ButtonProps {
  /** For a screen reader to move to */
  ref?: Ref<HostInstance>
  variant?: ButtonVariant
  /** Printed in front of the words: a plus, or a box for the hand to check once it is pressed */
  icon?: 'box' | 'plus'
  /** While what it does is under way: the hand checks the box, and a press does nothing */
  busy?: boolean
  disabled?: boolean
  accessibilityLabel?: string
  /** What a press does, where the words alone do not say it */
  accessibilityHint?: string
  style?: ViewStyle
  onPress: () => void
  children: string
}

/** The second half of a double tap does nothing, as many of these buttons do something else by then */
export function Button({
  ref,
  variant = 'primary',
  icon,
  busy = false,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  style,
  onPress,
  children,
}: ButtonProps) {
  const isOnBlue = useContext(OnBlueContext)
  const isPrimary = variant === 'primary'
  const isBare = variant === 'ghost' || variant === 'link'
  const ink = inkOf(variant, { isOnBlue, disabled })
  // The box comes in beside the words, which stay on one line in the narrower button of a card
  const isTight = busy && variant === 'secondary'
  const paper = isOnBlue || isBare ? 'transparent' : colors.cupWhite

  function press(event: GestureResponderEvent) {
    if (!isSecondPress(event) && !busy) onPress()
  }

  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled}
      onPress={press}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: isPrimary ? 12 : isTight ? 6 : 8,
          minHeight: isPrimary ? 60 : isBare ? 44 : 48,
          paddingVertical: 6,
          paddingHorizontal: isTight ? 4 : 12,
          borderRadius: corner,
          backgroundColor: paper,
        },
        !isPrimary &&
          !isBare && {
            borderWidth: 2,
            borderColor: ink,
            borderStyle: disabled ? 'dashed' : 'solid',
          },
        isPrimary && { backgroundColor: disabled ? colors.printBlueTint : colors.printBlue },
        pressed && !busy && !isBare && !isPrimary && pressedPaper(isOnBlue),
        isPrimary && !disabled && (pressed || busy) && { backgroundColor: colors.printBluePressed },
        style,
      ]}
    >
      <Icon icon={busy ? 'box' : icon} variant={variant} isDrawing={busy} ink={ink} />
      <Print
        size={isPrimary ? 19 : 16}
        weight={isBare ? 700 : 800}
        leading={1.25}
        color={ink}
        style={{
          flexShrink: 1,
          textAlign: 'center',
          textDecorationLine: isBare && !disabled && !busy ? 'underline' : 'none',
        }}
      >
        {children}
      </Print>
    </Pressable>
  )
}

const pressedPaper = (isOnBlue: boolean): ViewStyle => ({
  backgroundColor: isOnBlue ? colors.whiteVeil : colors.printBlueTint,
})

function inkOf(
  variant: ButtonVariant,
  { isOnBlue, disabled }: { isOnBlue: boolean; disabled: boolean },
): string {
  if (isOnBlue) return disabled ? colors.printBlueOff : colors.cupWhite
  if (disabled) return colors.printBlueFaded
  if (variant === 'primary') return colors.cupWhite
  return variant === 'destructive' ? colors.redPen : colors.printBlue
}

interface IconProps {
  icon?: 'box' | 'plus'
  variant: ButtonVariant
  isDrawing: boolean
  ink: string
}

function Icon({ icon, variant, isDrawing, ink }: IconProps) {
  if (icon === undefined) return null
  if (icon === 'plus') return <Sign sign="plus" color={ink} />
  if (variant === 'primary') return <ButtonBox isDrawing={isDrawing} ink={ink} />
  const isRed = variant === 'destructive'
  return (
    <PrintedBox
      mark={isDrawing ? (isRed ? 'cross' : 'check') : undefined}
      isDrawing={isDrawing}
      variant={1}
      width={isRed ? 25 : 27}
      height={isRed ? 28 : 30}
      ink={isRed ? ink : undefined}
      isDashed={isRed && ink !== colors.redPen}
    />
  )
}
