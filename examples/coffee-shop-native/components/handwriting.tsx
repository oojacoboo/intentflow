import { Text } from 'react-native'
import { colors, handwrittenFont } from './design.ts'
import { useLayout } from './layout.ts'

export interface HandwritingProps {
  children: string | number
  size: number
  /** In degrees */
  tilt?: number
  color?: string
}

/** The letters close up when they are smaller */
const smallestSize = 28
/** What the font keeps free above and below its letters, as a part of the size */
const spareRoom = 0.17

/** What a hand wrote: names, numbers, the total */
export function Handwriting({
  children,
  size,
  tilt = 0,
  color = colors.markerBlack,
}: HandwritingProps) {
  const fontSize = Math.max(smallestSize, size) * useLayout().scale
  return (
    <Text
      // The scale is in the size, as in that of the box around it
      allowFontScaling={false}
      style={{
        color,
        fontFamily: handwrittenFont,
        fontSize,
        includeFontPadding: false,
        // A smaller line height would cut off the letters on iOS
        marginVertical: -spareRoom * fontSize,
        transform: [{ rotate: `${tilt}deg` }],
      }}
    >
      {children}
    </Text>
  )
}

/** The tilt of what is written on one line of a list, so that lines below each other differ */
export const tiltOfLine = (position: number) => (position % 2 === 0 ? -5 : 4)
