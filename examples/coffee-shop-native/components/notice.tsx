import { View } from 'react-native'
import { useAnnouncement } from './accessibility.ts'
import { colors, corner } from './design.ts'
import { Handwriting } from './handwriting.tsx'
import { useLayout } from './layout.ts'
import { Ring } from './marks.tsx'
import { Print } from './print.tsx'

/**
 * Something the customer should know that is no problem. The hand puts a ring round the number in it
 *
 * It is read out when it appears.
 */
export function Notice({ children }: { children: string }) {
  const { scale } = useLayout()
  useAnnouncement(children, { fromStart: true })
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 12,
        paddingHorizontal: 16,
        backgroundColor: colors.printBlueTint,
        borderRadius: corner,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 56 * scale,
          height: 52 * scale,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Handwriting size={38}>{/\d+/.exec(children)?.[0] ?? '!'}</Handwriting>
        <Ring style={{ inset: 0 }} />
      </View>
      <Print
        size={15}
        weight={600}
        leading={1.4}
        color={colors.printBlue}
        style={{ flexShrink: 1 }}
      >
        {children}
      </Print>
    </View>
  )
}
