import { Pressable, View } from 'react-native'
import { useAnnouncement } from './accessibility.ts'
import { WhiteBox } from './card.tsx'
import { colors, corner, printedLine } from './design.ts'
import { Handwriting, tiltOfLine } from './handwriting.tsx'
import { useLayout } from './layout.ts'
import { Sign } from './marks.tsx'
import { isSecondPress } from './second-press.ts'

export interface QuantityBoxProps {
  /** What there is so much of, for a screen reader */
  name: string
  quantity: number
  /** Position of the box among others, so that numbers below each other are written differently */
  position: number
}

/** How many of an item, written by hand in the white box. A change is read out */
export function QuantityBox({ name, quantity, position }: QuantityBoxProps) {
  const { scale, isTight, isStacked } = useLayout()
  const letters = String(quantity).length
  const text = `${quantity} of ${name}`
  useAnnouncement(text)
  return (
    <WhiteBox
      accessibilityLabel={text}
      style={{ width: isStacked ? '100%' : (isTight ? 60 : 72) * scale }}
    >
      {/* The two digits of a ten have to fit too */}
      <Handwriting size={(isTight ? 88 : 104) - letters * 16} tilt={tiltOfLine(position)}>
        {quantity}
      </Handwriting>
    </WhiteBox>
  )
}

export interface QuantityStepperProps {
  /** What the buttons change the quantity of, for a screen reader */
  name: string
  quantity: number
  maximum: number
  disabled?: boolean
  onChange: (quantity: number) => void
}

/** One fewer and one more, on a printed block */
export function QuantityStepper({
  name,
  quantity,
  maximum,
  disabled = false,
  onChange,
}: QuantityStepperProps) {
  return (
    <View
      style={{
        flexDirection: 'row',
        borderWidth: printedLine,
        borderColor: colors.cupWhite,
        borderRadius: corner,
        overflow: 'hidden',
      }}
    >
      <Step
        sign="minus"
        label={`One Fewer ${name}`}
        disabled={disabled || quantity <= 1}
        onPress={() => onChange(quantity - 1)}
      />
      <View style={{ width: printedLine, backgroundColor: colors.cupWhite }} />
      <Step
        sign="plus"
        label={`One More ${name}`}
        disabled={disabled || quantity >= maximum}
        onPress={() => onChange(quantity + 1)}
      />
    </View>
  )
}

interface StepProps {
  sign: 'plus' | 'minus'
  label: string
  disabled: boolean
  onPress: () => void
}

function Step({ sign, label, disabled, onPress }: StepProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={(event) => {
        if (!isSecondPress(event, label)) onPress()
      }}
      style={({ pressed }) => ({
        width: 48,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: disabled
          ? colors.printBluePressed
          : pressed
            ? colors.whiteVeil
            : 'transparent',
      })}
    >
      <Sign sign={sign} color={disabled ? colors.printBlueOff : colors.cupWhite} />
    </Pressable>
  )
}
