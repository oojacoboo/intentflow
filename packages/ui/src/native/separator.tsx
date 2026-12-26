import { View } from 'react-native'
import type { SeparatorProps } from '../types.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { useToStyle } from './use-to-style.ts'

export function Separator(props: SeparatorProps) {
  const toStyle = useToStyle()
  const accessibility = useNativeAccessibility(props)
  return (
    <View
      {...accessibility}
      role={props.accessibilityRole ? undefined : 'separator'}
      style={[{ width: '100%', height: 1 }, toStyle({ backgroundColor: '$border' }, props)]}
    />
  )
}
