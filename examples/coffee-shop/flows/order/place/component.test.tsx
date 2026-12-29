// @vitest-environment jsdom
import type { FlowContext } from '@intentflow/core'
import { createTestClient, FlowTestProvider, type TestHandlers } from '@intentflow/react/testing'
import { act, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { describe, expect, test } from 'vitest'
import type { ItemId } from '../../../shop/menu.ts'
import { draftLine, type DraftLine, type Order } from '../../../shop/order.ts'
import { orderWith } from '../order.test.fixture.ts'
import { PlaceOrder } from './component.tsx'
import { placeOrderFlow, type PlaceOrderFlow } from './definition.ts'

const receipt = {
  orderId: '1001',
  customerFirstName: 'Alex',
  lines: [
    {
      itemId: 'latte',
      name: 'Latte',
      size: 'large',
      quantity: 1,
      extras: ['honey', 'oat-milk'],
      amount: 600,
    },
  ],
  total: 600,
  paidWith: 'Visa ending 4242',
  readyAt: '2026-05-04T08:01:30.000Z',
} as const satisfies FlowContext<PlaceOrderFlow>['receipt']

function openOrder({
  lines = [draftLine('latte')],
  notice = null,
  order,
  handlers,
}: {
  lines?: DraftLine[]
  notice?: string | null
  order?: Order
  handlers?: TestHandlers<PlaceOrderFlow>
} = {}) {
  const client = createTestClient({
    flow: placeOrderFlow,
    session: { userId: 'alex' },
    props: {
      lines,
      notice,
      paymentMethods: [
        { id: 'visa', label: 'Visa' },
        { id: 'bad', label: 'Mastercard', note: 'Always declined' },
      ],
      pickupPlace: '12 Market Street',
      order,
    },
    handlers,
  })
  render(
    <FlowTestProvider client={client}>
      <PlaceOrder />
    </FlowTestProvider>,
  )
  return client
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })

test('the total follows the size and the quantity', async () => {
  openOrder()
  await userEvent.click(button('Large Latte'))
  expect(button('Large Latte').getAttribute('aria-pressed')).toBe('true')
  await userEvent.click(button('One More Latte'))
  expect(button('Place Order: $10.50')).toBeDefined()
  await userEvent.click(button('One Fewer Latte'))
  expect(button('Place Order: $5.25')).toBeDefined()
})

