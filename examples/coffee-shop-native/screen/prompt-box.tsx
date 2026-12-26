import type { Composer, ComposerState } from '@intentflow/coffee-shop/web/composer.ts'
import { useIntentFlow } from '@intentflow/react'
import { Keyboard, Pressable, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useAnnouncement } from '../components/accessibility.ts'
import { Button } from '../components/button.tsx'
import { cardWidth, colors, corner, printedFonts, printedLine } from '../components/design.ts'
import { useLasting } from '../components/motion.ts'
import { Print } from '../components/print.tsx'

export interface PromptBoxProps {
  composer: Composer
  state: ComposerState
}

const fieldHeight = 50
const waitingText = 'Goes out when this answer is finished.'

/** Where the customer writes */
export function PromptBox({ composer, state: { text, isWaiting } }: PromptBoxProps) {
  const { isAnswering, clarification } = useIntentFlow()
  const insets = useSafeAreaInsets()
  const showsStop = useLasting(isAnswering)
  useAnnouncement(isWaiting ? waitingText : undefined)

  function send() {
    composer.send()
    // The answer comes where the keyboard is
    Keyboard.dismiss()
  }

  return (
    <View
      style={{
        paddingTop: 16,
        paddingBottom: Math.max(16, insets.bottom + 8),
        paddingLeft: Math.max(16, insets.left),
        paddingRight: Math.max(16, insets.right),
        backgroundColor: colors.cupWhite,
        borderTopWidth: 3,
        borderTopColor: colors.printBlue,
      }}
    >
      <View style={{ width: '100%', maxWidth: cardWidth, alignSelf: 'center' }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View
            style={{
              flex: 1,
              flexDirection: 'row',
              borderWidth: printedLine,
              borderColor: colors.printBlue,
              borderRadius: corner,
              overflow: 'hidden',
            }}
          >
            <TextInput
              accessibilityLabel="Message"
              placeholder={
                clarification?.options?.length
                  ? 'Or say it in your own words'
                  : 'Two small cappuccinos, please'
              }
              placeholderTextColor={colors.printBlueFaded}
              selectionColor={colors.printBlue}
              autoComplete="off"
              returnKeyType="send"
              maxLength={500}
              value={text}
              onChangeText={composer.write}
              onSubmitEditing={send}
              style={{
                flex: 1,
                minHeight: fieldHeight - 2 * printedLine,
                paddingVertical: 8,
                paddingHorizontal: 12,
                color: colors.markerBlack,
                fontFamily: printedFonts[600],
                fontSize: 16,
              }}
            />
            {showsStop && (
              <Pressable
                accessibilityRole="button"
                onPress={() => void composer.stop()}
                style={({ pressed }) => ({
                  justifyContent: 'center',
                  paddingHorizontal: 14,
                  backgroundColor: pressed ? colors.printBlue : colors.printBlueTint,
                  borderLeftWidth: printedLine,
                  borderLeftColor: colors.printBlue,
                })}
              >
                {({ pressed }) => (
                  <Print
                    weight={800}
                    leading={1.25}
                    color={pressed ? colors.cupWhite : colors.printBlue}
                  >
                    Stop
                  </Print>
                )}
              </Pressable>
            )}
          </View>
          <Button onPress={send} style={{ minHeight: fieldHeight, minWidth: 76 }}>
            Send
          </Button>
        </View>
        {isWaiting && (
          <Print size={14} style={{ marginTop: 8 }}>
            {waitingText}
          </Print>
        )}
      </View>
    </View>
  )
}
