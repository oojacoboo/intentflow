import {
  Button,
  Card,
  Input,
  Link,
  List,
  Platform,
  Separator,
  Spinner,
  Stack,
  Table,
  Text,
  XStack,
  YStack,
} from '@intentflow/ui'
import { render, screen, userEvent, within } from '@testing-library/react-native'
import { useState } from 'react'
import { AccessibilityInfo, Linking, StyleSheet, type TextStyle } from 'react-native'
import { expect, test, vi } from 'vitest'

interface Drawn {
  props: Record<string, unknown>
}

const styleOf = ({ props }: Drawn): TextStyle =>
  StyleSheet.flatten(props['style'] as TextStyle) ?? {}

/** The roles of what is inside an element, in document order */
const rolesIn = (element: ReturnType<typeof screen.getByTestId>) =>
  element
    .queryAll(({ props }) => props['role'] !== undefined)
    .map(({ props }) => props['role'] as string)

test('stacks lay out in their direction and resolve tokens, numbers and percentages', async () => {
  await render(
    <>
      <Stack testID="stack" padding="$4" gap="$md" width={120} maxWidth="50%" flex={1} />
      <XStack testID="row" justifyContent="space-between" alignItems="center" />
      <YStack testID="column" backgroundColor="$surface" />
    </>,
  )
  expect(styleOf(screen.getByTestId('stack'))).toMatchObject({
    flexDirection: 'column',
    paddingLeft: 16,
    gap: 16,
    width: 120,
    maxWidth: '50%',
    flex: 1,
  })
  expect(styleOf(screen.getByTestId('row'))).toMatchObject({
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  })
  expect(styleOf(screen.getByTestId('column')).backgroundColor).toBe('#f8fafc')
})

test('the more specific padding wins, and any padding replaces a component default', async () => {
  await render(
    <>
      <Stack testID="stack" paddingTop={1} paddingVertical={2} padding={3} />
      <Button testID="button" padding={5}>
        Pay
      </Button>
    </>,
  )
  expect(styleOf(screen.getByTestId('stack'))).toMatchObject({
    paddingTop: 1,
    paddingRight: 3,
    paddingBottom: 2,
    paddingLeft: 3,
  })
  expect(styleOf(screen.getByTestId('button')).paddingLeft).toBe(5)
})

test('props outside the whitelist never reach the element', async () => {
  const untyped = { zIndex: 5, style: { position: 'absolute' }, nativeID: 'forged' }
  await render(<Stack testID="stack" {...untyped} />)
  const stack = screen.getByTestId('stack')
  expect(styleOf(stack)).not.toHaveProperty('zIndex')
  expect(styleOf(stack)).not.toHaveProperty('position')
  expect(stack.props['nativeID']).toBeUndefined()
})

test('accessibility props reach the element, and Android announces an alert', async () => {
  await render(
    <Stack
      testID="alert"
      accessibilityRole="alert"
      accessibilityLabel="Order failed"
      accessibilityHint="Retry"
    />,
  )
  expect(screen.getByTestId('alert').props).toMatchObject({
    accessibilityRole: 'alert',
    accessibilityLabel: 'Order failed',
    accessibilityHint: 'Retry',
    accessibilityLiveRegion: 'assertive',
  })
})

test('iOS, which has no live regions, announces the label or the text of an alert that appears', async () => {
  const announce = vi
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockReturnValue()
  const announced = () => announce.mock.calls.map(([text]) => text)
  const title = 'Place Order'
  const failure = (reason: string) => (
    <Card accessibilityRole="alert">
      <Text>
        {title} could not be <Text variant="bold">shown</Text>
      </Text>
      {reason !== '' && <Text>{reason}</Text>}
      <Button>Try Again</Button>
    </Card>
  )
  const { rerender } = await render(<Card>Latte</Card>)
  expect(announced()).toEqual([])
  await rerender(failure(''))
  await rerender(failure(''))
  await rerender(failure('No network'))
  expect(announced()).toEqual([
    'Place Order could not be shown Try Again',
    'Place Order could not be shown No network Try Again',
  ])
  await rerender(
    <Text accessibilityRole="alert" accessibilityLabel="Order failed">
      Failed
    </Text>,
  )
  expect(announced().at(-1)).toBe('Order failed')
})

