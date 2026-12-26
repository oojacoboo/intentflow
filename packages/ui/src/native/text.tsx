import { Children, createContext, type ReactNode, useContext } from 'react'
import { Text as NativeText } from 'react-native'
import type { Color, TextProps } from '../types.ts'
import { textVariants } from '../variants.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { useBox } from './layout.ts'
import { useToStyle } from './use-to-style.ts'

/** The color that text inside a Button or a Link takes from it */
export const TextColorContext = createContext<Color | undefined>(undefined)

/** Whether an element is inside other text, where React Native draws it inline */
export const InsideTextContext = createContext(false)

export function Text(props: TextProps) {
  const { variant = 'body', numberOfLines, accessibilityRole, children } = props
  const color = useContext(TextColorContext) ?? '$text'
  const style = useToStyle()({ color }, { fontFamily: '$body' }, textVariants[variant], props)
  const isHeading = variant === 'heading'
  const box = useBox()
  const accessibility = useNativeAccessibility({
    ...props,
    accessibilityRole: accessibilityRole ?? (isHeading ? 'header' : undefined),
  })
  return (
    <NativeText
      {...accessibility}
      numberOfLines={numberOfLines}
      style={[box, style, { lineHeight: lineHeight(style.fontSize, isHeading ? 1.25 : 1.5) }]}
    >
      <InsideTextContext value>{children}</InsideTextContext>
    </NativeText>
  )
}

export function lineHeight(fontSize: number | undefined, ratio: number): number | undefined {
  return fontSize === undefined ? undefined : Math.round(fontSize * ratio)
}

/**
 * Children for a View, with the text among them inside a `Text`
 *
 * React Native throws on text that is directly in a View, which a component written for the web may
 * well have. Text that a fragment or another component returns bare is out of reach.
 */
export function drawChildren(children: ReactNode, textProps?: TextProps): ReactNode[] {
  const drawn: ReactNode[] = []
  let text = ''
  const flush = () => {
    // Between elements a browser draws no white space either
    if (text.trim() !== '') {
      drawn.push(
        <Text key={`text-${drawn.length}`} {...textProps}>
          {text}
        </Text>,
      )
    }
    text = ''
  }
  for (const child of Children.toArray(children)) {
    if (typeof child === 'string' || typeof child === 'number' || typeof child === 'bigint') {
      text += String(child)
    } else {
      flush()
      drawn.push(child)
    }
  }
  flush()
  return drawn
}
