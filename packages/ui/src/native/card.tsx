import { View } from 'react-native'
import type { CardProps } from '../types.ts'
import { cardBase, cardVariants } from '../variants.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { InsideRowContext, useBox } from './layout.ts'
import { drawChildren } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

export function Card(props: CardProps) {
  const { variant = 'default', children } = props
  const toStyle = useToStyle()
  const box = useBox()
  const accessibility = useNativeAccessibility(props)
  return (
    <View {...accessibility} style={[box, toStyle(cardBase, cardVariants[variant], props)]}>
      <InsideRowContext value={false}>{drawChildren(children)}</InsideRowContext>
    </View>
  )
}
