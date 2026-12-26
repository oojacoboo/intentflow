import { createContext, useContext, type Ref } from 'react'
import { Text, type HostInstance, type TextProps, type TextStyle } from 'react-native'
import { colors, largestScale, largeText, printedFonts, type Weight } from './design.ts'

/** Whether something is on a solid blue block, where the words are white */
export const OnBlueContext = createContext(false)

/** The ink of the words here */
export const useInk = () => (useContext(OnBlueContext) ? colors.cupWhite : colors.printBlue)

export interface PrintProps extends TextProps {
  ref?: Ref<HostInstance>
  size?: number
  weight?: Weight
  /** Of a line, as a part of the size */
  leading?: number
  /** Space between the letters, as a part of the size */
  tracking?: number
  color?: string
  style?: TextStyle
}

/** What the shop prints: Libre Franklin, white on blue and blue on white */
export function Print({
  size = 16,
  weight = 500,
  leading = 1.5,
  tracking = 0,
  color,
  style,
  ...props
}: PrintProps) {
  const ink = useInk()
  return (
    <Text
      maxFontSizeMultiplier={size >= largeText ? largestScale : undefined}
      {...props}
      style={[
        {
          color: color ?? ink,
          fontFamily: printedFonts[weight],
          fontSize: size,
          lineHeight: Math.round(size * leading),
          letterSpacing: size * tracking,
          includeFontPadding: false,
        },
        style,
      ]}
    />
  )
}
