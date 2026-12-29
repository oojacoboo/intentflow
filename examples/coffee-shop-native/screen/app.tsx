import { followCancellations } from '@intentflow/coffee-shop/web/after-cancelling.ts'
import { useAsides, type AsideStorage } from '@intentflow/coffee-shop/web/answers.ts'
import { useComposer } from '@intentflow/coffee-shop/web/composer.ts'
import { FlowHost, IntentFlowProvider, type FlowClient } from '@intentflow/react'
import { OverlayHost, ThemeProvider } from '@intentflow/ui'
import { useEffect, useState, type ReactNode } from 'react'
import { Keyboard, KeyboardAvoidingView, StatusBar, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors } from '../components/design.ts'
import { ShopMark } from '../components/marks.tsx'
import { OnBlueContext, Print } from '../components/print.tsx'
import { components } from '../flows/index.ts'
import type { CollapseChoices } from './collapse-choices.ts'
import { Conversation } from './conversation.tsx'
import { fallbacks } from './fallbacks.tsx'
import { NewChatButton } from './new-chat-button.tsx'
import { ShopOverlay } from './overlay.tsx'
import { PromptBox } from './prompt-box.tsx'
import { SuggestionList } from './suggestion-list.tsx'
import { theme } from './theme.ts'

export interface AppProps {
  client: FlowClient
  choices: CollapseChoices
  asideStorage: AsideStorage
}

/** The shop on one screen. It needs a `SafeAreaProvider` around it */
export function App({ client, choices, asideStorage }: AppProps) {
  const insets = useSafeAreaInsets()
  const [chat, setChat] = useState(1)
  const [asides, asideStore] = useAsides(client, () => asideStorage)
  const [composerState, composer] = useComposer(client, asideStore.noteStop)
  useEffect(() => followCancellations(client), [client])

  function startNewChat(): void {
    void composer.startNewChat()
    choices.clear()
    setChat(chat + 1)
    // The suggestions are where the keyboard is
    Keyboard.dismiss()
  }

  return (
    <IntentFlowProvider
      client={client}
      registry={components}
      platform="native"
      fallbacks={fallbacks}
    >
      <ThemeProvider theme={theme}>
        <OverlayHost insets={insets}>
          <StatusBar barStyle="light-content" />
          <View style={{ flex: 1, backgroundColor: colors.printBlueTint }}>
            <Masthead>
              <NewChatButton state={composerState} onStart={startNewChat} />
            </Masthead>
            <KeyboardAvoidingView
              behavior="padding"
              // The prompt box keeps clear of the bar at the bottom already, which the keyboard covers
              keyboardVerticalOffset={-insets.bottom}
              style={{ flex: 1 }}
            >
              <Conversation
                key={chat}
                choices={choices}
                asides={asides}
                onChoose={asideStore.choose}
              >
                <SuggestionList composer={composer} state={composerState} />
              </Conversation>
              <PromptBox composer={composer} state={composerState} />
            </KeyboardAvoidingView>
          </View>
          <FlowHost
            container={ShopOverlay}
            filter={({ displayMode }) => displayMode !== 'inline'}
          />
        </OverlayHost>
      </ThemeProvider>
    </IntentFlowProvider>
  )
}

/** The shop's sign: its mark, its name and a line under it, with what is pressed beside it */
function Masthead({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <OnBlueContext value>
      <View
        style={{
          flexDirection: 'row',
          // The button goes below the name where large text leaves no room beside it
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          paddingTop: insets.top + 12,
          paddingBottom: 12,
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          backgroundColor: colors.printBlue,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            flexGrow: 1,
            flexShrink: 1,
          }}
        >
          <ShopMark />
          <View style={{ flexGrow: 1, flexShrink: 1 }}>
            <Print
              accessibilityRole="header"
              size={17}
              weight={800}
              leading={1.18}
              tracking={-0.02}
            >
              Friendly Face
            </Print>
            <Print size={14} leading={1.36}>
              Orders for pickup
            </Print>
          </View>
        </View>
        {children}
      </View>
    </OnBlueContext>
  )
}
