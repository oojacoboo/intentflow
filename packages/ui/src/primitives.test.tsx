import { fireEvent, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test, vi } from 'vitest'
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
} from './index.ts'

test('stacks lay out in their direction and resolve tokens, numbers and CSS strings', () => {
  render(
    <>
      <Stack testID="stack" padding="$4" gap="$md" width={120} maxWidth="50%" flex={1} />
      <XStack testID="row" justifyContent="space-between" alignItems="center" />
      <YStack testID="column" backgroundColor="$surface" />
    </>,
  )
  const stack = screen.getByTestId('stack')
  expect(stack.tagName).toBe('DIV')
  expect(stack.style.flexDirection).toBe('column')
  expect(stack.style.paddingLeft).toBe('var(--if-spacing-4)')
  expect(stack.style.gap).toBe('var(--if-spacing-md)')
  expect(stack.style.width).toBe('120px')
  expect(stack.style.maxWidth).toBe('50%')
  expect(stack.style.flexGrow).toBe('1')
  expect(screen.getByTestId('row').style.flexDirection).toBe('row')
  expect(screen.getByTestId('row').style.justifyContent).toBe('space-between')
  expect(screen.getByTestId('column').style.backgroundColor).toBe('var(--if-colors-surface)')
})

test('the more specific padding wins, and any padding replaces a component default', () => {
  render(
    <>
      <Stack testID="stack" paddingTop={1} paddingVertical={2} padding={3} />
      <Button testID="button" padding={5}>
        Pay
      </Button>
    </>,
  )
  const { style } = screen.getByTestId('stack')
  expect([style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft]).toEqual([
    '1px',
    '3px',
    '2px',
    '3px',
  ])
  expect(screen.getByTestId('button').style.paddingLeft).toBe('5px')
})

test('props outside the whitelist never reach the element', () => {
  const untyped = {
    zIndex: 5,
    style: { position: 'fixed' },
    onClick: vi.fn<() => void>(),
    id: 'forged',
  }
  render(<Stack testID="stack" {...untyped} />)
  const stack = screen.getByTestId('stack')
  expect(stack.style.zIndex).toBe('')
  expect(stack.style.position).toBe('')
  expect(stack.id).toBe('')
})

test('accessibility props map to ARIA', () => {
  render(
    <Stack accessibilityRole="alert" accessibilityLabel="Order failed" accessibilityHint="Retry" />,
  )
  const alert = screen.getByRole('alert', { name: 'Order failed' })
  expect(alert.getAttribute('aria-description')).toBe('Retry')
})

test('Text is a heading or inline text by variant, with style props over the variant', () => {
  render(
    <>
      <Text variant="heading">Review Order</Text>
      <Text>Latte</Text>
      <Text variant="caption">Pickup</Text>
      <Text variant="caption" color="$error" textAlign="center">
        Closed
      </Text>
      <Text variant="bold">Total</Text>
      <Text variant="label">Size</Text>
    </>,
  )
  const heading = screen.getByRole('heading', { level: 2, name: 'Review Order' })
  expect(heading.style.fontSize).toBe('var(--if-fontSizes-7)')
  expect(heading.style.fontFamily).toBe('var(--if-fonts-heading)')
  expect(screen.getByText('Latte').tagName).toBe('SPAN')
  expect(screen.getByText('Pickup').style.color).toBe('var(--if-colors-textMuted)')
  expect(screen.getByText('Closed').style.color).toBe('var(--if-colors-error)')
  expect(screen.getByText('Closed').style.textAlign).toBe('center')
  expect(screen.getByText('Total').style.fontWeight).toBe('bold')
  expect(screen.getByText('Size').style.fontWeight).toBe('600')
})

test('Text takes the header role with a level, and truncates', () => {
  render(
    <>
      <Text accessibilityRole="header">Hours</Text>
      <Text numberOfLines={2}>Long description</Text>
    </>,
  )
  expect(screen.getByRole('heading', { level: 2, name: 'Hours' })).toBeDefined()
  expect(screen.getByText('Long description').style.overflow).toBe('hidden')
})

const display = (text: string) => getComputedStyle(screen.getByText(text)).display

test('Text is a block of its own, and inline inside other text, a Button or a Link', () => {
  render(
    <>
      <Text>
        Outer<Text>Nested</Text>
      </Text>
      <Button>
        <Text>Pay</Text>
      </Button>
      <Link href="/menu">
        <Text>Menu</Text>
      </Link>
    </>,
  )
  expect(display('Outer')).toBe('block')
  expect(display('Nested')).toBe('inline')
  expect(display('Pay')).toBe('inline')
  expect(display('Menu')).toBe('inline')
})

