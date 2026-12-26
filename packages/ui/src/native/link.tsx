import { useContext } from 'react'
import { Linking, Text as NativeText } from 'react-native'
import type { LinkProps } from '../types.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { useBox } from './layout.ts'
import { InsideTextContext, lineHeight, TextColorContext } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

/** Opens its address in the app the system has for it, whatever the `target` */
export function Link(props: LinkProps) {
  const { href, color = '$primary', children, accessibilityRole = 'link' } = props
  const isInsideText = useContext(InsideTextContext)
  // Inside other text a link has that text's size and font, as on the web
  const ownText = isInsideText ? {} : ({ fontSize: '$4', fontFamily: '$body' } as const)
  const style = useToStyle()(ownText, { color }, props)
  const box = useBox()
  const accessibility = useNativeAccessibility({ ...props, accessibilityRole })
  return (
    <NativeText
      {...accessibility}
      onPress={() => void Linking.openURL(href)}
      style={[
        box,
        { textDecorationLine: 'underline' },
        style,
        { lineHeight: lineHeight(style.fontSize, 1.5) },
      ]}
    >
      <TextColorContext value={color}>
        <InsideTextContext value>{children}</InsideTextContext>
      </TextColorContext>
    </NativeText>
  )
}
