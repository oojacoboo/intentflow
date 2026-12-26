import { View } from 'react-native'
import { useAnnouncement } from './accessibility.ts'
import { colors } from './design.ts'
import { Handwriting } from './handwriting.tsx'
import { useLayout } from './layout.ts'
import { DoubleUnderline } from './marks.tsx'
import { Print } from './print.tsx'

/** What an order comes to, written by hand and underlined twice. A change is read out */
export function Total({ amount }: { amount: string }) {
  const { scale, innerWidth } = useLayout()
  useAnnouncement(`Total ${amount}`)
  return (
    <View
      accessible
      accessibilityLabel={`Total ${amount}`}
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: 16,
        paddingTop: 12,
        borderTopWidth: 3,
        borderTopColor: colors.printBlue,
      }}
    >
      <Print size={28} weight={900} tracking={-0.02}>
        Total
      </Print>
      <View style={{ marginLeft: 'auto', transform: [{ rotate: '-2deg' }] }}>
        {/* A long amount in a narrow card gets smaller */}
        <Handwriting size={Math.min(68, (innerWidth * 0.64) / (amount.length * 0.45 * scale))}>
          {amount}
        </Handwriting>
        <DoubleUnderline />
      </View>
    </View>
  )
}
