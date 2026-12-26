import { createTheme } from '@intentflow/ui'
import { colors, corner, gutter, printedFonts } from '../components/design.ts'

const inks = {
  primary: colors.printBlue,
  onPrimary: colors.cupWhite,
  secondary: colors.printBlue,
  surface: colors.cupWhite,
  text: colors.printBlue,
  textMuted: colors.printBlueFaded,
  border: colors.printBlue,
  error: colors.redPen,
}
const fonts = {
  body: printedFonts[500],
  heading: printedFonts[900],
  strong: printedFonts[700],
}

/** The shop's look for the primitives of @intentflow/ui */
export const theme = createTheme({
  colors: { ...inks, background: colors.cupWhite },
  radii: { sm: corner, md: corner, lg: corner },
  fonts,
})

/** For the panel of an overlay, which a card fills: blue up to its edges, below the paper too */
const overlay = { colors: { ...inks, background: colors.printBlue }, spacing: { 4: gutter }, fonts }
export const modalTheme = createTheme({ ...overlay, radii: { lg: corner } })
export const sheetTheme = createTheme({ ...overlay, radii: { lg: 12 } })

declare module '@intentflow/ui' {
  interface Register {
    theme: typeof theme
  }
}
