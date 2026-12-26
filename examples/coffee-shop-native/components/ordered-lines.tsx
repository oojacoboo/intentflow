import { View } from 'react-native'
import { WhiteBox } from './card.tsx'
import { colors, printedLine } from './design.ts'
import { Handwriting, tiltOfLine } from './handwriting.tsx'
import { useLayout } from './layout.ts'
import { Print } from './print.tsx'

export interface OrderedLine {
  quantity: number
  /** "Latte, large" */
  description: string
  /** Printed below it, "with honey and oat milk" */
  note?: string
  /** As text, "$9.50" */
  amount: string
}

/** The lines of an order that is settled, on a printed block */
export function OrderedLines({ lines }: { lines: readonly OrderedLine[] }) {
  const { scale, isTight } = useLayout()
  return (
    <View accessibilityRole="list" style={{ marginTop: -8 }}>
      {lines.map(({ quantity, description, note, amount }, position) => (
        <View
          // oxlint-disable-next-line react/no-array-index-key -- the lines have no id and stay where they are
          key={position}
          accessible
          accessibilityLabel={[`${quantity} × ${description}`, note, amount]
            .filter(Boolean)
            .join(', ')}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: isTight ? 10 : 12,
            paddingVertical: 8,
            borderTopWidth: position === 0 ? 0 : printedLine,
            borderTopColor: colors.printBlueLine,
          }}
        >
          <WhiteBox style={{ width: 40 * scale, height: 48 * scale }}>
            <Handwriting size={52 - String(quantity).length * 6} tilt={tiltOfLine(position)}>
              {quantity}
            </Handwriting>
          </WhiteBox>
          <View style={{ flex: 1 }}>
            <Print size={isTight ? 16 : 18} weight={700} leading={1.3}>
              {`×\u00a0${description}`}
            </Print>
            {note && (
              <Print size={14} leading={1.3}>
                {note}
              </Print>
            )}
          </View>
          <Print
            size={isTight ? 17 : 20}
            weight={700}
            leading={1.3}
            style={{ fontVariant: ['tabular-nums'] }}
          >
            {amount}
          </Print>
        </View>
      ))}
    </View>
  )
}
