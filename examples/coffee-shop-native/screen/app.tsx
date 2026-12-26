import { useAsides, type AsideStorage } from '@intentflow/coffee-shop/web/answers.ts'
import { useComposer } from '@intentflow/coffee-shop/web/composer.ts'
import { FlowHost, IntentFlowProvider, type FlowClient } from '@intentflow/react'
import { OverlayHost, ThemeProvider } from '@intentflow/ui'
import { KeyboardAvoidingView, StatusBar, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors } from '../components/design.ts'
import { ShopMark } from '../components/marks.tsx'
import { OnBlueContext, Print } from '../components/print.tsx'
import { components } from '../flows/index.ts'
import type { CollapseChoices } from './collapse-choices.ts'
import { Conversation } from './conversation.tsx'
import { fallbacks } from './fallbacks.tsx'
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
  const [asides, asideStore] = useAsides(client, () => asideStorage)
  const [composerState, composer] = useComposer(client, asideStore.noteStop)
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
            <Masthead />
            <KeyboardAvoidingView
              behavior="padding"
              // The prompt box keeps clear of the bar at the bottom already, which the keyboard covers
              keyboardVerticalOffset={-insets.bottom}
              style={{ flex: 1 }}
            >
              <Conversation choices={choices} asides={asides} onChoose={asideStore.choose}>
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

/** The shop's sign: its mark, its name and a line under it */
function Masthead() {
  const insets = useSafeAreaInsets()
  return (
    <OnBlueContext value>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingTop: insets.top + 12,
          paddingBottom: 12,
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          backgroundColor: colors.printBlue,
        }}
      >
        <ShopMark />
        <View style={{ flex: 1 }}>
          <Print accessibilityRole="header" size={17} weight={800} leading={1.18} tracking={-0.02}>
            Friendly Face
          </Print>
          <Print size={14} leading={1.36}>
            Orders for pickup
          </Print>
        </View>
      </View>
    </OnBlueContext>
  )
}
