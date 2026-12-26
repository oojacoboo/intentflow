import { Children, type ReactNode, type Ref } from 'react'
import { View, type HostInstance, type ViewStyle } from 'react-native'
import { colors, corner } from './design.ts'
import { useLayout } from './layout.ts'
import { OnBlueContext, Print } from './print.tsx'

export interface CardProps {
  /** Of the title, for a screen reader to move to */
  titleRef?: Ref<HostInstance>
  title: string
  /** What the shop printed under the title, on the blue */
  printed?: ReactNode
  /** Between what is printed */
  printedGap?: number
  /** What is on the white paper below; without it the card is all blue */
  children?: ReactNode
}

/** A solid printed block with the title, and white paper under it */
export function Card({ titleRef, title, printed, printedGap = 20, children }: CardProps) {
  const { place, isNarrow, isTight, isStacked } = useLayout()
  const paddingHorizontal = isNarrow ? 16 : 24
  const isInline = place === 'inline'
  const isSheet = place === 'sheet'
  const isSmall = isSheet || (place === 'modal' && isTight)
  return (
    // Blue all the way down: it is the edge under the paper, whose own corners stay straight
    <View
      style={{
        backgroundColor: colors.printBlue,
        borderRadius: isInline ? corner : 0,
        paddingBottom: isSheet ? 0 : 6,
      }}
    >
      <OnBlueContext value>
        <View
          style={{
            gap: printedGap,
            paddingTop: isSheet ? 18 : isNarrow && isInline ? 20 : 24,
            paddingBottom: isNarrow ? 20 : 24,
            paddingHorizontal,
          }}
        >
          <Print
            ref={titleRef}
            accessibilityRole="header"
            size={isStacked ? 30 : isSmall ? 32 : 40}
            weight={900}
            leading={1.05}
            tracking={-0.03}
            // Beside the Close button of an overlay
            style={{ paddingRight: isInline ? 0 : 44 }}
          >
            {title}
          </Print>
          {printed}
        </View>
      </OnBlueContext>
      {Children.toArray(children).length > 0 && (
        <OnBlueContext value={false}>
          <View
            style={{
              gap: 20,
              paddingTop: 20,
              paddingBottom: 28,
              paddingHorizontal,
              backgroundColor: colors.cupWhite,
            }}
          >
            {children}
          </View>
        </OnBlueContext>
      )}
    </View>
  )
}

export interface WhiteBoxProps {
  style?: ViewStyle
  /** What a screen reader says instead of the number in it */
  accessibilityLabel?: string
  children: ReactNode
}

/** What the print leaves white for the hand */
export function WhiteBox({ style, accessibilityLabel, children }: WhiteBoxProps) {
  return (
    <View
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
      style={[
        {
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: colors.cupWhite,
          borderRadius: corner,
        },
        style,
      ]}
    >
      {children}
    </View>
  )
}

export interface CardActionsProps {
  /** Two buttons of the same weight, where there is room */
  sideBySide?: boolean
  children: ReactNode
}

/** The buttons at the end of a card */
export function CardActions({ sideBySide = false, children }: CardActionsProps) {
  const { scale } = useLayout()
  if (!sideBySide) return <View style={{ gap: 8 }}>{children}</View>
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
      {Children.map(children, (button, position) =>
        // "Cancel Order" has a box beside it, so the second is wider
        button ? (
          <View
            style={
              position === 0
                ? { flexGrow: 3, flexShrink: 1, flexBasis: 128 * scale }
                : { flexGrow: 7, flexShrink: 1, flexBasis: 164 * scale }
            }
          >
            {button}
          </View>
        ) : null,
      )}
    </View>
  )
}
