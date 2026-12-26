import type { ReactNode } from 'react'
import { View } from 'react-native'
import type { ListProps } from '../types.ts'
import { useNativeAccessibility } from './accessibility.ts'
import { fill, InsideRowContext, row, useBox } from './layout.ts'
import { drawChildren, Text } from './text.tsx'
import { useToStyle } from './use-to-style.ts'

export function List<Entry>(props: ListProps<Entry>) {
  const { items, renderItem, keyExtractor, ordered = false, accessibilityRole = 'list' } = props
  const toStyle = useToStyle()
  const box = useBox()
  const accessibility = useNativeAccessibility({ ...props, accessibilityRole })
  return (
    <View {...accessibility} style={[box, toStyle({ gap: '$2' }, props)]}>
      <InsideRowContext value={false}>
        {items.map((entry, index) => {
          const content = drawChildren(renderItem ? renderItem(entry, index) : (entry as ReactNode))
          return (
            <View
              key={keyExtractor ? keyExtractor(entry, index) : index}
              role="listitem"
              style={ordered && [row, toStyle({ gap: '$2' })]}
            >
              {ordered && <Text>{`${index + 1}.`}</Text>}
              {ordered ? <View style={fill}>{content}</View> : content}
            </View>
          )
        })}
      </InsideRowContext>
    </View>
  )
}
