// @vitest-environment jsdom
import { createTestClient, FlowTestProvider } from '@intentflow/react/testing'
import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { beforeAll, expect, test, vi } from 'vitest'
import { MENU } from '../../../shop/menu.ts'
import type { ItemChoice } from '../../../shop/order.ts'
import { BrowseMenu } from './component.tsx'
import { browseMenuFlow } from './definition.ts'

// jsdom has no layout to scroll
beforeAll(() => {
  Element.prototype.scrollIntoView = () => {}
})

function openMenu({
  choice,
  ordered,
  isForOrder = ordered !== undefined,
}: { isForOrder?: boolean; choice?: ItemChoice; ordered?: ItemChoice[] } = {}) {
  const client = createTestClient({
    flow: browseMenuFlow,
    props: { items: [...MENU], category: 'coffee', isForOrder, ordered: ordered ?? [] },
    ...(choice && { state: { value: 'configuring', context: { choice, ordered: ordered ?? [] } } }),
  })
  render(
    <FlowTestProvider client={client}>
      <BrowseMenu />
    </FlowTestProvider>,
  )
  return client
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const mocha: ItemChoice = { itemId: 'mocha', size: 'medium', quantity: 1, extras: [] }

test('shows one category at a time, with prices', async () => {
  openMenu()
  expect(screen.getByText('Cappuccino')).toBeDefined()
  expect(screen.getByText('$4.25 to $5.25')).toBeDefined()
  await userEvent.click(button('Pastries'))
  expect(screen.queryByText('Cappuccino')).toBeNull()
  expect(screen.getByText('Butter Croissant')).toBeDefined()
  expect(screen.getByText('$3.75')).toBeDefined()
  expect(button('Pastries').getAttribute('aria-pressed')).toBe('true')
  expect(button('Coffee').getAttribute('aria-pressed')).toBe('false')
  const items = within(screen.getByRole('list', { name: 'Pastries' })).getAllByRole('listitem')
  expect(items).toHaveLength(3)
})

test('the price on the button follows the size and the quantity', async () => {
  openMenu({ isForOrder: true })
  await userEvent.click(button('Choose Cappuccino'))
  expect(screen.getByRole('heading', { name: 'Add an Item', level: 2 })).toBeDefined()
  expect(screen.getByRole('heading', { name: 'Cappuccino', level: 3 })).toBeDefined()
  expect(screen.getByText('Equal parts espresso, milk and foam')).toBeDefined()
  expect(button('Medium Cappuccino, $4.50').getAttribute('aria-pressed')).toBe('true')
  expect(button('Add Item: $4.50')).toBeDefined()

  await userEvent.click(button('Large Cappuccino, $5.00'))
  expect(button('Large Cappuccino, $5.00').querySelector('.ring')).not.toBeNull()
  await userEvent.dblClick(button('One More Cappuccino'))
  expect(button('Add Item: $15.00')).toBeDefined()
  await userEvent.click(button('One Fewer Cappuccino'))
  expect(button('Add Item: $10.00')).toBeDefined()
})

test('the quantity stays between one and what the shop makes', async () => {
  openMenu({ choice: { ...mocha, quantity: 9 } })
  await userEvent.click(button('One More Mocha'))
  expect(button('One More Mocha').getAttribute('aria-disabled')).toBe('true')
  await userEvent.click(button('One More Mocha'))
  expect(button('Order This: $52.50')).toBeDefined()
  expect(button('One Fewer Mocha').getAttribute('aria-disabled')).toBeNull()
})

test('an item in one size has its price, and no sizes to choose from', async () => {
  openMenu({ isForOrder: true })
  await userEvent.click(button('Pastries'))
  await userEvent.click(button('Choose Butter Croissant'))
  expect(screen.queryByRole('group')).toBeNull()
  await userEvent.click(button('One More Butter Croissant'))
  expect(screen.getByText('$3.75')).toBeDefined()
  expect(button('Add Item: $7.50')).toBeDefined()
})

test('extras are always open on a drink, and count in the price on the button', async () => {
  openMenu({ isForOrder: true })
  await userEvent.click(button('Choose Latte'))
  const extras = within(screen.getByRole('group', { name: 'Latte Extras' }))
  expect(extras.getAllByRole('button').map((option) => option.getAttribute('aria-label'))).toEqual([
    'Honey, free',
    'Sugar, free',
    'Vanilla Syrup, free',
    'Caramel Syrup, free',
    'Oat Milk, $0.75 more',
    'Extra Shot, $1.00 more',
  ])
  await userEvent.click(button('Large Latte, $5.25'))
  expect(button('Add Item: $5.25')).toBeDefined()
  await userEvent.click(button('Oat Milk, $0.75 more'))
  await userEvent.click(button('Honey, free'))
  expect(button('Oat Milk, $0.75 more').getAttribute('aria-pressed')).toBe('true')
  expect(button('Add Item: $6.00')).toBeDefined()
  await userEvent.click(button('Oat Milk, $0.75 more'))
  expect(button('Add Item: $5.25')).toBeDefined()
  expect(button('Honey, free').getAttribute('aria-pressed')).toBe('true')
})

test('one press on an item of a menu by itself orders it, however often it is clicked', async () => {
  const client = openMenu({ choice: { ...mocha, size: 'large', quantity: 2, extras: ['honey'] } })
  const invoke = vi.spyOn(client, 'invoke').mockResolvedValue()
  await userEvent.dblClick(button('Order This: $11.50'))
  await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
  const lines = [{ item: 'mocha', size: 'large', quantity: 2, extras: ['honey'] }]
  expect(invoke.mock.calls).toEqual([['order.place', { lines }]])
  expect(screen.getByRole('listitem').textContent).toBe('2×\u00a0Mocha, largewith honey$11.50')
  expect(screen.queryByRole('button', { name: 'Back to Menu' })).toBeNull()
  expect(document.activeElement).toBe(await screen.findByRole('button', { name: /^Order This/ }))
})

test('an item that was not taken by the customer here waits for a press to be ordered', async () => {
  const client = openMenu({ choice: mocha })
  const invoke = vi.spyOn(client, 'invoke').mockResolvedValue()
  await client.send(client.instanceId, 'CONFIRM')
  const order = await screen.findByRole('button', { name: 'Order This: $5.25' })
  expect(invoke).not.toHaveBeenCalled()
  await userEvent.click(order)
  expect(invoke).toHaveBeenCalledOnce()
})

const limit = (quantity: number) =>
  `We make at most 10 of one item at a time, and your order has ${quantity}.`

test('an item can be added up to what the order has room for, which the card explains', async () => {
  openMenu({
    ordered: [
      { ...mocha, quantity: 8 },
      { ...mocha, size: 'small', quantity: 10 },
    ],
  })
  await userEvent.click(button('Choose Mocha'))
  expect(screen.queryByText(limit(8))).toBeNull()
  await userEvent.click(button('One More Mocha'))
  expect(screen.getByText(limit(8))).toBeDefined()
  expect(button('One More Mocha').getAttribute('aria-disabled')).toBe('true')
  expect(button('Add Item: $10.50')).toBeDefined()

  await userEvent.click(button('Small Mocha, $4.75'))
  expect(screen.getByText(limit(10))).toBeDefined()
  expect(button('Add Item: $4.75').disabled).toBe(true)
  await userEvent.click(button('Large Mocha, $5.75'))
  expect(screen.queryByText(/at most/)).toBeNull()
  expect(button('Add Item: $5.75').disabled).toBe(false)
})

test('focus goes from the list to the item, and back to where it was', async () => {
  // A page that has focus, which jsdom denies while no element has it
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  openMenu()
  await userEvent.click(button('Tea'))
  button('Choose Matcha').focus()
  await userEvent.keyboard('{Enter}')
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Matcha' }))
  await userEvent.click(button('Back to Menu'))
  expect(button('Tea').getAttribute('aria-pressed')).toBe('true')
  expect(document.activeElement).toBe(button('Choose Matcha'))
})

test('a menu or an item that opens by itself takes no focus', () => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  openMenu()
  openMenu({ choice: mocha })
  expect(button('Order This: $5.25')).toBeDefined()
  expect(document.activeElement).toBe(document.body)
})

test('an item taken for an order stays up until the menu closes', async () => {
  const client = openMenu({ isForOrder: true, choice: mocha })
  await userEvent.click(button('Add Item: $5.25'))
  expect(client.getState().flows[0]?.output).toEqual(mocha)
  expect(button('Add Item: $5.25').getAttribute('aria-busy')).toBe('true')
  expect(button('Small Mocha, $4.75').disabled).toBe(true)
  expect(button('One More Mocha').disabled).toBe(true)
  expect(screen.queryByRole('button', { name: /Order This/ })).toBeNull()
})
