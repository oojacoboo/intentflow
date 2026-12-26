import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { createTheme, defaultTheme, Stack, Text, ThemeProvider } from './index.ts'

/** The value a token has for an element: the nearest ancestor's, or none from a provider */
function providedToken(element: HTMLElement, variable: string): string | undefined {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const value = node.style.getPropertyValue(variable)
    if (value) return value
  }
  return undefined
}

test('createTheme replaces and adds tokens and keeps the other defaults', () => {
  const theme = createTheme({ colors: { primary: '#7c3aed', brand: '#0d9488' }, radii: { md: 2 } })
  expect(theme.colors.primary).toBe('#7c3aed')
  expect(theme.colors.brand).toBe('#0d9488')
  expect(theme.colors.text).toBe(defaultTheme.colors.text)
  expect(theme.radii).toEqual({ ...defaultTheme.radii, md: 2 })
  expect(theme.spacing).toEqual(defaultTheme.spacing)
  expect(defaultTheme.colors.primary).toBe('#2563eb')
})

test('createTheme rejects a token name no style prop could reference', () => {
  expect(() => createTheme({ spacing: { '1.5': 6 } })).toThrow('theme.spacing')
})

test('space tokens have matching numeric and named keys', () => {
  expect(Object.keys(defaultTheme.spacing)).toEqual(
    expect.arrayContaining(['1', '2', '3', '4', '5', '6', '7', '8', 'xs', 'sm', 'md', 'lg', 'xl']),
  )
})

test('ThemeProvider emits its tokens as custom properties on its subtree only', () => {
  render(
    <>
      <ThemeProvider theme={createTheme({ colors: { primary: '#7c3aed' }, spacing: { 4: 20 } })}>
        <Text testID="inside">Inside</Text>
      </ThemeProvider>
      <Text testID="outside">Outside</Text>
    </>,
  )
  const inside = screen.getByTestId('inside')
  expect(providedToken(inside, '--if-colors-primary')).toBe('#7c3aed')
  expect(providedToken(inside, '--if-spacing-4')).toBe('20px')
  expect(providedToken(inside, '--if-colors-text')).toBe(defaultTheme.colors.text)
  expect(providedToken(screen.getByTestId('outside'), '--if-colors-primary')).toBeUndefined()
})

test('a nested ThemeProvider wins inside it', () => {
  render(
    <ThemeProvider theme={createTheme({ colors: { primary: '#111111' } })}>
      <Text testID="outer">Outer</Text>
      <ThemeProvider theme={createTheme({ colors: { primary: '#222222' } })}>
        <Text testID="inner">Inner</Text>
      </ThemeProvider>
    </ThemeProvider>,
  )
  expect(providedToken(screen.getByTestId('outer'), '--if-colors-primary')).toBe('#111111')
  expect(providedToken(screen.getByTestId('inner'), '--if-colors-primary')).toBe('#222222')
})

test('without a provider the default tokens come from one shared style tag', () => {
  render(
    <Stack>
      <Text>One</Text>
      <Text>Two</Text>
    </Stack>,
  )
  const styles = document.querySelectorAll('style[data-href="intentflow-ui"]')
  expect(styles).toHaveLength(1)
  expect(styles[0]?.textContent).toContain('--if-colors-primary:#2563eb')
  expect(styles[0]?.textContent).toContain('--if-spacing-4:16px')
  expect(styles[0]?.textContent).toContain('--if-spacing-md:16px')
})