const shrinks = (testID: string) => styleOf(screen.getByTestId(testID)).flexShrink === 1

test('only what is in a row shrinks, so a full column does not cut its content off', async () => {
  await render(
    <YStack height={400} testID="screen">
      <Card testID="card">
        <Text testID="card text">Latte</Text>
      </Card>
      <XStack>
        <Text testID="row text">Mocha</Text>
        <YStack testID="row column">
          <Text testID="nested text">Flat White</Text>
        </YStack>
      </XStack>
      <Button>
        <Text testID="button text">Pay</Text>
      </Button>
    </YStack>,
  )
  expect(shrinks('screen')).toBe(false)
  expect(shrinks('card')).toBe(false)
  expect(shrinks('card text')).toBe(false)
  expect(shrinks('nested text')).toBe(false)
  expect(shrinks('row text')).toBe(true)
  expect(shrinks('row column')).toBe(true)
  expect(shrinks('button text')).toBe(true)
})

test('text directly in a container is drawn, which React Native itself refuses', async () => {
  const count = 2
  await render(
    <>
      <Card>
        {count} drinks
        {false}
        <Text>Latte</Text> <Text>Mocha</Text>
      </Card>
      <Stack>Pickup</Stack>
    </>,
  )
  expect(screen.getByText('2 drinks')).toBeDefined()
  expect(screen.getByText('Pickup')).toBeDefined()
  expect(screen.queryByText(/^\s+$/, { normalizer: (text) => text })).toBeNull()
})

test('Text is a header or plain text by variant, with style props over the variant', async () => {
  await render(
    <>
      <Text variant="heading">Review Order</Text>
      <Text>Latte</Text>
      <Text variant="caption">Pickup</Text>
      <Text variant="caption" color="$error" textAlign="center">
        Closed
      </Text>
      <Text accessibilityRole="header" numberOfLines={2}>
        Hours
      </Text>
    </>,
  )
  const heading = screen.getByRole('header', { name: 'Review Order' })
  expect(styleOf(heading)).toMatchObject({ fontSize: 24, lineHeight: 30, color: '#0f172a' })
  expect(screen.getByText('Latte').props['accessibilityRole']).toBeUndefined()
  expect(styleOf(screen.getByText('Pickup')).color).toBe('#64748b')
  expect(styleOf(screen.getByText('Closed'))).toMatchObject({
    color: '#dc2626',
    textAlign: 'center',
  })
  expect(screen.getByRole('header', { name: 'Hours' }).props['numberOfLines']).toBe(2)
})

test('Button calls onPress with no arguments', async () => {
  const onPress = vi.fn<() => void>()
  await render(<Button onPress={onPress}>Place Order</Button>)
  const button = screen.getByRole('button', { name: 'Place Order' })
  await userEvent.setup().press(button)
  expect(onPress.mock.calls).toEqual([[]])
})

test('a Button that is one of several choices tells whether it is selected', async () => {
  await render(
    <>
      <Button selected>Small</Button>
      <Button selected={false}>Large</Button>
      <Button>Pay</Button>
    </>,
  )
  const selected = screen
    .getAllByRole('button')
    .map(({ props }) => (props['accessibilityState'] as { selected?: boolean }).selected)
  expect(selected).toEqual([true, false, undefined])
})

