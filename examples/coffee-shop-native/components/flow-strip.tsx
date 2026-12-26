import { Pressable, View } from 'react-native'
import { colors, corner, printedLine } from './design.ts'
import { CheckMark, Sign } from './marks.tsx'
import { Print } from './print.tsx'
import { isSecondPress } from './second-press.ts'

export interface FlowStripProps {
  title: string
  /** What became of it, in a sentence or two */
  line?: string
  isDone: boolean
  isCollapsed: boolean
  onPress: () => void
}

/** The one line that is left of a card further up in the conversation. A press opens the card below it */
export function FlowStrip({ title, line, isDone, isCollapsed, onPress }: FlowStripProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={line ? `${title}. ${line}` : title}
      accessibilityState={{ expanded: !isCollapsed }}
      onPress={(event) => {
        if (!isSecondPress(event)) onPress()
      }}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 60,
        paddingVertical: 12,
        paddingHorizontal: 16,
        backgroundColor: pressed ? colors.printBlueTint : colors.cupWhite,
        borderWidth: printedLine,
        borderColor: colors.printBlue,
        borderRadius: corner,
      })}
    >
      {isDone && (
        <View style={{ width: 28 }}>
          <CheckMark size={28} />
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Print weight={800} leading={1.35}>
          {title}
        </Print>
        {line && (
          <Print size={14} leading={1.35} numberOfLines={2}>
            {line}
          </Print>
        )}
      </View>
      <Sign sign={isCollapsed ? 'plus' : 'minus'} color={colors.printBlue} />
    </Pressable>
  )
}
