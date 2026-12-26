import {
  type Color,
  createTheme,
  defaultTheme,
  Input,
  Stack,
  Text,
  ThemeProvider,
} from '@intentflow/ui'
import { render, screen } from '@testing-library/react-native'
import { StyleSheet, type TextStyle } from 'react-native'
import { expect, test } from 'vitest'

const styleOf = (testID: string): TextStyle =>
  StyleSheet.flatten(screen.getByTestId(testID).props['style'])

test('tokens come from the default theme without a provider, and from the nearest one with', async () => {
  const outer = createTheme({ colors: { primary: '#111111' }, spacing: { 4: 20 } })
  const inner = createTheme({ colors: { primary: '#222222' } })
  await render(
    <>
      <Stack testID="default" backgroundColor="$primary" padding="$4" />
      <ThemeProvider theme={outer}>
        <Stack testID="outer" backgroundColor="$primary" padding="$4" />
        <ThemeProvider theme={inner}>
          <Stack testID="inner" backgroundColor="$primary" padding="$4" />
        </ThemeProvider>
      </ThemeProvider>
    </>,
  )
  expect(styleOf('default')).toMatchObject({
    backgroundColor: defaultTheme.colors.primary,
    paddingTop: 16,
  })
  expect(styleOf('outer')).toMatchObject({ backgroundColor: '#111111', paddingTop: 20 })
  expect(styleOf('inner')).toMatchObject({ backgroundColor: '#222222', paddingTop: 16 })
})

test('of a CSS font list React Native gets one family, or none for the system font', async () => {
  const fonts = { heading: '"Fraunces", Georgia, serif', mono: 'ui-monospace, monospace' }
  await render(
    <ThemeProvider theme={createTheme({ fonts })}>
      <Text testID="heading" variant="heading" />
      <Text testID="code" fontFamily="$mono" />
      <Text testID="body" />
    </ThemeProvider>,
  )
  expect(styleOf('heading').fontFamily).toBe('Fraunces')
  expect(styleOf('code').fontFamily).toBe('Menlo')
  expect(styleOf('body')).not.toHaveProperty('fontFamily')
})

test.each([
  ['a token the theme does not have', '$brand' as '$primary', 'no token "brand" in colors'],
  ['a color only CSS has', '$text', 'theme.colors.text is "var(--host-text)"'],
] as const)('%s throws', async (_, color, message) => {
  const theme = createTheme({ colors: { text: 'var(--host-text)' } })
  await expect(
    render(
      <ThemeProvider theme={theme}>
        <Stack borderColor={color} />
      </ThemeProvider>,
    ),
  ).rejects.toThrow(message)
})

test('what is typed in an Input has the body font', async () => {
  await render(
    <ThemeProvider theme={createTheme({ fonts: { body: 'Inter' } })}>
      <Input label="Name" testID="name" />
    </ThemeProvider>,
  )
  expect(styleOf('name').fontFamily).toBe('Inter')
})

const textIn = (body: string) => (
  <ThemeProvider theme={createTheme({ fonts: { body } })}>
    <Text testID="text" />
  </ThemeProvider>
)

test('a font only CSS has throws, unless a family React Native can use comes first', async () => {
  await render(textIn('Inter, var(--host-font)'))
  expect(styleOf('text').fontFamily).toBe('Inter')
  await expect(render(textIn('var(--host-font, sans-serif)'))).rejects.toThrow(
    'theme.fonts.body is "var(--host-font, sans-serif)", which React Native cannot draw',
  )
})

test.each<Color>([
  '#abc',
  '#aabbccdd',
  'rgb(1, 2, 3)',
  'rgb(1 2 3)',
  'rgba(1, 2, 3, 0.5)',
  'rgb(1 2 3 / 0.5)',
  'hsl(210, 50%, 50%)',
  'hsl(210 50% 50%)',
  'hsla(210, 50%, 50%, 0.5)',
  'hsla(210 50% 50% / 0.5)',
  'transparent',
])('the color %s is drawn', async (color) => {
  await render(<Stack testID="stack" backgroundColor={color} />)
  expect(styleOf('stack').backgroundColor).toBe(color)
})

test.each<Color>([
  'rgb(0 0 0 / 50%)',
  'rgb(10% 20% 30%)',
  'hsl(210deg 50% 50%)',
  'hsl(210 50% 50% / .5)',
])('the color %s, which React Native would leave out, throws', async (color) => {
  await expect(render(<Stack backgroundColor={color} />)).rejects.toThrow(
    `backgroundColor is "${color}", which React Native cannot draw`,
  )
})