test('a disabled Button does not press', async () => {
  const onPress = vi.fn<() => void>()
  await render(
    <Button disabled onPress={onPress}>
      Pay
    </Button>,
  )
  const pay = screen.getByRole('button', { name: 'Pay', disabled: true, busy: false })
  await userEvent.setup().press(pay)
  expect(onPress).not.toHaveBeenCalled()
  expect(pay.props['focusable']).toBe(true)
  expect(styleOf(pay).opacity).toBe(0.5)
})

test('a Button that starts loading shows it and does not press again', async () => {
  const onPress = vi.fn<() => void>()
  function PayButton() {
    const [loading, setLoading] = useState(false)
    return (
      <Button
        loading={loading}
        onPress={() => {
          onPress()
          setLoading(true)
        }}
      >
        Pay
      </Button>
    )
  }
  await render(<PayButton />)
  const user = userEvent.setup()
  await user.press(screen.getByRole('button', { name: 'Pay' }))
  await user.press(screen.getByRole('button', { name: 'Pay', disabled: true, busy: true }))
  expect(onPress).toHaveBeenCalledTimes(1)
})

test.each([
  ['primary', '#2563eb', '#ffffff'],
  ['secondary', '#ffffff', '#475569'],
  ['destructive', '#dc2626', '#ffffff'],
  ['ghost', 'transparent', '#0f172a'],
] as const)('Button variant %s colors its text, wrapped or not', async (variant, fill, color) => {
  await render(
    <Button variant={variant}>
      Pay
      <Text>Now</Text>
    </Button>,
  )
  expect(styleOf(screen.getByRole('button')).backgroundColor).toBe(fill)
  expect(styleOf(screen.getByText('Pay')).color).toBe(color)
  expect(styleOf(screen.getByText('Now')).color).toBe(color)
})

test.each([
  ['default', '#e2e8f0'],
  ['subtle', 'transparent'],
  ['highlight', '#2563eb'],
  ['success', '#15803d'],
  ['error', '#dc2626'],
] as const)('Card variant %s', async (variant, borderColor) => {
  await render(<Card testID="card" variant={variant} padding="$2" />)
  expect(styleOf(screen.getByTestId('card'))).toMatchObject({ borderColor, paddingTop: 8 })
})

test('Input is named by its label and reports the text typed', async () => {
  const onChangeText = vi.fn<(text: string) => void>()
  function NameField() {
    const [name, setName] = useState('Jo')
    return (
      <Input
        label="Name"
        value={name}
        onChangeText={(text) => {
          onChangeText(text)
          setName(text)
        }}
      />
    )
  }
  await render(<NameField />)
  const input = screen.getByLabelText('Name')
  expect(input.props['accessibilityHint']).toBeUndefined()
  await userEvent.setup().type(input, 'e')
  expect(onChangeText).toHaveBeenCalledExactlyOnceWith('Joe')
  expect(screen.getByDisplayValue('Joe')).toBe(input)
})

test('Input says its error, before a hint of its own', async () => {
  await render(
    <Input label="Email" error="Enter an email address" accessibilityHint="For receipts" />,
  )
  const input = screen.getByLabelText('Email')
  expect(input.props['accessibilityHint']).toBe('Enter an email address. For receipts')
  expect(styleOf(input).borderColor).toBe('#dc2626')
  expect(screen.getByText('Enter an email address')).toBeDefined()
})

test('Input passes on what kind of field it is', async () => {
  await render(
    <>
      <Input label="Password" secureTextEntry />
      <Input label="Amount" keyboardType="decimal-pad" disabled placeholder="0.00" />
      <Input label="Notes" multiline defaultValue="No foam" />
    </>,
  )
  expect(screen.getByLabelText('Password').props['secureTextEntry']).toBe(true)
  expect(screen.getByLabelText('Amount').props).toMatchObject({
    keyboardType: 'decimal-pad',
    editable: false,
    placeholder: '0.00',
    accessibilityState: { disabled: true },
  })
  expect(screen.getByLabelText('Notes').props['multiline']).toBe(true)
  expect(screen.getByDisplayValue('No foam')).toBeDefined()
})

