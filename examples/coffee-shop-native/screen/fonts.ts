import coveredByYourGrace from '@expo-google-fonts/covered-by-your-grace/400Regular/CoveredByYourGrace_400Regular.ttf'
import medium from '@expo-google-fonts/libre-franklin/500Medium/LibreFranklin_500Medium.ttf'
import semiBold from '@expo-google-fonts/libre-franklin/600SemiBold/LibreFranklin_600SemiBold.ttf'
import bold from '@expo-google-fonts/libre-franklin/700Bold/LibreFranklin_700Bold.ttf'
import extraBold from '@expo-google-fonts/libre-franklin/800ExtraBold/LibreFranklin_800ExtraBold.ttf'
import black from '@expo-google-fonts/libre-franklin/900Black/LibreFranklin_900Black.ttf'
import { handwrittenFont, printedFonts } from '../components/design.ts'

/** The files behind the names in the design. They are part of the app, so nothing is asked for at run time */
export const fonts = {
  [printedFonts[500]]: medium,
  [printedFonts[600]]: semiBold,
  [printedFonts[700]]: bold,
  [printedFonts[800]]: extraBold,
  [printedFonts[900]]: black,
  [handwrittenFont]: coveredByYourGrace,
}
