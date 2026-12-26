// @vitest-environment jsdom
import { createTestClient, FlowTestProvider, type TestHandlers } from '@intentflow/react/testing'
import { render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { draftLine, type DraftLine } from '../../../shop/order.ts'
import { PlaceOrder } from './component.tsx'
import { placeOrderFlow, type PlaceOrderFlow } from './definition.ts'

const receipt = {
  orderId: '1001',
  customerFirstName: 'Alex',
  total: 525,
  readyAt: '2026-05-04T08:01:30.000Z',
}

function openOrder({
  lines = [draftLine('latte')],
  notice = null,
  handlers,
}: { lines?: DraftLine[]; notice?: string | null; handlers?: TestHandlers<PlaceOrderFlow> } = {}) {
  const client = createTestClient({
    flow: placeOrderFlow,
    props: {
      lines,
      notice,
      paymentMethods: [
        { id: 'visa', label: 'Visa' },
        { id: 'bad', label: 'Mastercard', note: 'Always declined' },
      ],
      pickupPlace: '12 Market Street',
    },
    handlers,
    predict: true,
  })
  render(
    <FlowTestProvider client={client}>
      <PlaceOrder />
    </FlowTestProvider>,
  )
  return client
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

test('the total follows the size and the quantity', async () => {
  openOrder()
  await userEvent.click(button('Large Latte'))
  expect(button('Large Latte').getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(button('One More Latte'))
  expect(button('Place Order: $10.50')).toBeDefined()
  await userEvent.click(button('One Fewer Latte'))
  expect(button('Place Order: $5.25')).toBeDefined()
})

test('a button with nothing left to do says so, keeps focus and ignores presses', async () => {
  openOrder({ lines: [draftLine('latte', 'medium', 2), draftLine('mocha', 'medium', 9)] })
  for (const [name, total] of [
    ['One Fewer Latte', '$52.00'],
    ['One More Mocha', '$57.25'],
  ] as const) {
    expect(button(name).getAttribute('aria-disabled')).toBeNull()
    await userEvent.click(button(name))
    expect(button(`Place Order: ${total}`)).toBeDefined()
    expect(button(name).getAttribute('aria-disabled')).toBe('true')
    expect(button(name)).toBe(document.activeElement)
    await userEvent.click(button(name))
    expect(button(`Place Order: ${total}`)).toBeDefined()
  }
})

test('a double click on Remove takes one line off, and focus stays in the order', async () => {
  openOrder({ lines: [draftLine('latte'), draftLine('mocha'), draftLine('muffin')] })
  await userEvent.dblClick(button('Remove Latte'))
  expect(button('Remove Mocha')).toBe(document.activeElement)
  await userEvent.click(button('Remove Blueberry Muffin'))
  expect(button('Add Item')).toBe(document.activeElement)
  expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(1)
})

test('only the chosen size has a ring round it', async () => {
  openOrder()
  const sizes = ['Small Latte', 'Medium Latte', 'Large Latte']
  const ringed = () => sizes.filter((name) => button(name).querySelector('.ring'))
  expect(ringed()).toEqual(['Medium Latte'])
  await userEvent.click(button('Large Latte'))
  expect(ringed()).toEqual(['Large Latte'])
})

test('an empty order can only be added to', async () => {
  const client = openOrder()
  await userEvent.click(button('Remove Latte'))
  expect(screen.getByText('Nothing here yet. Add something from the menu.')).toBeDefined()
  expect(screen.queryByRole('button', { name: /Place Order/ })).toBeNull()
  expect(screen.queryByRole('group', { name: 'Pay With' })).toBeNull()
  await userEvent.click(button('Add Item'))
  expect(client.getState().flows[0]?.state).toBe('choosingItem')
  await client.raise({
    type: 'done.selected',
    output: { itemId: 'muffin', size: 'regular', quantity: 1 },
  })
  await client.raise({ type: 'ITEM_ADDED', line: draftLine('muffin') })
  expect(await screen.findByText('Blueberry Muffin')).toBeDefined()
  expect(screen.queryByRole('button', { name: /Large/ })).toBeNull()
})

test('an empty order can be put away', async () => {
  const client = openOrder({ lines: [] })
  await userEvent.click(button('Discard'))
  expect(client.getState().flows).toEqual([])
})

test('the button keeps focus from paying to tracking', async () => {
  let finishPayment: (() => void) | undefined
  let payments = 0
  const payment = new Promise<void>((resolve) => {
    finishPayment = resolve
  })
  openOrder({
    handlers: {
      async CONFIRM() {
        payments += 1
        await payment
        return { event: { type: 'SUCCESS', ...receipt } }
      },
    },
  })
  await userEvent.click(button('Place Order: $4.75'))
  const busy = button('Placing Order')
  expect(busy.getAttribute('aria-busy')).toBe('true')
  expect(busy).toBe(document.activeElement)
  await userEvent.click(busy)
  await userEvent.keyboard('{Enter}')
  expect(payments).toBe(1)
  // The order stays as it was under the finger, and takes no change
  for (const name of ['Discard', 'Add Item', 'Large Latte', 'One More Latte', 'Visa']) {
    expect(button(name).disabled).toBe(true)
  }
  finishPayment?.()
  expect(await screen.findByRole('heading', { name: 'Order 1001 Was Placed' })).toBeDefined()
  expect(screen.getByText('Alex')).toBeDefined()
  expect(
    screen.getByText(/Paid with Visa. Pickup was set for .* at 12 Market Street/),
  ).toBeDefined()
  expect(await screen.findByRole('button', { name: 'Track Order' })).toBe(document.activeElement)
})

test('a declined card is explained, and another one can be chosen', async () => {
  openOrder({
    handlers: {
      CONFIRM: () => ({ event: { type: 'FAILURE', message: 'Mastercard was declined.' } }),
      RETRY: () => ({ event: { type: 'SUCCESS', ...receipt } }),
    },
  })
  expect(screen.getByText('Always declined')).toBeDefined()
  await userEvent.click(button('Mastercard'))
  await userEvent.click(button('Place Order: $4.75'))
  expect(
    within(await screen.findByRole('alert')).getByText('Mastercard was declined.'),
  ).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Large Latte' })).toBeNull()
  await userEvent.click(button('Visa'))
  // The card that failed stays marked after another one is chosen
  expect(within(button('Mastercard')).getByText('Declined')).toBeDefined()
  await userEvent.click(button('Try Again: $4.75'))
  expect(await screen.findByRole('heading', { name: 'Order 1001 Was Placed' })).toBeDefined()
})

test('a second payment under way shows the short lines, and no card as declined', async () => {
  openOrder({
    handlers: {
      CONFIRM: () => ({ event: { type: 'FAILURE', message: 'Mastercard was declined.' } }),
      RETRY: () => new Promise(() => {}),
    },
  })
  await userEvent.click(button('Mastercard'))
  await userEvent.click(button('Place Order: $4.75'))
  await userEvent.click(await screen.findByRole('button', { name: 'Try Again: $4.75' }))
  expect(button('Placing Order')).toBeDefined()
  expect(screen.getByText('× Latte, medium')).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Large Latte' })).toBeNull()
  expect(screen.queryByText('Declined')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a payment that breaks off shows the error and the order as it was', async () => {
  openOrder({
    handlers: {
      CONFIRM() {
        throw new Error('no network')
      },
    },
  })
  await userEvent.click(button('Place Order: $4.75'))
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(button('Place Order: $4.75').disabled).toBe(false)
})

test('what the order leaves out is told until the order changes', async () => {
  const notice = 'I could not find “frappe” on the menu.'
  openOrder({ notice })
  expect(screen.getByText(notice)).toBeDefined()
  await userEvent.click(button('Large Latte'))
  expect(screen.queryByText(notice)).toBeNull()
})
