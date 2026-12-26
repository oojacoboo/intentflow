import { cssValue } from './css-value.ts'

/** Design token scales; numbers are pixels */
export interface Theme {
  readonly colors: Readonly<Record<string, string>>
  readonly spacing: Readonly<Record<string, number>>
  readonly radii: Readonly<Record<string, number>>
  readonly fontSizes: Readonly<Record<string, number>>
  readonly fonts: Readonly<Record<string, string>>
}

export type Scale = keyof Theme

export const defaultTheme = {
  colors: {
    primary: '#2563eb',
    onPrimary: '#ffffff',
    secondary: '#475569',
    background: '#ffffff',
    surface: '#f8fafc',
    text: '#0f172a',
    textMuted: '#64748b',
    border: '#e2e8f0',
    error: '#dc2626',
    onError: '#ffffff',
    success: '#15803d',
  },
  spacing: {
    0: 0,
    1: 4,
    2: 8,
    3: 12,
    4: 16,
    5: 20,
    6: 24,
    7: 28,
    8: 32,
    xs: 4,
    sm: 8,
    md: 16,
    lg: 24,
    xl: 32,
  },
  radii: { sm: 4, md: 8, lg: 16, full: 9999 },
  fontSizes: {
    1: 12,
    2: 13,
    3: 14,
    4: 16,
    5: 18,
    6: 20,
    7: 24,
    8: 30,
    xs: 12,
    sm: 14,
    md: 16,
    lg: 20,
    xl: 24,
  },
  fonts: {
    body: 'system-ui, sans-serif',
    heading: 'system-ui, sans-serif',
    mono: 'ui-monospace, monospace',
  },
} as const satisfies Theme

type DefaultTheme = typeof defaultTheme

type Widen<Tokens> = {
  readonly [Name in keyof Tokens]: Tokens[Name] extends number ? number : string
}

/** The default theme's token names plus the ones `Overrides` adds */
export type ThemeOf<Overrides extends Partial<Theme>> = {
  readonly [Name in Scale]: Overrides[Name] extends object
    ? Omit<Widen<DefaultTheme[Name]>, keyof Overrides[Name]> & Widen<Overrides[Name]>
    : Widen<DefaultTheme[Name]>
}

type NoUnknownScale<Overrides> = { readonly [Name in Exclude<keyof Overrides, Scale>]: never }

const scales = Object.keys(defaultTheme) as Scale[]

const tokenNamePattern = /^[\w-]+$/

/** Every token of a theme; throws on a name that cannot be referenced or a value that is not CSS */
export function themeTokens(
  theme: Theme,
): { scale: Scale; name: string; value: string | number }[] {
  return scales.flatMap((scale) =>
    Object.entries(theme[scale]).map(([name, value]) => {
      if (!tokenNamePattern.test(name)) {
        throw new Error(
          `Token name "${name}" in theme.${scale} may only contain letters, digits, "_" and "-"`,
        )
      }
      return { scale, name, value: cssValue(`theme.${scale}.${name}`, value) }
    }),
  )
}

/** The default theme with tokens replaced or added; throws on a token that cannot be used */
export function createTheme<const Overrides extends Partial<Theme>>(
  overrides: Overrides & NoUnknownScale<Overrides>,
): ThemeOf<Overrides> {
  const theme = Object.fromEntries(
    scales.map((scale) => [scale, { ...defaultTheme[scale], ...overrides[scale] }]),
  ) as ThemeOf<Overrides>
  themeTokens(theme)
  return theme
}

/** Augment with `interface Register { theme: typeof theme }` to type your own token names */
export interface Register {}

export type RegisteredTheme = Register extends { theme: infer Registered extends Theme }
  ? Registered
  : { readonly [Name in Scale]: Widen<DefaultTheme[Name]> }

/** A token reference, for example `$primary` for colors or `$4` for spacing */
export type Token<Name extends Scale> = `$${Extract<keyof RegisteredTheme[Name], string | number>}`