test('Button is a real button that calls onPress with no arguments', async () => {
  const onPress = vi.fn<() => void>()
  render(<Button onPress={onPress}>Place Order</Button>)
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Place Order' })
  expect(button.type).toBe('button')
  expect(button.style.backgroundColor).toBe('var(--if-colors-primary)')

  await userEvent.click(button)
  await userEvent.keyboard('{Enter}')
  expect(onPress.mock.calls).toEqual([[], []])
})

test('a Button that is one of several choices tells whether it is selected', () => {
  render(
    <>
      <Button selected>Small</Button>
      <Button selected={false}>Large</Button>
      <Button>Pay</Button>
    </>,
  )
  const pressed = screen.getAllByRole('button').map((button) => button.getAttribute('aria-pressed'))
  expect(pressed).toEqual(['true', 'false', null])
})

test('a disabled Button does not press', async () => {
  const onPress = vi.fn<() => void>()
  render(
    <Button disabled onPress={onPress}>
      Pay
    </Button>,
  )
  const pay = screen.getByRole<HTMLButtonElement>('button', { name: 'Pay' })
  await userEvent.click(pay)
  expect(onPress).not.toHaveBeenCalled()
  expect(pay.disabled).toBe(true)
})

test('a pressed Button has focus where the browser gives it none, as Safari', () => {
  render(<Button>Add Item</Button>)
  const button = screen.getByRole('button')
  fireEvent.click(button)
  expect(button).toBe(document.activeElement)
})

test('a Button that starts loading keeps focus and does not press again', async () => {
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
  render(<PayButton />)
  await userEvent.tab()
  await userEvent.keyboard('{Enter}{Enter}')
  const pay = screen.getByRole<HTMLButtonElement>('button', { name: 'Pay' })
  await userEvent.click(pay)
  expect(onPress).toHaveBeenCalledTimes(1)
  expect(pay.disabled).toBe(false)
  expect(pay.getAttribute('aria-disabled')).toBe('true')
  expect(pay.getAttribute('aria-busy')).toBe('true')
  expect(document.activeElement).toBe(pay)
})

test.each([
  ['primary', 'var(--if-colors-primary)', 'var(--if-colors-onPrimary)'],
  ['secondary', 'var(--if-colors-background)', 'var(--if-colors-secondary)'],
  ['destructive', 'var(--if-colors-error)', 'var(--if-colors-onError)'],
  ['ghost', 'transparent', 'var(--if-colors-text)'],
] as const)('Button variant %s', (variant, backgroundColor, color) => {
  render(<Button variant={variant}>Pay</Button>)
  const { style } = screen.getByRole('button')
  expect(style.backgroundColor).toBe(backgroundColor)
  expect(style.color).toBe(color)
})

test.each([
  ['default', 'var(--if-colors-border)'],
  ['subtle', 'transparent'],
  ['highlight', 'var(--if-colors-primary)'],
  ['success', 'var(--if-colors-success)'],
  ['error', 'var(--if-colors-error)'],
] as const)('Card variant %s', (variant, borderColor) => {
  render(
    <Card testID="card" variant={variant} padding="$2">
      Latte
    </Card>,
  )
  const card = screen.getByTestId('card')
  expect(card.style.borderColor).toBe(borderColor)
  expect(card.style.paddingTop).toBe('var(--if-spacing-2)')
})

test('Input binds its label and reports the text typed', async () => {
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
  render(<NameField />)
  const input = screen.getByLabelText<HTMLInputElement>('Name')
  expect(input.value).toBe('Jo')
  expect(input.hasAttribute('aria-invalid')).toBe(false)
  expect(input.hasAttribute('aria-describedby')).toBe(false)

  await userEvent.type(input, 'e')
  expect(onChangeText).toHaveBeenCalledExactlyOnceWith('Joe')
  expect(input.value).toBe('Joe')
})

test('Input describes itself with its error, and two inputs keep separate ids', () => {
  render(
    <>
      <Input label="Email" error="Enter an email address" />
      <Input label="Phone" error="Enter a phone number" />
    </>,
  )
  for (const [label, error] of [
    ['Email', 'Enter an email address'],
    ['Phone', 'Enter a phone number'],
  ] as const) {
    const input = screen.getByLabelText(label)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const described = document.getElementById(input.getAttribute('aria-describedby') ?? '')
    expect(described?.textContent).toBe(error)
  }
})

