import { createTheme, Stack, Text, ThemeProvider } from '@intentflow/ui'

const theme = createTheme({ colors: { brand: '#7c3aed' }, spacing: { huge: 64 } })

declare module '@intentflow/ui' {
  interface Register {
    theme: typeof theme
  }
}

export const registeredTokens = (
  <ThemeProvider theme={theme}>
    <Stack padding="$huge" gap="$4" backgroundColor="$brand" borderColor="$border" />
  </ThemeProvider>
)

// @ts-expect-error a registered theme still rejects other names
export const unknownColor = <Text color="$brnad" />

// @ts-expect-error a color token is not a space token
export const wrongScale = <Stack padding="$brand" />
