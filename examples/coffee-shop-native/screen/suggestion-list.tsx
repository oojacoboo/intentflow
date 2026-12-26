import type { Composer, ComposerState } from '@intentflow/coffee-shop/web/composer.ts'
import { suggestions } from '@intentflow/coffee-shop/web/suggestions.ts'
import { useIntentFlow } from '@intentflow/react'
import { Pressable, View } from 'react-native'
import { colors, corner, printedLine } from '../components/design.ts'
import { useLasting } from '../components/motion.ts'
import { Print } from '../components/print.tsx'
import { isSecondPress } from '../components/second-press.ts'

export interface SuggestionListProps {
  composer: Composer
  state: ComposerState
}

/** Prompts to start from */
export function SuggestionList({ composer, state: { isStopping } }: SuggestionListProps) {
  const { isAnswering } = useIntentFlow()
  const isBusy = isAnswering || isStopping
  const looksBusy = useLasting(isBusy)
  return (
    <View accessibilityRole="list" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {suggestions.map((suggestion) => (
        <Pressable
          key={suggestion}
          accessibilityRole="button"
          accessibilityState={{ disabled: isBusy }}
          onPress={(event) => {
            if (!isSecondPress(event)) composer.suggest(suggestion)
          }}
          style={({ pressed }) => ({
            minHeight: 44,
            justifyContent: 'center',
            paddingVertical: 6,
            paddingHorizontal: 12,
            backgroundColor: pressed && !isBusy ? colors.printBlueTint : colors.cupWhite,
            borderWidth: printedLine,
            borderStyle: looksBusy ? 'dashed' : 'solid',
            borderColor: looksBusy ? colors.printBlueFaded : colors.printBlue,
            borderRadius: corner,
          })}
        >
          <Print
            size={14}
            weight={700}
            leading={1.3}
            color={looksBusy ? colors.printBlueFaded : undefined}
          >
            {suggestion}
          </Print>
        </Pressable>
      ))}
    </View>
  )
}
