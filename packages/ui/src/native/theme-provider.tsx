import { createContext } from 'react'
import { defaultTheme, type Theme } from '../theme.ts'
import type { ThemeProviderProps } from '../types.ts'

export const ThemeContext = createContext<Theme>(defaultTheme)

/** Applies a theme to its subtree, replacing the theme around it */
export function ThemeProvider({ theme = defaultTheme, children }: ThemeProviderProps) {
  return <ThemeContext value={theme}>{children}</ThemeContext>
}
