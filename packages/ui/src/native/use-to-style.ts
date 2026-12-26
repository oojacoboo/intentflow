import { useContext } from 'react'
import { Platform, processColor, type TextStyle } from 'react-native'
import { resolveStyle } from '../style.ts'
import type { Scale, Theme } from '../theme.ts'
import type { StyleProps, TextStyleProps } from '../types.ts'
import { ThemeContext } from './theme-provider.tsx'

type ToStyle = (...layers: readonly (StyleProps & TextStyleProps)[]) => TextStyle

/** Turns style props into a React Native style, with tokens read from the nearest theme */
export function useToStyle(): ToStyle {
  const theme = useContext(ThemeContext)
  return (...layers) => {
    const { fontFamily, ...style } = resolveStyle(layers, (scale, name) =>
      readToken(theme, scale, name),
    )
    for (const name of colorNames) {
      if (style[name] !== undefined) assertDrawable(name, isColor(style[name]), style[name])
    }
    return { ...style, ...nativeFont(fontFamily) } as TextStyle
  }
}

function readToken(theme: Theme, scale: Scale, name: string): string | number {
  const value = theme[scale][name]
  if (value === undefined) throw new Error(`The theme has no token "${name}" in ${scale}`)
  if (scale === 'colors') assertDrawable(`theme.colors.${name}`, isColor(value), value)
  if (scale === 'fonts')
    assertDrawable(`theme.fonts.${name}`, !firstFamily(value).includes('('), value)
  return value
}

const colorNames = ['color', 'backgroundColor', 'borderColor'] as const

const isColor = (value: string | number) => processColor(value) != null

/** React Native leaves out what it does not understand, without a word */
function assertDrawable(name: string, isDrawable: boolean, value: string | number) {
  if (!isDrawable) throw new Error(`${name} is "${value}", which React Native cannot draw`)
}

const monospace = { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }
const serif = { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif' }

// React Native draws its default, the system font, when a style names no family
const genericFonts: Readonly<Record<string, Pick<TextStyle, 'fontFamily'>>> = {
  'system-ui': {},
  'ui-sans-serif': {},
  'sans-serif': {},
  'ui-monospace': monospace,
  monospace,
  'ui-serif': serif,
  serif,
}

/** The first family of a CSS font list, because React Native takes a single one */
function firstFamily(families: string | number): string {
  const [first = ''] = String(families).split(',')
  return first.trim().replaceAll(/^["']|["']$/g, '')
}

function nativeFont(families: string | number | undefined): Pick<TextStyle, 'fontFamily'> {
  const fontFamily = firstFamily(families ?? '')
  return fontFamily === '' ? {} : (genericFonts[fontFamily] ?? { fontFamily })
}
