// @vitest-environment node
import type { ReactElement } from 'react'
import { renderToStaticMarkup, renderToString } from 'react-dom/server'
import { expect, test } from 'vitest'
import {
  Button,
  Card,
  createTheme,
  defaultTheme,
  FlowContainer,
  Input,
  Link,
  List,
  OverlayHost,
  Separator,
  Spinner,
  Stack,
  Table,
  Text,
  ThemeProvider,
  XStack,
  YStack,
} from './index.ts'

const overlay = { dismissable: true, onDismiss: () => {}, instanceId: 'flow-1' }

interface Primitive {
  name: string
  element: ReactElement
  markup: string
}

const primitives: Primitive[] = [
  { name: 'Stack', element: <Stack padding="$4" />, markup: 'padding-top:var(--if-spacing-4)' },
  { name: 'XStack', element: <XStack />, markup: 'flex-direction:row' },
  { name: 'YStack', element: <YStack />, markup: 'flex-direction:column' },
  { name: 'Text', element: <Text>Latte</Text>, markup: '>Latte</span>' },
  { name: 'Text heading', element: <Text variant="heading">Order</Text>, markup: '>Order</h2>' },
  { name: 'Button', element: <Button>Pay</Button>, markup: '<button type="button"' },
  { name: 'Card', element: <Card>Latte</Card>, markup: '>Latte</div>' },
  {
    name: 'Input',
    element: <Input label="Name" error="Required" />,
    markup: 'aria-invalid="true"',
  },
  { name: 'Separator', element: <Separator />, markup: '<hr' },
  { name: 'Spinner', element: <Spinner />, markup: 'role="status"' },
  { name: 'List', element: <List items={['Latte']} />, markup: '<li>Latte</li>' },
  {
    name: 'Table',
    element: <Table rows={[{ item: 'Latte' }]} columns={[{ key: 'item', header: 'Item' }]} />,
    markup: '<th scope="col"',
  },
  { name: 'Link', element: <Link href="/menu">Menu</Link>, markup: 'href="/menu"' },
  {
    name: 'FlowContainer inline',
    element: (
      <FlowContainer displayMode="inline" {...overlay}>
        Latte
      </FlowContainer>
    ),
    markup: '<div data-intentflow-instance="flow-1">Latte</div>',
  },
  ...(['modal', 'sheet', 'fullscreen'] as const).map((displayMode) => ({
    name: `FlowContainer ${displayMode}`,
    element: (
      <FlowContainer displayMode={displayMode} {...overlay}>
        <Text variant="heading">Order</Text>
      </FlowContainer>
    ),
    markup: `if-dialog-${displayMode}`,
  })),
  {
    name: 'OverlayHost',
    element: <OverlayHost insets={{ top: 40, right: 0, bottom: 24, left: 0 }}>Latte</OverlayHost>,
    markup: 'Latte',
  },
  { name: 'ThemeProvider', element: <ThemeProvider />, markup: 'display:contents' },
]

test.each(primitives)('$name renders on the server', ({ element, markup }) => {
  expect(typeof document).toBe('undefined')
  expect(renderToString(element)).toContain(markup)
})

test('server markup carries one style tag and no open dialog', () => {
  const markup = renderToStaticMarkup(
    <Stack>
      {primitives.map(({ name, element }) => (
        <div key={name}>{element}</div>
      ))}
    </Stack>,
  )
  expect(markup.match(/<style/g)).toHaveLength(1)
  expect(markup).not.toMatch(/<dialog[^>]* open/)
})

test('text is escaped', () => {
  expect(renderToStaticMarkup(<Text>{'<img onerror="alert(1)">'}</Text>)).toContain('&lt;img')
})

const injected = '1px;position:fixed;background:url(//evil.test/x)'

// Values that reach a component from data, past the type checker
test.each<[string, () => ReactElement]>([
  ['width', () => <Stack {...{ width: `calc(${injected})` as '1%' }} />],
  ['color', () => <Text color={`#fff;${injected}`} />],
  ['backgroundColor', () => <Card backgroundColor="rgb(0 0 0 /* )" />],
  ['alignItems', () => <Stack alignItems={injected as 'center'} />],
  ['paddingTop', () => <Stack paddingTop={[injected] as unknown as number} />],
  ['color', () => <Spinner color={String.raw`rgb(u\72l(//evil.test/x))` as '#fff'} />],
  ['direction', () => <Stack direction={injected as 'row'} />],
  ['numberOfLines', () => <Text numberOfLines={injected as unknown as number} />],
  [
    'textAlign',
    () => (
      <Table
        rows={[{ item: 'Latte' }]}
        columns={[{ key: 'item', header: 'Item', align: injected as 'left' }]}
      />
    ),
  ],
  [
    'theme.colors.primary',
    () => <ThemeProvider theme={{ ...defaultTheme, colors: { primary: `red;${injected}` } }} />,
  ],
  [
    'theme.colors',
    () => <ThemeProvider theme={{ ...defaultTheme, colors: { [`a:b;${injected}`]: 'red' } }} />,
  ],
])('%s cannot add declarations of its own', (name, render) => {
  expect(() => renderToStaticMarkup(render())).toThrow(name)
})

test('createTheme rejects a value that would add declarations', () => {
  expect(() => createTheme({ colors: { primary: `red;${injected}` } })).toThrow(
    'theme.colors.primary',
  )
})