test('it says where to pick the order up before it is paid for, and in the receipt', async () => {
  openOrder({ handlers: { CONFIRM: () => ({ event: { type: 'SUCCESS', ...receipt } }) } })
  const place = 'Pickup at 12 Market Street.'
  expect(screen.getByText(place)).toBeDefined()
  await userEvent.click(button('Place Order: $4.75'))
  expect(await screen.findByText(/Pickup was set for .* at 12 Market Street\.$/)).toBeDefined()
  expect(screen.queryByText(place)).toBeNull()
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
  expect(screen.queryByText(/^Pickup/)).toBeNull()
  await userEvent.click(button('Add Item'))
  expect(client.getState().flows[0]?.state).toBe('choosingItem')
  await client.raise({
    type: 'done.selected',
    output: { itemId: 'muffin', size: 'regular', quantity: 1, extras: [] },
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
  for (const name of [
    'Discard',
    'Add Item',
    'Large Latte',
    'One More Latte',
    'Latte Extras: None',
    'Visa',
  ]) {
    expect(button(name).disabled).toBe(true)
  }
  finishPayment?.()
  expect(await screen.findByRole('heading', { name: 'Order 1001 Was Placed' })).toBeDefined()
  expect(screen.getByText('Alex')).toBeDefined()
  expect(
    screen.getByText(/Paid with Visa ending 4242\. Pickup was set for .* at 12 Market Street/),
  ).toBeDefined()
  expect(await screen.findByRole('button', { name: 'Track Order' })).toBe(document.activeElement)
})

const declined = {
  type: 'FAILURE',
  message: 'Mastercard was declined.',
  paymentMethodId: 'bad',
} as const

test('the card that was declined is marked, not the one that is chosen now', async () => {
  openOrder({ handlers: { CONFIRM: () => ({ event: declined }) } })
  await userEvent.click(button('Place Order: $4.75'))
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(within(button('Mastercard')).getByText('Declined')).toBeDefined()
  expect(within(button('Visa')).queryByText('Declined')).toBeNull()
})

test('no card is marked when the shop refused the order for another reason', async () => {
  const message = 'We make at most 10 of one item.'
  openOrder({ handlers: { CONFIRM: () => ({ event: { type: 'FAILURE', message } }) } })
  await userEvent.click(button('Place Order: $4.75'))
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(screen.queryByText('Declined')).toBeNull()
})

test('a declined card is explained, and another one can be chosen', async () => {
  openOrder({
    handlers: {
      CONFIRM: () => ({ event: declined }),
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
    lines: [draftLine('latte', 'medium', 1, ['honey'])],
    handlers: {
      CONFIRM: () => ({ event: declined }),
      RETRY: () => new Promise(() => {}),
    },
  })
  await userEvent.click(button('Mastercard'))
  await userEvent.click(button('Place Order: $4.75'))
  await userEvent.click(await screen.findByRole('button', { name: 'Try Again: $4.75' }))
  expect(button('Placing Order')).toBeDefined()
  expect(screen.getByRole('listitem').textContent).toBe('1×\u00a0Latte, mediumwith honey$4.75')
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

test('what there is to know about the order is told until that changes', async () => {
  const notice = 'We make at most 10 of one item at a time, so we stopped at 10.'
  openOrder({ notice, lines: [draftLine('latte', 'medium', 10)] })
  expect(screen.getByText(notice)).toBeDefined()
  await userEvent.click(button('Large Latte'))
  expect(screen.getByText(notice)).toBeDefined()
  await userEvent.click(button('One Fewer Latte'))
  expect(screen.queryByText(notice)).toBeNull()
})

test('the receipt says what the shop took and charged, not what the card had', async () => {
  const notice = 'Your first try had already gone through, so this is the order as it was then.'
  openOrder({
    lines: [draftLine('mocha')],
    handlers: { CONFIRM: () => ({ event: { type: 'SUCCESS', ...receipt, notice } }) },
  })
  await userEvent.click(button('Mastercard'))
  await userEvent.click(button('Place Order: $5.25'))
  expect(await screen.findByText(notice)).toBeDefined()
  expect(screen.getByText(/^Paid with Visa ending 4242\./)).toBeDefined()
  expect(screen.getByRole('listitem').textContent).toBe(
    '1×\u00a0Latte, largewith honey and oat milk$6.00',
  )
  expect(screen.getByText('Total').parentElement?.textContent).toBe('Total$6.00')
})

/** An order that was placed, as the shop has it now */
async function openPlaced(status: Order['status'], notice?: string) {
  openOrder({
    order: orderWith(status),
    handlers: { CONFIRM: () => ({ event: { type: 'SUCCESS', ...receipt, notice } }) },
  })
  await userEvent.click(button('Place Order: $4.75'))
  return screen.findByRole('heading', { name: /^Order 1001/ })
}

test('a cancelled order says where the money goes, has no button, and its name is struck', async () => {
  const notice = 'Your first try had already gone through, so this is the order as it was then.'
  expect((await openPlaced('cancelled', notice)).textContent).toBe('Order 1001 Was Cancelled')
  expect(screen.getByText('$10.50 goes back to Visa ending 4242.')).toBeDefined()
  expect(screen.queryByText(/^Paid with/)).toBeNull()
  expect(screen.getByText('Alex').closest('.name-panel')?.querySelector('.strike')).not.toBeNull()
  expect(screen.getByText(notice)).toBeDefined()
  expect(screen.getByRole('listitem').textContent).toContain('Latte, large')
  expect(screen.queryByRole('button')).toBeNull()
  expect(document.querySelector('.card-actions')).toBeNull()
  // What said it when it happened is somewhere else
  expect(document.querySelector('.card')?.getAttribute('aria-live')).toBe('off')
})

test.each(['received', 'preparing', 'ready', 'picked_up'] as const)(
  'an order that is %s was placed, and can be tracked',
  async (status) => {
    expect((await openPlaced(status)).textContent).toBe('Order 1001 Was Placed')
    expect(screen.getByText(/^Paid with Visa ending 4242\. Pickup was set for/)).toBeDefined()
    expect(document.querySelector('.strike')).toBeNull()
    expect(button('Track Order')).toBeDefined()
    expect(document.querySelector('.card')?.getAttribute('aria-live')).toBeNull()
  },
)

const openBars = () => screen.queryAllByRole('button', { expanded: true }).map(nameOf)
const nameOf = (element: HTMLElement) => element.getAttribute('aria-label')
const extrasBar = (name: string) => button(new RegExp(`^${name} Extras: `))
const isOpen = (name: string) => extrasBar(name).getAttribute('aria-expanded') === 'true'

describe('extras', () => {
  test('they go into a drink and out of it, and into the price', async () => {
    openOrder()
    expect(isOpen('Latte')).toBe(false)
    expect(screen.queryByRole('button', { name: /^Oat Milk/ })).toBeNull()
    await userEvent.click(button('Latte Extras: None'))
    expect(isOpen('Latte')).toBe(true)
    expect(button('Oat Milk, $0.75 more').textContent).toBe('Oat Milk+$0.75')
    expect(button('Honey, free').textContent).toBe('Honey')

    await userEvent.click(button('Oat Milk, $0.75 more'))
    await userEvent.click(button('Honey, free'))
    // In the order of the menu, whatever came first
    expect(extrasBar('Latte').getAttribute('aria-label')).toBe('Latte Extras: Honey, Oat Milk')
    expect(within(extrasBar('Latte')).getByText('Honey, Oat Milk').className).toBe('handwriting')
    expect(button('Oat Milk, $0.75 more').getAttribute('aria-pressed')).toBe('true')
    expect(button('Place Order: $5.50')).toBeDefined()

    await userEvent.click(button('Oat Milk, $0.75 more'))
    expect(button('Latte Extras: Honey')).toBeDefined()
    expect(button('Place Order: $4.75')).toBeDefined()
  })

  test('one line has them open at a time, and each changes its own', async () => {
    openOrder({ lines: [draftLine('latte'), draftLine('mocha'), draftLine('croissant')] })
    expect(screen.queryByRole('button', { name: /^Butter Croissant Extras/ })).toBeNull()
    await userEvent.click(extrasBar('Latte'))
    await userEvent.click(extrasBar('Mocha'))
    expect([isOpen('Latte'), isOpen('Mocha')]).toEqual([false, true])
    await userEvent.click(button('Sugar, free'))
    expect(button('Mocha Extras: Sugar')).toBeDefined()
    expect(button('Latte Extras: None')).toBeDefined()

    // The mocha is the first line now, and its extras stay open
    await userEvent.click(button('Remove Latte'))
    expect(isOpen('Mocha')).toBe(true)
    await userEvent.click(extrasBar('Mocha'))
    expect(isOpen('Mocha')).toBe(false)
  })

  test('what is open stays with its line when words take another one out', async () => {
    const client = openOrder({
      lines: [draftLine('latte'), draftLine('mocha'), draftLine('chai'), draftLine('matcha')],
    })
    const remove = (item: ItemId) =>
      act(() => client.send(client.instanceId, { type: 'REMOVE_ITEM', item }))
    await userEvent.click(extrasBar('Masala Chai'))
    // Below it, and above it
    await remove('matcha')
    expect(openBars()).toEqual(['Masala Chai Extras: None'])
    await remove('latte')
    expect(openBars()).toEqual(['Masala Chai Extras: None'])
    // The line itself: the one that takes its place stays closed
    await userEvent.click(extrasBar('Mocha'))
    await remove('mocha')
    expect(openBars()).toEqual([])
  })

  test('a double press on the bar opens it, and does not close it again', async () => {
    openOrder()
    await userEvent.dblClick(extrasBar('Latte'))
    expect(isOpen('Latte')).toBe(true)
  })
})

test('while the menu is open only Add Item keeps focus, and opens no second one', async () => {
  const client = openOrder()
  await userEvent.click(button('Add Item'))
  expect(client.getState().flows[0]?.state).toBe('choosingItem')
  expect(button('Place Order: $4.75').disabled).toBe(true)
  expect(button('Large Latte').disabled).toBe(true)
  expect(document.activeElement).toBe(button('Add Item'))
  const before = client.getState()
  await userEvent.click(button('Add Item'))
  expect(client.getState()).toEqual(before)
})
