/** The inks and papers of ../../coffee-shop/components/tokens.css; design.test.ts compares the two */
export const colors = {
  printBlue: '#2337c6',
  printBluePressed: '#18278f',
  printBlueFaded: '#5261bc',
  printBlueTint: '#e3e8fb',
  printBlueLine: '#8492e6',
  printBlueOff: '#9aa6ee',
  cupWhite: '#ffffff',
  whiteVeil: 'rgba(255, 255, 255, 0.18)',
  markerBlack: '#15161a',
  redPen: '#c9201d',
} as const

/** The width of a printed line, and the radius of a printed corner */
export const printedLine = 1.5
export const corner = 4

/** The name each font file is loaded under. A weight has a file, and so a family, of its own */
export const printedFonts = {
  500: 'LibreFranklin_500Medium',
  600: 'LibreFranklin_600SemiBold',
  700: 'LibreFranklin_700Bold',
  800: 'LibreFranklin_800ExtraBold',
  900: 'LibreFranklin_900Black',
} as const
export const handwrittenFont = 'CoveredByYourGrace_400Regular'

export type Weight = keyof typeof printedFonts

/** Beside the column of the conversation, and around a modal */
export const gutter = 16
/** The widest a card gets, in the conversation and in a modal */
export const cardWidth = 448
export const modalWidth = 512

/** Text that is large by itself grows less with the text size of the system, so that its words still fit */
export const largeText = 24
export const largestScale = 1.5