test('Input maps its native-style props', () => {
  render(
    <>
      <Input label="Password" secureTextEntry />
      <Input label="Amount" keyboardType="decimal-pad" disabled placeholder="0.00" />
      <Input label="Notes" multiline defaultValue="No foam" />
    </>,
  )
  expect(screen.getByLabelText<HTMLInputElement>('Password').type).toBe('password')
  const amount = screen.getByLabelText<HTMLInputElement>('Amount')
  expect(amount.getAttribute('inputmode')).toBe('decimal')
  expect(amount.disabled).toBe(true)
  expect(amount.placeholder).toBe('0.00')
  const notes = screen.getByLabelText<HTMLTextAreaElement>('Notes')
  expect(notes.tagName).toBe('TEXTAREA')
  expect(notes.value).toBe('No foam')
})

test('Separator is a thematic break', () => {
  render(<Separator marginVertical="$2" />)
  const separator = screen.getByRole('separator')
  expect(separator.tagName).toBe('HR')
  expect(separator.style.marginTop).toBe('var(--if-spacing-2)')
})

test('Spinner is a labelled status', () => {
  render(
    <>
      <Spinner />
      <Spinner accessibilityLabel="Loading Menu" size="large" color="$success" />
    </>,
  )
  expect(screen.getByRole('status', { name: 'Loading' })).toBeDefined()
  const menu = screen.getByRole('status', { name: 'Loading Menu' })
  expect(menu.style.width).toBe('36px')
  expect(menu.style.color).toBe('var(--if-colors-success)')
})

test('an undefined accessibility prop leaves the default in place', () => {
  render(
    <>
      <Spinner accessibilityLabel={undefined} />
      <List accessibilityRole={undefined} items={['Latte']} />
    </>,
  )
  expect(screen.getByRole('status', { name: 'Loading' })).toBeDefined()
  expect(document.querySelector('ul')?.getAttribute('role')).toBe('list')
})

test('Spinner takes another role', () => {
  render(<Spinner accessibilityRole="progressbar" />)
  expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeDefined()
})

test('List renders entries as list items, bulleted or numbered', () => {
  render(
    <>
      <List accessibilityLabel="Drinks" items={['Latte', 'Mocha']} />
      <List
        accessibilityLabel="Steps"
        ordered
        items={[{ id: 7, name: 'Grind' }]}
        keyExtractor={(step) => `${step.id}`}
        renderItem={(step, index) => `${index}: ${step.name}`}
      />
    </>,
  )
  const drinks = screen.getByRole('list', { name: 'Drinks' })
  expect(drinks.tagName).toBe('UL')
  expect(
    within(drinks)
      .getAllByRole('listitem')
      .map((entry) => entry.textContent),
  ).toEqual(['Latte', 'Mocha'])
  const steps = screen.getByRole('list', { name: 'Steps' })
  expect(steps.tagName).toBe('OL')
  expect(within(steps).getByRole('listitem').textContent).toBe('0: Grind')
})

test('Table has header cells for its columns and its row names', () => {
  render(
    <Table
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
  const table = screen.getByRole('table')
  expect(within(table).getByText('Open Orders').tagName).toBe('CAPTION')
  const columnHeaders = within(table).getAllByRole('columnheader')
  expect(columnHeaders.map((header) => header.textContent)).toEqual(['Item', 'Price'])
  expect(columnHeaders.map((header) => header.getAttribute('scope'))).toEqual(['col', 'col'])
  expect(
    within(table)
      .getAllByRole('rowheader')
      .map((header) => header.textContent),
  ).toEqual(['Latte', 'Mocha'])
  const price = within(table).getByRole('cell', { name: '$5.00' })
  expect(price.style.textAlign).toBe('right')
})

test('Link is an anchor that isolates a page it opens in a new tab', () => {
  render(
    <>
      <Link href="/menu">Menu</Link>
      <Link href="https://example.com" target="_blank" color="$text">
        Map
      </Link>
    </>,
  )
  const menu = screen.getByRole('link', { name: 'Menu' })
  expect(menu.getAttribute('href')).toBe('/menu')
  expect(menu.hasAttribute('rel')).toBe(false)
  const map = screen.getByRole('link', { name: 'Map' })
  expect(map.getAttribute('rel')).toBe('noopener noreferrer')
  expect(map.style.color).toBe('var(--if-colors-text)')
})

test('Platform names the web', () => {
  expect(Platform.OS).toBe('web')
})
