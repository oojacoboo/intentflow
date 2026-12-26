import { useFonts } from 'expo-font'
import { StrictMode, useEffect, useState } from 'react'
import { View } from 'react-native'
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context'
import { colors } from '../components/design.ts'
import { App, type AppProps } from './app.tsx'
import { openChoices } from './collapse-choices.ts'
import { connect } from './connection.ts'
import { fonts } from './fonts.ts'
import { openAsides } from './kept-asides.ts'

async function open(): Promise<AppProps> {
  const client = await connect()
  const [choices, asideStorage] = await Promise.all([openChoices(client), openAsides()])
  return { client, choices, asideStorage }
}

/** The app once its fonts and its conversation are there, so that nothing jumps into place */
export function Root() {
  const [areFontsLoaded, fontError] = useFonts(fonts)
  const [opened, setOpened] = useState<AppProps>()
  useEffect(() => {
    let isMounted = true
    void open().then((next) => {
      if (isMounted) setOpened(next)
    })
    return () => {
      isMounted = false
    }
  }, [])

  // Without its fonts the shop is still open, in the letters of the system
  if (!opened || (!areFontsLoaded && !fontError)) {
    return <View style={{ flex: 1, backgroundColor: colors.printBlue }} />
  }
  return (
    <StrictMode>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <App {...opened} />
      </SafeAreaProvider>
    </StrictMode>
  )
}
