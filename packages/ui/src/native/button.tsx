import { ActivityIndicator, Pressable, View, type ViewStyle } from 'react-native'
import type { ButtonProps } from '../types.ts'
import { buttonBase, buttonVariants } from '../variants.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { InsideRowContext, useBox } from './layout.ts'
import { drawChildren, TextColorContext } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

const layout: ViewStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'center',
}

export function Button(props: ButtonProps) {
  const {
    variant = 'primary',
    onPress,
    disabled = false,
    loading = false,
    selected,
    children,
    accessibilityRole = 'button',
  } = props
  const toStyle = useToStyle()
  const box = useBox()
  const accessibility = useNativeAccessibility({ ...props, accessibilityRole })
  const { color } = buttonVariants[variant]
  const style = toStyle(buttonBase, buttonVariants[variant], props)
  return (
    <Pressable
      {...accessibility}
      accessibilityState={{ disabled: disabled || loading, busy: loading, selected }}
      // Pressable takes a disabled control out of keyboard focus, which loading should not
      disabled={disabled || undefined}
      onPress={() => {
        if (!loading) onPress?.()
      }}
      style={({ pressed }) => [
        box,
        layout,
        style,
        (disabled || loading) && { opacity: 0.5 },
        pressed && !disabled && !loading && { opacity: 0.8 },
      ]}
    >
      <TextColorContext value={color}>
        {loading && (
          <View aria-hidden>
            <ActivityIndicator color={toStyle({ color }).color} />
          </View>
        )}
        <InsideRowContext value>{drawChildren(children, { fontWeight: 600 })}</InsideRowContext>
      </TextColorContext>
    </Pressable>
  )
}
