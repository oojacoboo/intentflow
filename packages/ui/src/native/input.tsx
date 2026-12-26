import { TextInput, View, type TextStyle } from 'react-native'
import type { InputProps } from '../types.ts'
import { inputControl } from '../variants.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { InsideRowContext, useBox } from './layout.ts'
import { Text } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

const threeLines: TextStyle = { minHeight: 84, textAlignVertical: 'top' }

export function Input(props: InputProps) {
  const {
    label,
    error,
    disabled = false,
    secureTextEntry,
    multiline = false,
    accessibilityLabel = label,
    accessibilityHint,
  } = props
  const toStyle = useToStyle()
  const box = useBox()
  const accessibility = useNativeAccessibility({
    ...props,
    accessibilityLabel,
    // React Native has no invalid state, so the field says what is wrong with it
    accessibilityHint: [error, accessibilityHint].filter(Boolean).join('. ') || undefined,
  })
  return (
    <View style={[box, toStyle({ gap: '$1' }, props)]}>
      <InsideRowContext value={false}>
        <Text variant="label">{label}</Text>
        <TextInput
          {...accessibility}
          accessibilityState={{ disabled }}
          value={props.value}
          defaultValue={props.defaultValue}
          onChangeText={props.onChangeText}
          placeholder={props.placeholder}
          placeholderTextColor={toStyle({ color: '$textMuted' }).color}
          editable={!disabled}
          keyboardType={props.keyboardType}
          multiline={multiline}
          secureTextEntry={secureTextEntry && !multiline}
          style={[
            toStyle({ fontFamily: '$body' }, inputControl, error ? { borderColor: '$error' } : {}),
            multiline && threeLines,
            disabled && { opacity: 0.5 },
          ]}
        />
        {error && (
          <Text variant="caption" color="$error">
            {error}
          </Text>
        )}
      </InsideRowContext>
    </View>
  )
}
