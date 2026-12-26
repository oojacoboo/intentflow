import { View } from 'react-native'
import { useAnnouncement } from './accessibility.ts'
import { colors } from './design.ts'
import { Cross, HandDrawnFrame } from './marks.tsx'
import { Print } from './print.tsx'

/** Tells the customer in red pen what went wrong, and reads it out. On white only */
export function Problem({ children }: { children: string }) {
  useAnnouncement(children, { fromStart: true })
  return (
    <View
      style={{
        flexDirection: 'row',
        gap: 14,
        paddingVertical: 18,
        paddingHorizontal: 20,
        backgroundColor: colors.cupWhite,
      }}
    >
      <HandDrawnFrame pen="red" />
      <Cross />
      <Print
        accessibilityRole="alert"
        weight={600}
        leading={1.45}
        color={colors.redPen}
        style={{ flexShrink: 1 }}
      >
        {children}
      </Print>
    </View>
  )
}
