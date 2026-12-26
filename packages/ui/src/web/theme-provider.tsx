import type { CSSProperties } from 'react'
import { defaultTheme } from '../theme.ts'
import type { ThemeProviderProps } from '../types.ts'
import { BaseStyle } from './base-style.tsx'
import { themeVariables } from './style.ts'

/** Applies a theme to its subtree, replacing the theme around it */
export function ThemeProvider({ theme = defaultTheme, children }: ThemeProviderProps) {
  const style: CSSProperties = { display: 'contents', ...themeVariables(theme) }
  return (
    <>
      <BaseStyle />
      <div style={style}>{children}</div>
    </>
  )
}