test('Separator is a line with the separator role', async () => {
  await render(<Separator testID="line" marginVertical="$2" />)
  const line = screen.getByTestId('line')
  expect(line.props['role']).toBe('separator')
  expect(styleOf(line)).toMatchObject({ height: 1, marginTop: 8, backgroundColor: '#e2e8f0' })
})

test('Spinner is a labelled progress bar unless it is told otherwise', async () => {
  await render(
    <>
      <Spinner accessibilityLabel={undefined} />
      <Spinner accessibilityLabel="Loading Menu" accessibilityRole="timer" size="large" />
    </>,
  )
  expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeDefined()
  expect(screen.getByRole('timer', { name: 'Loading Menu' })).toBeDefined()
})

test('List draws its entries, numbered when it is ordered', async () => {
  await render(
    <>
      <List testID="drinks" accessibilityLabel="Drinks" items={['Latte', 'Mocha']} />
      <List
        testID="steps"
        ordered
        items={[{ id: 7, name: 'Grind' }]}
        keyExtractor={(step) => `${step.id}`}
        renderItem={(step, index) => `${index}: ${step.name}`}
      />
    </>,
  )
  const drinks = screen.getByTestId('drinks')
  expect(drinks.props).toMatchObject({ accessibilityRole: 'list', accessibilityLabel: 'Drinks' })
  expect(within(drinks).getByText('Mocha')).toBeDefined()
  expect(rolesIn(drinks)).toEqual(['listitem', 'listitem'])
  expect(within(drinks).queryByText('1.')).toBeNull()
  const steps = within(screen.getByTestId('steps'))
  expect(steps.getByText('1.')).toBeDefined()
  expect(steps.getByText('0: Grind')).toBeDefined()
})

test('Table draws a header row and one row for each entry', async () => {
  await render(
    <Table
      testID="orders"
      caption="Open Orders"
      rows={[
        { item: 'Latte', cents: 450 },
        { item: 'Mocha', cents: 500 },
      ]}
      keyExtractor={(row) => row.item}
      columns={[
        { key: 'item', header: 'Item', rowHeader: true },
        {
          key: 'cents',
          header: 'Price',
          align: 'right',
          render: (row) => `$${(row.cents / 100).toFixed(2)}`,
        },
      ]}
    />,
  )
  const orders = screen.getByTestId('orders')
  const row = ['row', 'rowheader', 'cell']
  expect(rolesIn(orders)).toEqual(['row', 'columnheader', 'columnheader', ...row, ...row])
  expect(orders.props['role']).toBe('table')
  const texts = within(orders)
    .getAllByText(/./)
    .map(({ children }) => children.filter((child) => typeof child === 'string').join(''))
  expect(texts).toEqual(['Open Orders', 'Item', 'Price', 'Latte', '$4.50', 'Mocha', '$5.00'])
  expect(styleOf(screen.getByText('$5.00'))).toMatchObject({ textAlign: 'right' })
  expect(styleOf(screen.getByText('Mocha')).fontWeight).toBe('600')
})

test('Link opens its address, and has the size of the text it is in', async () => {
  const openURL = vi.spyOn(Linking, 'openURL').mockResolvedValue()
  await render(
    <>
      <Link href="https://example.com/map" target="_blank">
        Map
      </Link>
      <Text variant="caption">
        By <Link href="https://example.com/terms">Terms</Link>
      </Text>
    </>,
  )
  const map = screen.getByRole('link', { name: 'Map' })
  expect(styleOf(map)).toMatchObject({ color: '#2563eb', fontSize: 16 })
  expect(styleOf(screen.getByText('Terms'))).not.toHaveProperty('fontSize')
  await userEvent.setup().press(map)
  expect(openURL).toHaveBeenCalledExactlyOnceWith('https://example.com/map')
})

test('Platform names the operating system', () => {
  expect(Platform.OS).toBe('ios')
})
