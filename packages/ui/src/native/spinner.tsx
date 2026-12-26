import { ActivityIndicator } from 'react-native'
import type { SpinnerProps } from '../types.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { useToStyle } from './use-to-style.ts'

export function Spinner(props: SpinnerProps) {
  const {
    size = 'small',
    color = '$primary',
    accessibilityLabel = 'Loading',
    accessibilityRole = 'progressbar',
  } = props
  const toStyle = useToStyle()
  const accessibility = useNativeAccessibility({
    ...props,
    accessibilityLabel,
    accessibilityRole,
  })
  return (
    <ActivityIndicator {...accessibility} accessible size={size} color={toStyle({ color }).color} />
  )
}
