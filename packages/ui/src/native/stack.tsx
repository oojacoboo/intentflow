import { View } from 'react-native'
import type { StackProps } from '../types.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { InsideRowContext, useBox } from './layout.ts'
import { drawChildren } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

export function Stack({ direction = 'column', children, ...props }: StackProps) {
  const toStyle = useToStyle()
  const box = useBox()
  const accessibility = useNativeAccessibility({ ...props, children })
  return (
    <View {...accessibility} style={[box, { flexDirection: direction }, toStyle(props)]}>
      <InsideRowContext value={direction === 'row'}>{drawChildren(children)}</InsideRowContext>
    </View>
  )
}

export function XStack(props: Omit<StackProps, 'direction'>) {
  return <Stack {...props} direction="row" />
}

export function YStack(props: Omit<StackProps, 'direction'>) {
  return <Stack {...props} direction="column" />
}
