import type { CSSProperties } from 'react'
import { resolveStyle } from '../style.ts'
import { type Scale, type Theme, themeTokens } from '../theme.ts'
import type { StyleProps, TextStyleProps } from '../types.ts'

const variableName = (scale: Scale, token: string) => `--if-${scale}-${token}`

/** Style props as inline CSS, with tokens read from the nearest theme's custom properties */
export function toCss(...layers: readonly (StyleProps & TextStyleProps)[]): CSSProperties {
  return resolveStyle(
    layers,
    (scale, token) => `var(${variableName(scale, token)})`,
  ) as CSSProperties
}

/** The CSS custom properties that carry a theme's tokens */
export function themeVariables(theme: Theme): Record<string, string> {
  return Object.fromEntries(
    themeTokens(theme).map(({ scale, name, value }) => [
      variableName(scale, name),
      typeof value === 'number' ? `${value}px` : value,
    ]),
  )
}
