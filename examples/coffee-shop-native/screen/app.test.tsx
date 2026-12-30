import AsyncStorage from '@react-native-async-storage/async-storage'
import { createShopFlows } from '@intentflow/coffee-shop/flows/registry.ts'
import { createShopClient } from '@intentflow/coffee-shop/shop/client.ts'
import type { FlowSnapshot } from '@intentflow/core'
import type { FlowClient } from '@intentflow/react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  type AppStateStatus,
  type ViewStyle,
} from 'react-native'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { shopMarkSmile } from '../components/mark-paths.ts'
import { components } from '../flows/index.ts'
import type * as connection from './connection.ts'
import { Root } from './root.tsx'
import { openShop as openServer, type Fetch, type ShopOptions } from './shop.test.fixture.ts'

const device = vi.hoisted(() => ({ fetch: undefined as Fetch | undefined }))

// The native module below it does not run in Node. Everything above it is what the app has
vi.mock('expo/fetch', () => ({
  fetch: (url: string, init: RequestInit) => device.fetch!(url, init),
}))

const app = vi.hoisted(() => ({ client: undefined as FlowClient | undefined }))

// Leaves the client of the app here, for what no press in it does
vi.mock('./connection.ts', async (importOriginal) => {
  const { connect } = await importOriginal<typeof connection>()
  return { connect: async () => (app.client = await connect()) }
})

/** Has the app talk to a shop of its own */
function openShop(options?: ShopOptions) {
  const shop = openServer(options)
  device.fetch = shop.fetch
  return shop
}

/** What tells the device to scroll. It has no types, as an app is not to import it */
const { default: scrollCommands } = await vi.importActual<{
  default: Record<'scrollTo' | 'scrollToEnd', (view: unknown) => void>
}>('react-native/Libraries/Components/ScrollView/ScrollViewCommands')

type Element = Awaited<ReturnType<typeof screen.findByText>>

let presses = 0

/** Each press is at a place of its own, as two at the same place within half a second are a double tap */
async function press(element: Element, pageY = (presses += 1) * 100) {
  await fireEvent.press(element, { nativeEvent: { pageX: 0, pageY } })
}

const button = (name: string) => screen.findByRole('button', { name, disabled: false })
const pressButton = async (name: string) => press(await button(name))
const heading = (name: string) => screen.findByRole('header', { name })
const overlays = () => screen.container.queryAll(({ type }) => type === 'ModalHostView')

async function ask(text: string) {
  await fireEvent.changeText(await screen.findByLabelText('Message'), text)
  await pressButton('Send')
}

/** Nothing the app asks from here on reaches the shop */
function disconnect() {
  // Where the app reports what broke
  vi.spyOn(console, 'error').mockImplementation(() => {})
  device.fetch = async () => {
    // As expo/fetch does it: no TypeError, unlike a browser
    throw new Error('fetch failed: Could not connect to the server.')
  }
}

/** Orders a large latte, pays and opens its tracker */
async function track() {
  await pressButton('Order a Large Latte')
  await pressButton('Place Order: $5.25')
  await pressButton('Track Order')
  expect(await screen.findByLabelText('Received, done')).toBeDefined()
}

/** The button of the question; the tracker behind it has one of the same name */
async function confirmCancelling() {
  await screen.findByRole('header', { name: /^Cancel Order .*\?$/ })
  await press(screen.getAllByRole('button', { name: 'Cancel Order' }).at(-1)!)
}

/** Opens an order for a drink as a button elsewhere in an app would */
const openOrder = async (...items: string[]) =>
  act(async () => app.client!.invoke('order.place', { lines: items.map((item) => ({ item })) }))

const labelOf = ({ props }: Element) => String(props['accessibilityLabel'] ?? '')
const isHidden = ({ props }: Element) => (props['style'] as ViewStyle).display === 'none'

/** The words that are drawn, with a space between two texts */
const drawnText = (node: Element | string): string =>
  typeof node === 'string' ? node : node.children.map(drawnText).filter(Boolean).join(' ')

/** The card of a Flow in the feed, collapsed or not */
const isCard = ({ props }: Element) => props['testID'] !== undefined
const cards = () => screen.container.queryAll(isCard)

function titleOf(card: Element): string {
  if (!isHidden(card)) {
    return `[${drawnText(card.queryAll(({ props }) => props['accessibilityRole'] === 'header')[0]!)}]`
  }
  const [strip] = card.parent!.children as Element[]
  return `(${labelOf(strip!)})`
}

/** Each Flow and each text of the feed, from its top. A collapsed Flow has the words of its strip */
const feed = () =>
  screen.container
    .queryAll((element) => isCard(element) || /^(You|The shop) said: /.test(labelOf(element)))
    .map((element) =>
      isCard(element) ? titleOf(element) : labelOf(element).replace(/^(You|The shop) said: /, ''),
    )

/** The drinks whose extras can be chosen now */
const openBars = () =>
  screen.getAllByRole('button', { name: / Extras: /, expanded: true }).map(labelOf)

const placeholder = () => screen.getByLabelText('Message').props['placeholder']

/** Waits until the device keeps the text, which is written after the fact */
const kept = async (key: string, text: string) =>
  waitFor(async () => expect(await AsyncStorage.getItem(key)).toContain(text))

/** Whether the hand has checked it. The other drawing in a strip is its plus or minus */
const isChecked = (element: Element) => element.queryAll(({ type }) => type === 'Svg').length === 2

/** The drawings of the shop's logo in it */
const marksIn = (element: Element) =>
  element.queryAll(({ props }) => props['d'] === shopMarkSmile).length

const strip = async (name: string | RegExp) =>
  screen.findByRole('button', { name, expanded: false })

/** What the screen reader was told, in order */
let announced: string[] = []

beforeEach(async () => {
  await AsyncStorage.clear()
  announced = []
  vi.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation((text) => {
    announced.push(text)
  })
})

describe('every Flow the shop can open', () => {
  const intentIds = createShopFlows(createShopClient({ url: '' }))
    .getFlows()
    .map(({ intentId }) => intentId)

  test('is one at least', () => expect(intentIds).not.toHaveLength(0))

  test.each(intentIds)('has a component here: %s', (intentId) => {
    expect(components.get(intentId)).toBeDefined()
  })
})

describe('an order', () => {
  test('opens for a prompt, and its size and quantity change', async () => {
    openShop()
    await render(<Root />)
    await ask('Two large lattes, please')

    expect(await heading('Your Order')).toBeDefined()
    expect(screen.getByLabelText('You said: Two large lattes, please')).toBeDefined()
    expect(screen.getByLabelText('Message').props['value']).toBe('')
    expect(screen.getByRole('button', { name: 'Large Latte', selected: true })).toBeDefined()
    expect(screen.getByLabelText('2 of Latte')).toBeDefined()
    expect(screen.getByLabelText('Total $10.50')).toBeDefined()
    expect(screen.getByText('Pickup at Friendly Face, 12 Market Street.')).toBeDefined()

    await pressButton('Small Latte')
    expect(await screen.findByRole('button', { name: 'Small Latte', selected: true })).toBeDefined()
    await pressButton('One More Latte')
    expect(await screen.findByLabelText('Total $12.75')).toBeDefined()
    expect(announced).toEqual(
      expect.arrayContaining(['Place Order is open', '3 of Latte', 'Total $12.75']),
    )
  })

  test('has the extras of each drink behind a bar that says what is in it', async () => {
    openShop()
    await render(<Root />)
    await ask('A cappuccino with honey and a croissant')
    const bar = await screen.findByRole('button', {
      name: 'Cappuccino Extras: Honey',
      expanded: false,
    })
    // Nothing goes into a pastry
    expect(screen.queryByRole('button', { name: /^Butter Croissant Extras/ })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()

    await press(bar)
    expect(
      await screen.findByRole('checkbox', { name: 'Honey, free', checked: true }),
    ).toBeDefined()
    expect(screen.getAllByRole('checkbox').map(labelOf)).toEqual([
      'Honey, free',
      'Sugar, free',
      'Vanilla Syrup, free',
      'Caramel Syrup, free',
      'Oat Milk, $0.75 more',
      'Extra Shot, $1.00 more',
    ])
    expect(screen.getByText('+$0.75')).toBeDefined()
    await press(screen.getByRole('checkbox', { name: 'Oat Milk, $0.75 more' }))
    expect(await screen.findByLabelText('Total $9.00')).toBeDefined()
    await press(screen.getByRole('checkbox', { name: 'Honey, free' }))
    expect(
      await screen.findByRole('button', { name: 'Cappuccino Extras: Oat Milk', expanded: true }),
    ).toBeDefined()
  })

  test('shows the extras of one line at a time, and they stay with it when one above goes', async () => {
    openShop()
    await render(<Root />)
    await openOrder('latte', 'mocha', 'chai')
    await press(await screen.findByRole('button', { name: 'Latte Extras: None' }))
    await press(screen.getByRole('button', { name: 'Mocha Extras: None' }))
    expect(openBars()).toEqual(['Mocha Extras: None'])

    await pressButton('Remove Latte')
    await waitFor(() => expect(screen.queryByLabelText('1 of Latte')).toBeNull())
    expect(openBars()).toEqual(['Mocha Extras: None'])
    await pressButton('Remove Mocha')
    await waitFor(() => expect(screen.queryByLabelText('1 of Mocha')).toBeNull())
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  test('the extras that are open stay with their line when words take out another', async () => {
    openShop()
    await render(<Root />)
    await openOrder('latte', 'mocha', 'chai')
    await press(await screen.findByRole('button', { name: 'Masala Chai Extras: None' }))
    await ask('remove the latte')
    await waitFor(() => expect(screen.queryByLabelText('1 of Latte')).toBeNull())
    expect(openBars()).toEqual(['Masala Chai Extras: None'])
    await press(screen.getByRole('button', { name: 'Mocha Extras: None' }))
    await ask('remove the mocha')
    await waitFor(() => expect(screen.queryByLabelText('1 of Mocha')).toBeNull())
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  test('has the words of its extras under the line when it is placed and tracked', async () => {
    openShop()
    await render(<Root />)
    await ask('A cappuccino with honey and an extra shot')
    await pressButton('Place Order: $5.50')
    await pressButton('Track Order')
    await screen.findByLabelText('Received, done')
    const line = '1 × Cappuccino, medium, with honey and extra shot, $5.50'
    // On the tracker, and on the card of the order when its strip is opened
    expect(screen.getAllByLabelText(line)).toHaveLength(1)
    await press(await strip(/^Order 1001 Was Placed/))
    expect(screen.getAllByLabelText(line)).toHaveLength(2)
    expect(screen.getAllByText('with honey and extra shot')).toHaveLength(2)
  })

  test('shows what the shop took when the first answer was lost and the order was changed since', async () => {
    const { network } = openShop()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await button('Place Order: $5.25')
    network.current = async (_request, send) => {
      await send()
      throw new Error('The connection was lost')
    }
    await pressButton('Place Order: $5.25')
    expect(await screen.findByText('The shop cannot be reached. Please try again.')).toBeDefined()

    network.current = (_request, send) => send()
    await pressButton('One More Latte')
    await press(await screen.findByRole('radio', { name: 'Gift Card' }))
    await pressButton('Place Order: $10.50')
    expect(await heading('Order 1001 Was Placed')).toBeDefined()
    expect(screen.getByText(/^Paid with Visa ending 4242\./)).toBeDefined()
    const notice = 'Your first try had already gone through, so this is the order as it was then.'
    expect(screen.getByText(notice)).toBeDefined()
    expect(announced).toContain(notice)
    expect(screen.getByLabelText('1 × Latte, large, $5.25')).toBeDefined()
    expect(screen.getByLabelText('Total $5.25')).toBeDefined()
  })

  test('takes an item from the menu in a sheet', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await pressButton('Add Item')

    expect(await heading('Add an Item')).toBeDefined()
    const [sheet] = overlays()
    expect(sheet?.props).toMatchObject({ animationType: 'slide' })
    await pressButton('Pastries, Category')
    await pressButton('Choose Butter Croissant')
    expect(await heading('Butter Croissant')).toBeDefined()
    await pressButton('One More Butter Croissant')
    await pressButton('Add Item: $7.50')

    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(screen.getByLabelText('2 of Butter Croissant')).toBeDefined()
    expect(screen.getByLabelText('Total $12.75')).toBeDefined()
  })

  test('goes back from an item to the menu, and closes the sheet with nothing added', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await pressButton('Add Item')
    await pressButton('Choose Mocha')
    await pressButton('Back to Menu')
    expect(await button('Choose Mocha')).toBeDefined()
    await pressButton('Close')
    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(screen.getByLabelText('Total $5.25')).toBeDefined()
  })

  test('is paid, tracked and cancelled', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await press(await screen.findByRole('radio', { name: 'Visa ending 4242' }))
    await pressButton('Place Order: $5.25')
    await pressButton('Track Order')
    expect(announced).toContainEqual(expect.stringMatching(/^Order 1001 Was Placed\. Pickup: \d/))

    expect(await screen.findByLabelText('Received, done')).toBeDefined()
    // The order that was placed has collapsed above it
    expect(screen.getAllByLabelText('1 × Latte, large, $5.25')).toHaveLength(1)
    await strip('Order 1001 Was Placed. 1 × Latte, large. $5.25.')
    await pressButton('Cancel Order')
    await waitFor(() => expect(overlays()[0]?.props).toMatchObject({ animationType: 'fade' }))
    await confirmCancelling()

    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(await heading('Cancelled')).toBeDefined()
    expect(await button('Order Again')).toBeDefined()
    expect(feed()).toEqual([
      'Order a Large Latte',
      '(Order 1001 Was Cancelled. $5.25 goes back to Visa ending 4242.)',
      '[Order 1001]',
    ])
    // The tracker says it, and the order above it does not say it again
    expect(announced.filter((text) => /cancelled/i.test(text))).toEqual([
      'Cancelled. $5.25 goes back to Visa ending 4242.',
    ])
  })

  test('is tried again with another card after one was declined', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await press(await screen.findByRole('radio', { name: 'Mastercard ending 0002' }))
    await pressButton('Place Order: $5.25')
    const declined = /^Mastercard ending 0002 was declined/
    expect(await screen.findByText(declined)).toBeDefined()
    expect(announced).toContainEqual(expect.stringMatching(declined))

    await press(screen.getByRole('radio', { name: 'Visa ending 4242' }))
    await pressButton('Try Again: $5.25')
    expect(await heading('Order 1001 Was Placed')).toBeDefined()
    expect(screen.getByText(/^Paid with Visa ending 4242\./)).toBeDefined()
  })

  test('says so when its last line is removed, and the screen reader goes on at Add Item', async () => {
    const moved = vi.spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    openShop()
    await render(<Root />)
    await ask('A latte and a mocha, please')
    await pressButton('Remove Latte')
    await waitFor(() => expect(screen.queryByLabelText('1 of Latte')).toBeNull())
    expect(moved).not.toHaveBeenCalled()

    await pressButton('Remove Mocha')
    const empty = 'Nothing here yet. Add something from the menu.'
    expect(await screen.findByText(empty)).toBeDefined()
    expect(announced).toContain(empty)
    expect(moved).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'focus')
    expect(screen.queryByRole('radio')).toBeNull()
    expect(await button('Add Item')).toBeDefined()
  })

  test('says how many of one item the shop makes', async () => {
    openShop()
    await render(<Root />)
    await ask('Twelve large lattes, please')
    const limit = 'We make at most 10 of one item at a time, so we stopped at 10.'
    expect(await screen.findByText(limit)).toBeDefined()
    expect(announced).toContain(limit)
    expect(screen.getByLabelText('10 of Latte')).toBeDefined()
  })

  test('is put away with Discard', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await pressButton('Discard')
    await waitFor(() => expect(screen.queryByRole('header', { name: 'Your Order' })).toBeNull())
  })

  test('of a double tap only the first half counts, unless it counts something', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    const more = await button('One More Latte')
    await press(more, 5)
    await press(more, 5)
    expect(await screen.findByLabelText('3 of Latte')).toBeDefined()

    const addItem = await button('Add Item')
    await press(addItem, 500)
    // What opened under the finger
    await press(await button('Choose Espresso'), 500)
    expect(await button('Choose Espresso')).toBeDefined()
    await pressButton('Close')

    // The extras come under the finger too, and each of them counts both halves
    const bar = await button('Latte Extras: None')
    await press(bar, 1000)
    await press(bar, 1000)
    expect(openBars()).toEqual(['Latte Extras: None'])
    const honey = await screen.findByRole('checkbox', { name: 'Honey, free' })
    await press(honey, 1500)
    await screen.findByRole('checkbox', { name: 'Honey, free', checked: true })
    await press(honey, 1500)
    expect(
      await screen.findByRole('checkbox', { name: 'Honey, free', checked: false }),
    ).toBeDefined()
  })

  test('nothing in it can be changed while the payment runs', async () => {
    const { network } = openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await pressButton('Latte Extras: None')
    network.current = () => new Promise(() => {})
    await pressButton('Place Order: $5.25')
    const bar = { name: 'Latte Extras: None', disabled: true, expanded: true }
    expect(await screen.findByRole('button', bar)).toBeDefined()
    expect(screen.queryByRole('checkbox', { disabled: false })).toBeNull()
    expect(screen.getAllByRole('checkbox', { disabled: true })).toHaveLength(6)
  })
})

/** Stands in for the system, which says when the app is in front */
function watchAppState() {
  const listeners = new Set<(state: AppStateStatus) => void>()
  vi.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.add(listener as (state: AppStateStatus) => void)
    return { remove: () => listeners.delete(listener as (state: AppStateStatus) => void) }
  })
  return async (state: AppStateStatus) =>
    act(async () => listeners.forEach((listen) => listen(state)))
}

describe('a placed order', () => {
  test('the tracker asks again when it appears, and when the app comes to the front', async () => {
    const become = watchAppState()
    const { pass, requests } = openShop()
    const lookups = () => requests.filter(({ url }) => url.endsWith('/api/orders/1001')).length
    await render(<Root />)
    await track()
    // Once for the Flow to open, and once more as its card appears
    await waitFor(() => expect(lookups()).toBeGreaterThan(1))
    await button('Refresh')
    expect(screen.getByText(/ Pickup at Friendly Face, 12 Market Street\.$/)).toBeDefined()
    expect(screen.getByText('Paid with Visa ending 4242.')).toBeDefined()

    pass(45)
    const before = lookups()
    await become('inactive')
    await become('active')
    expect(lookups()).toBe(before)
    expect(screen.queryByRole('header', { name: 'Preparing' })).toBeNull()

    await become('background')
    await become('active')
    expect(await heading('Preparing')).toBeDefined()
    // The order has moved on, so the card of the order asks for it too
    await waitFor(() => expect(lookups()).toBe(before + 2))
    await become('background')
    await become('active')
    await button('Refresh')
    // It has not, so nobody else has to
    expect(lookups()).toBe(before + 3)
  })

  test('shows how far it is when it is refreshed', async () => {
    const { pass } = openShop()
    await render(<Root />)
    await track()
    pass(45)
    await pressButton('Refresh')
    expect(await heading('Preparing')).toBeDefined()
    expect(announced).toContainEqual(expect.stringMatching(/^Preparing\. We are making it now/))
  })

  test('is kept, and can still be cancelled', async () => {
    openShop()
    await render(<Root />)
    await track()
    await pressButton('Cancel Order')
    await pressButton('Keep Order')
    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(await heading('Received')).toBeDefined()
    await pressButton('Cancel Order')
    await confirmCancelling()
    expect(await heading('Cancelled')).toBeDefined()
  })

  test('has its question over it, at work, until the shop has told how the order is', async () => {
    const { fetch } = openShop()
    await render(<Root />)
    await track()
    for (const [answer, atWork] of [
      ['Keep Order', 'Keep Order'],
      ['Cancel Order', 'Cancelling'],
    ] as const) {
      // oxlint-disable no-await-in-loop -- one after the other
      await pressButton('Cancel Order')
      await screen.findByRole('header', { name: /^Cancel Order .*\?$/ })
      let letGo!: () => void
      const isLetGo = new Promise<void>((resolve) => {
        letGo = resolve
      })
      device.fetch = async (url, init) => {
        if ((init?.method ?? 'GET') === 'GET') await isLetGo
        return fetch(url, init)
      }
      await press(screen.getAllByRole('button', { name: answer }).at(-1)!)
      expect(await screen.findByRole('button', { name: atWork, busy: true })).toBeDefined()
      expect(overlays()).toHaveLength(1)
      expect(screen.getByRole('header', { name: /^Cancel Order .*\?$/ })).toBeDefined()
      expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
      expect(screen.queryByRole('header', { name: 'Cancelled' })).toBeNull()

      await act(async () => letGo())
      await waitFor(() => expect(overlays()).toHaveLength(0))
      // oxlint-enable no-await-in-loop
    }
    expect(await heading('Cancelled')).toBeDefined()
    expect(announced.filter((text) => /Is Cancelled/.test(text))).toEqual([])
  })

  test('does not say that it is cancelling when somebody cancelled the order elsewhere', async () => {
    const { fetch, requests } = openShop()
    await render(<Root />)
    await track()
    await pressButton('Cancel Order')
    await screen.findByRole('header', { name: /^Cancel Order .*\?$/ })
    const { url } = requests.findLast((request) => /\/api\/orders\/\w+$/.test(request.url))!
    const answer = await fetch(`${url}/cancellation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'elsewhere' },
      body: '{}',
    })
    expect(answer.status).toBe(200)

    let letGo!: () => void
    const isLetGo = new Promise<void>((resolve) => {
      letGo = resolve
    })
    let reads = 0
    device.fetch = async (target, init) => {
      // The first tells the question, and the second the tracker below it
      if ((init?.method ?? 'GET') === 'GET' && (reads += 1) > 1) await isLetGo
      return fetch(target, init)
    }
    let refreshed!: Promise<void>
    await act(async () => {
      refreshed = app.client!.refresh({ record: 'order', id: url.split('/').at(-1)! })
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull())
    expect(overlays()).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Cancelling' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Keep Order', disabled: false })).toBeNull()

    await act(async () => {
      letGo()
      await refreshed
    })
    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(await heading('Cancelled')).toBeDefined()
  })

  test('says why it can no longer be cancelled', async () => {
    const { pass } = openShop()
    await render(<Root />)
    await track()
    await pressButton('Cancel Order')
    pass(120)
    await confirmCancelling()

    expect(await heading('Too Late to Cancel Order 1001')).toBeDefined()
    const refusal = 'Order 1001 is ready for pickup, so it can no longer be cancelled.'
    expect(screen.getByText(refusal)).toBeDefined()
    expect(announced).toContain(refusal)
    await press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(await heading('Ready')).toBeDefined()
  })
})

test('the menu puts extras into a drink, with the full price on the button', async () => {
  openShop()
  await render(<Root />)
  await pressButton('Show Me the Menu')
  await pressButton('Choose Cappuccino')
  await press(await screen.findByRole('checkbox', { name: 'Oat Milk, $0.75 more', checked: false }))
  await press(await screen.findByRole('checkbox', { name: 'Honey, free' }))
  await press(await screen.findByRole('checkbox', { name: 'Honey, free', checked: true }))
  await pressButton('Order This: $5.25')
  expect(await button('Cappuccino Extras: Oat Milk')).toBeDefined()
  // What was taken stays on the card of the menu
  expect(screen.getByLabelText('1 × Cappuccino, medium, with oat milk, $5.25')).toBeDefined()
})

test('a pastry of the menu has no extras', async () => {
  openShop()
  await render(<Root />)
  await pressButton('Show Me the Menu')
  await pressButton('Pastries, Category')
  await pressButton('Choose Blueberry Muffin')
  await button('Order This: $3.50')
  expect(screen.queryByText('Extras')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

test('the menu takes an item on to an order', async () => {
  openShop()
  await render(<Root />)
  await pressButton('Show Me the Menu')
  expect(await heading('Menu')).toBeDefined()
  await pressButton('Choose Cappuccino')
  await pressButton('Large Cappuccino, $5.00')
  await pressButton('Order This: $5.00')
  expect(await heading('Your Order')).toBeDefined()
  expect(screen.getByRole('button', { name: 'Large Cappuccino', selected: true })).toBeDefined()
})

test('asks what is missing, with the answers as buttons', async () => {
  openShop()
  await render(<Root />)
  await pressButton('Where Is My Order?')
  expect(await screen.findByText('You have not ordered anything yet.')).toBeDefined()
  await pressButton('Place Order')
  expect(await heading('Your Order')).toBeDefined()
})

test('shows a failed request, and a second try works', async () => {
  const warn = vi.spyOn(console, 'warn')
  const { fetch } = openShop()
  await render(<Root />)
  await button('Show Me the Menu')
  disconnect()
  await pressButton('Order a Large Latte')
  const problem = await screen.findByRole('alert')
  const { children } = problem.props as { children: string }
  expect(announced).toContain(children)
  expect(warn).not.toHaveBeenCalled()

  device.fetch = fetch
  await pressButton('Order a Large Latte')
  expect(await heading('Your Order')).toBeDefined()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('says so for a Flow that it has no component for', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(components, 'get').mockReturnValue(undefined)
  openShop()
  await render(<Root />)
  await pressButton('Show Me the Menu')
  expect(await screen.findByText('This app cannot show Menu.')).toBeDefined()
  await pressButton('Dismiss')
  await waitFor(() => expect(screen.queryByText('This app cannot show Menu.')).toBeNull())
})

test('the first screen says what the shop is', async () => {
  openShop()
  await render(<Root />)
  const words =
    "This shop is a demo of IntentFlow. You are signed in as Alex Rivera. What you ask for opens as a Flow: a typed screen that runs in this app, and asks the shop's API when it matters."
  expect(await screen.findByText(words)).toBeDefined()
})

test('"order it" in the chat takes the item of the menu on to an order', async () => {
  openShop()
  await render(<Root />)
  await pressButton('Show Me the Menu')
  await pressButton('Choose Cappuccino')
  await button('Order This: $4.50')
  await ask('order it')
  expect(await button('Place Order: $4.50')).toBeDefined()
  expect(feed()).toEqual(['Show Me the Menu', 'order it', '[Menu]', '[Your Order]'])
})

describe('the feed', () => {
  test('a second order collapses the first to its strip', async () => {
    openShop()
    await render(<Root />)
    await ask('A large latte')
    await pressButton('Place Order: $5.25')
    await heading('Order 1001 Was Placed')
    await ask('A mocha')
    await button('Place Order: $5.25')
    expect(feed()).toEqual([
      'A large latte',
      '(Order 1001 Was Placed. 1 × Latte, large. $5.25.)',
      'A mocha',
      '[Your Order]',
    ])
    const placed = await strip(/^Order 1001 Was Placed/)
    expect(isChecked(placed)).toBe(true)
    // The card is still there, behind the strip
    expect(
      screen.getByText(/^Paid with Visa ending 4242\./, { includeHiddenElements: true }),
    ).toBeDefined()
    expect(screen.queryByText(/^Paid with Visa ending 4242\./)).toBeNull()
  })

  test('each order that a press opens is announced, in the same words too', async () => {
    openShop()
    await render(<Root />)
    await button('Send')
    await openOrder('latte')
    await openOrder('mocha')
    await button('Place Order: $5.25')
    expect(announced.filter((text) => text === 'Place Order is open')).toHaveLength(2)
  })

  test('make it large moves the order to the end, with what was open and chosen in it', async () => {
    openShop()
    await render(<Root />)
    await ask('A latte')
    await press(await screen.findByRole('radio', { name: 'Gift Card' }))
    await pressButton('Latte Extras: None')
    await ask('make it large')
    await button('Place Order: $5.25')
    expect(feed()).toEqual(['A latte', 'make it large', '[Your Order]'])
    expect(screen.getByRole('radio', { name: 'Gift Card', checked: true })).toBeDefined()
    expect(screen.getByRole('checkbox', { name: 'Honey, free' })).toBeDefined()
  })

  test('the menu and the tracker leave an open order as it is', async () => {
    openShop()
    await render(<Root />)
    await ask('A large latte')
    await pressButton('Place Order: $5.25')
    await heading('Order 1001 Was Placed')
    await ask('A mocha')
    await button('Place Order: $5.25')
    await ask('show me the menu')
    await heading('Menu')
    await ask('where is my order')
    await heading('Order 1001')
    expect(feed()).toEqual([
      'A large latte',
      '(Order 1001 Was Placed. 1 × Latte, large. $5.25.)',
      'A mocha',
      '[Your Order]',
      'show me the menu',
      '[Menu]',
      'where is my order',
      '[Order 1001]',
    ])
  })

  test('Discard in the second order opens the first again, with its strip above it', async () => {
    openShop()
    await render(<Root />)
    await button('Send')
    await openOrder('latte')
    expect(screen.queryByRole('button', { name: /^Your Order/ })).toBeNull()
    await openOrder('mocha')
    await strip('Your Order. 1 × Latte, medium. $4.75. Not placed yet.')
    await pressButton('Discard')
    await button('Place Order: $4.75')
    expect(feed()).toEqual(['[Your Order]'])
    expect(await screen.findByRole('button', { name: /^Your Order/, expanded: true })).toBeDefined()
  })

  test('a pressed strip opens the order as it was, and collapses it again', async () => {
    openShop()
    await render(<Root />)
    await button('Send')
    await openOrder('latte')
    await pressButton('Latte Extras: None')
    await press(await screen.findByRole('checkbox', { name: 'Honey, free' }))
    await openOrder('mocha')
    const collapsed = await strip(/^Your Order\. 1 × Latte, medium, with honey\./)
    // Only what is finished has a check mark
    expect(isChecked(collapsed)).toBe(false)
    await press(collapsed, 700)
    // The second half of a double tap does not collapse it again
    await press(
      await screen.findByRole('button', { name: /^Your Order\. .*Latte/, expanded: true }),
      700,
    )
    expect(
      await screen.findByRole('checkbox', { name: 'Honey, free', checked: true }),
    ).toBeDefined()
    expect(feed()).toEqual(['[Your Order]', '[Your Order]'])

    await press(screen.getByRole('button', { name: /^Your Order\. .*Latte/, expanded: true }))
    expect(await strip(/^Your Order\. .*Latte/)).toBeDefined()
  })

  test('a payment that is declined in a collapsed order is announced, and the order stays a strip', async () => {
    const { network } = openShop()
    let answer: (() => void) | undefined
    await render(<Root />)
    await button('Send')
    await openOrder('latte')
    await press(await screen.findByRole('radio', { name: 'Mastercard ending 0002' }))
    network.current = async ({ method }, send) => {
      if (method === 'POST') await new Promise<void>((resolve) => (answer = resolve))
      return send()
    }
    await pressButton('Place Order: $4.75')
    await waitFor(() => expect(answer).toBeDefined())
    await openOrder('mocha')
    await strip('Your Order. Placing the order.')
    expect(announced).not.toContainEqual(expect.stringMatching(/declined/))

    answer?.()
    const problem = 'Your Order. The payment did not go through. Not placed yet.'
    await strip(problem)
    expect(announced).toContainEqual(expect.stringMatching(/^Mastercard ending 0002 was declined/))
    expect(feed()).toEqual([`(${problem})`, '[Your Order]'])
  })

  test('an answer that takes the place of the open order closes it', async () => {
    openShop()
    await render(<Root />)
    await ask('A latte')
    await button('Place Order: $4.75')
    await ask('never mind, a mocha with cinnamon')
    const answer = await button('Go On Without It')
    // Nothing closes before the answer
    expect(feed()).toHaveLength(4)
    expect(app.client!.getState().flows).toHaveLength(1)
    expect(placeholder()).toBe('Or say it in your own words')
    // What it opens is said too
    expect(answer.props['accessibilityHint']).toMatch(/^Place Order, with items .*mocha/)

    await press(answer)
    await button('Medium Mocha')
    expect(feed()).toEqual([
      'A latte',
      'never mind, a mocha with cinnamon',
      expect.stringContaining('"cinnamon"'),
      'Go On Without It',
      '[Your Order]',
    ])
    expect(app.client!.getState().flows).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Go On Without It' })).toBeNull()
    expect(placeholder()).toBe('Two small cappuccinos, please')
    expect(announced).not.toContain('Go On Without It')
  })

  test("each card has the shop's mark beside its title, and no strip or overlay has one", async () => {
    openShop()
    await render(<Root />)
    await ask('show me the menu')
    await heading('Menu')
    await track()
    expect(cards().map(titleOf)).toEqual([
      '[Menu]',
      '(Order 1001 Was Placed. 1 × Latte, large. $5.25.)',
      '[Order 1001]',
    ])
    expect(cards().map(marksIn)).toEqual([1, 1, 1])
    // Those and the one in the masthead
    expect(marksIn(screen.container)).toBe(4)
    expect(marksIn(await strip(/^Order 1001 Was Placed/))).toBe(0)
    // Two texts beside and below the mark, read out as one
    expect(screen.getAllByRole('header', { name: /^Order 1001/ }).map(labelOf)).toEqual([
      'Order 1001',
    ])

    await pressButton('Cancel Order')
    await screen.findByRole('header', { name: 'Cancel Order 1001?' })
    expect(marksIn(overlays()[0]!)).toBe(0)
    await pressButton('Close')
    await waitFor(() => expect(overlays()).toHaveLength(0))
    await openOrder('mocha')
    await pressButton('Add Item')
    await heading('Add an Item')
    expect(marksIn(overlays()[0]!)).toBe(0)
  })

  test('Track Order collapses the order', async () => {
    openShop()
    await render(<Root />)
    await track()
    expect(feed()).toEqual([
      'Order a Large Latte',
      '(Order 1001 Was Placed. 1 × Latte, large. $5.25.)',
      '[Order 1001]',
    ])
    expect(isChecked(await strip(/^Order 1001 Was Placed/))).toBe(true)
  })

  test('an order cancelled in words is tracked and announced, and its strip says so', async () => {
    openShop()
    await render(<Root />)
    await ask('A large latte')
    await pressButton('Place Order: $5.25')
    await heading('Order 1001 Was Placed')
    await ask('Cancel my order')
    await confirmCancelling()
    await pressButton('Done')
    expect(await heading('Cancelled')).toBeDefined()
    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(feed()).toEqual([
      'A large latte',
      '(Order 1001 Was Cancelled. $5.25 goes back to Visa ending 4242.)',
      'Cancel my order',
      '[Order 1001]',
    ])
    // Once by the question, and then what has opened
    expect(announced.slice(announced.findIndex((text) => text.includes('Is Cancelled')))).toEqual([
      'Order 1001 Is Cancelled. $5.25 goes back to Visa ending 4242.',
      'Track Order is open',
    ])
  })

  test('beside a tracker the question alone says that the order is cancelled', async () => {
    openShop()
    await render(<Root />)
    await track()
    // As a model does, which can open the question beside the tracker
    await act(async () => app.client!.invoke('order.cancel', { orderId: '1001' }))
    await confirmCancelling()
    expect(await heading('Order 1001 Is Cancelled')).toBeDefined()
    // The tracker behind it knows
    expect(await heading('Cancelled')).toBeDefined()
    await pressButton('Done')
    await waitFor(() => expect(overlays()).toHaveLength(0))
    expect(announced.slice(announced.findIndex((text) => /cancelled/i.test(text)))).toEqual([
      'Order 1001 Is Cancelled. $5.25 goes back to Visa ending 4242.',
      'Track Order is open',
    ])
  })

  test('a cancelled order that is opened by hand says so, and nothing about its pickup', async () => {
    openShop()
    await render(<Root />)
    await track()
    await press(await strip(/^Order 1001 Was Placed/))
    await pressButton('Cancel Order')
    await confirmCancelling()
    expect(await heading('Order 1001 Was Cancelled')).toBeDefined()
    await waitFor(() => expect(overlays()).toHaveLength(0))
    // On the card, on the strip above it, and in the tracker
    expect(screen.getAllByText('$5.25 goes back to Visa ending 4242.')).toHaveLength(3)
    expect(screen.queryByText(/^Paid with/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Track Order' })).toBeNull()
    // It stays open, as the customer left it
    expect(feed().slice(1)).toEqual(['[Order 1001 Was Cancelled]', '[Order 1001]'])
    expect(announced).not.toContainEqual(expect.stringMatching(/Was Cancelled/))
  })
})

describe('after a restart', () => {
  test('the order is as it was', async () => {
    openShop()
    const { unmount } = await render(<Root />)
    await ask('A large latte')
    await pressButton('One More Latte')
    await press(await screen.findByRole('radio', { name: 'Gift Card' }))
    await screen.findByLabelText('Total $10.50')
    const before = feed()
    await kept('coffee-shop', '"paymentMethodId":"gift-card"')
    await unmount()

    await render(<Root />)
    expect(await heading('Your Order')).toBeDefined()
    expect(screen.getByLabelText('Total $10.50')).toBeDefined()
    expect(screen.getByRole('radio', { name: 'Gift Card', checked: true })).toBeDefined()
    expect(feed()).toEqual(before)
    await pressButton('Place Order: $10.50')
    expect(await heading('Order 1001 Was Placed')).toBeDefined()
  })

  test('the conversation is there at once, and not after an empty screen', async () => {
    openShop()
    const { unmount } = await render(<Root />)
    await ask('A large latte')
    await button('Place Order: $5.25')
    await kept('coffee-shop', 'order.place')
    await unmount()

    const conversation = await AsyncStorage.getItem('coffee-shop')
    let answer: ((text: string | null) => void) | undefined
    vi.spyOn(AsyncStorage, 'getItem').mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    )
    await render(<Root />)
    await waitFor(() => expect(answer).toBeDefined())
    expect(screen.queryByLabelText('Message')).toBeNull()
    await act(async () => answer?.(conversation))
    await screen.findByLabelText('Message')
    expect(feed()).toEqual(['A large latte', '[Your Order]'])
  })

  test('what was opened by hand is still open, until its order moves', async () => {
    openShop()
    const { unmount } = await render(<Root />)
    await button('Send')
    await openOrder('latte')
    await openOrder('mocha')
    await openOrder('chai')
    await press(await strip(/Latte/))
    const before = feed()
    expect(before).toEqual(['[Your Order]', expect.stringMatching(/Mocha/), '[Your Order]'])
    const [{ instanceId }] = app.client!.getState().flows as [FlowSnapshot, ...FlowSnapshot[]]
    await kept('coffee-shop.collapsed', instanceId)
    await kept('coffee-shop', 'chai')
    await unmount()

    await render(<Root />)
    await button('Place Order: $4.75')
    expect(feed()).toEqual(before)
    // Its strip is there too, to collapse it again
    expect(
      screen.getByRole('button', { name: /^Your Order\. .*Latte/, expanded: true }),
    ).toBeDefined()

    await openOrder('matcha')
    await strip(/Latte/)
    await waitFor(async () =>
      expect(await AsyncStorage.getItem('coffee-shop.collapsed')).toBe('{}'),
    )
  })

  test('the answer that opened an order is still there, and goes with it', async () => {
    openShop()
    const { unmount } = await render(<Root />)
    await ask('A mocha with cinnamon')
    await pressButton('Go On Without It')
    await button('Place Order: $5.25')
    const before = feed()
    expect(before.slice(-2)).toEqual(['Go On Without It', '[Your Order]'])
    const [{ instanceId }] = app.client!.getState().flows as [FlowSnapshot]
    await kept('coffee-shop.asides', instanceId)
    await kept('coffee-shop', instanceId)
    await unmount()

    await render(<Root />)
    await button('Place Order: $5.25')
    expect(feed()).toEqual(before)
    await pressButton('Discard')
    await waitFor(async () => expect(await AsyncStorage.getItem('coffee-shop.asides')).toBe('[]'))
    expect(feed()).toEqual(before.slice(0, -2))
  })

  test('a payment that was under way is asked for again with the same key, and there is one order', async () => {
    const { network, requests } = openShop()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = await render(<Root />)
    await pressButton('Order a Large Latte')
    await button('Place Order: $5.25')
    network.current = async (_request, send) => {
      await send()
      return new Promise<Response>(() => {})
    }
    await pressButton('Place Order: $5.25')
    await kept('coffee-shop', '"unfinished":"CONFIRM"')
    await unmount()

    network.current = (_request, send) => send()
    await render(<Root />)
    expect(
      await screen.findByText(
        'This was interrupted, and we could not see whether it went through. Press again to find out.',
      ),
    ).toBeDefined()
    await pressButton('Place Order: $5.25')
    expect(await heading('Order 1001 Was Placed')).toBeDefined()
    const keys = requests
      .filter(({ method, url }) => method === 'POST' && url.endsWith('/api/orders'))
      .map(({ headers }) => headers.get('idempotency-key'))
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(1)
  })
})

describe('with a model', () => {
  test('a question offers its answers as buttons, and a press asks no model', async () => {
    const { requests } = openShop({
      model: {
        run: async ({ write, call }) => {
          write('We have no hazelnut syrup.')
          call('ask_clarification', {
            message: 'Would you like vanilla syrup instead?',
            options: [
              {
                label: 'With Vanilla Syrup',
                tool: 'order_place',
                input: { lines: [{ item: 'latte', extras: ['vanilla'] }] },
              },
            ],
          })
        },
      },
    })
    await render(<Root />)
    await ask('A latte with hazelnut syrup')
    await pressButton('With Vanilla Syrup')
    await button('Latte Extras: Vanilla Syrup')
    expect(feed()).toEqual([
      'A latte with hazelnut syrup',
      'We have no hazelnut syrup.',
      'Would you like vanilla syrup instead?',
      'With Vanilla Syrup',
      '[Your Order]',
    ])
    expect(requests.filter(({ url }) => url.endsWith('/agent'))).toHaveLength(1)
  })

  test('its call opens the order in the app, and its words come after it', async () => {
    openShop({
      model: {
        run: async (step) => {
          if (step.messages.at(-1)?.role === 'tool') step.write('Here is your latte.')
          else
            step.call('order_place', { lines: [{ item: 'latte' }], unmatched: [], confidence: 1 })
        },
      },
    })
    await render(<Root />)
    await ask('A latte')
    expect(await screen.findByText('Here is your latte.')).toBeDefined()
    expect(feed()).toEqual(['A latte', '[Your Order]', 'Here is your latte.'])
  })

  test('its words scroll to the end, unless the same answer has opened a Flow', async () => {
    let goOn: (() => void) | undefined
    openShop({
      model: {
        async run({ messages, write, call }) {
          const latest = messages.at(-1)
          if (latest?.role === 'user' && latest.content !== 'Hello') {
            call('order_place', { lines: [{ item: 'latte' }], unmatched: [], confidence: 1 })
            return
          }
          for (const piece of ['Here', ' you are.']) {
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            await new Promise<void>((resolve) => {
              goOn = resolve
            })
            write(piece)
          }
        },
      },
    })
    const speak = async (text: string) => {
      await waitFor(() => expect(goOn).toBeDefined())
      const next = goOn!
      goOn = undefined
      next()
      await screen.findByText(text)
    }
    const scrollToEnd = vi.spyOn(scrollCommands, 'scrollToEnd')
    const scrollTo = vi.spyOn(scrollCommands, 'scrollTo')
    await render(<Root />)
    await ask('A latte')
    await button('Place Order: $4.75')
    expect(scrollToEnd).toHaveBeenCalled()

    scrollToEnd.mockClear()
    scrollTo.mockClear()
    await speak('Here')
    await speak('Here you are.')
    await waitFor(() => expect(app.client!.getState().isAnswering).toBe(false))
    expect(scrollToEnd).not.toHaveBeenCalled()
    expect(scrollTo).not.toHaveBeenCalled()

    await ask('Hello')
    await waitFor(() => expect(goOn).toBeDefined())
    scrollToEnd.mockClear()
    await speak('Here')
    expect(scrollToEnd).toHaveBeenCalledTimes(1)
    goOn!()
    await waitFor(() => expect(scrollToEnd).toHaveBeenCalledTimes(2))
  })

  test('an answer that is only a Flow does not have the one before it read out again', async () => {
    openShop({
      model: {
        async run({ messages, write, call }) {
          const latest = messages.at(-1)
          if (latest?.role !== 'user') return
          if (latest.content === 'Hello') write('What can I get you?')
          else call('order_place', { lines: [{ item: 'latte' }], unmatched: [], confidence: 1 })
        },
      },
    })
    await render(<Root />)
    await ask('Hello')
    await waitFor(() => expect(announced).toEqual(['What can I get you?']))
    await ask('A latte')
    await button('Place Order: $4.75')
    await waitFor(() => expect(app.client!.getState().isAnswering).toBe(false))
    expect(feed()).toEqual(['Hello', 'What can I get you?', 'A latte', '[Your Order]'])
    expect(announced).toEqual(['What can I get you?', 'Place Order is open'])
  })

  test('goes on by itself after it took an item, so the menu opens no order', async () => {
    openShop({
      model: {
        run: async ({ messages, write, call }) => {
          if (messages.at(-1)?.role === 'tool') return
          const [{ instanceId }] = app.client!.getState().flows as [FlowSnapshot]
          write('One moment.')
          call('send_event', { instanceId, event: 'CONFIRM', unmatched: [], confidence: 1 })
        },
      },
    })
    await render(<Root />)
    await button('Send')
    await act(async () => app.client!.invoke('menu.browse', {}))
    await pressButton('Choose Cappuccino')
    await button('Order This: $4.50')
    await ask('I take it')
    await screen.findByText('One moment.')
    await waitFor(() => expect(app.client!.getState().status).toBe('idle'))
    expect(await screen.findByLabelText('1 × Cappuccino, medium, $4.50')).toBeDefined()
    expect(feed()).toEqual(['I take it', 'One moment.', '[Menu]'])
  })

  test('an answer is stopped, and what was written meanwhile goes out after it', async () => {
    openShop({
      model: {
        async run({ write, signal }) {
          write('Let me think.')
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
        },
      },
    })
    await render(<Root />)
    await ask('What is good here?')
    expect(await screen.findByText('Let me think.')).toBeDefined()
    await ask('And now?')
    expect(await screen.findByText('Goes out when this answer is finished.')).toBeDefined()
    await pressButton('Stop')
    expect(await screen.findByText('You stopped the answer.')).toBeDefined()
    expect(await screen.findByLabelText('You said: And now?')).toBeDefined()
  })
})

const newChat = () => screen.getByRole('button', { name: 'New Chat' })
const isNewChatOff = () =>
  (newChat().props['accessibilityState'] as { disabled?: boolean }).disabled === true
const startNewChat = async () => press(newChat())
const newChatNews = () => announced.filter((text) => /new chat/i.test(text))
const scroller = () => screen.container.queryAll(({ type }) => type === 'RCTScrollView')[0]!
/** Until everything that is on its way has arrived */
const settle = async () =>
  act(async () => new Promise<void>((resolve) => void setTimeout(resolve, 20)))

function expectStartPage() {
  expect(feed()).toEqual([])
  expect(screen.getByRole('header', { name: 'What can I get you?' })).toBeDefined()
  expect(screen.getByRole('button', { name: 'Order a Large Latte' })).toBeDefined()
  expect(overlays()).toHaveLength(0)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText('You stopped the answer.')).toBeNull()
  expect(screen.getByLabelText('Message').props['value']).toBe('')
  expect(isNewChatOff()).toBe(true)
}

/** The device has nothing of a conversation, and goes on having nothing */
async function expectNothingKept() {
  await settle()
  expect(await AsyncStorage.getItem('coffee-shop')).toBeNull()
  expect((await AsyncStorage.getItem('coffee-shop.collapsed')) ?? '{}').toBe('{}')
  expect((await AsyncStorage.getItem('coffee-shop.asides')) ?? '[]').toBe('[]')
}

describe('a new chat', () => {
  test('is as the app at its first start, also after a restart', async () => {
    openShop()
    const { unmount } = await render(<Root />)
    await button('Send')
    await openOrder('latte')
    await openOrder('mocha')
    await press(await strip(/Latte/))
    await kept('coffee-shop.collapsed', 'false')
    await kept('coffee-shop', 'mocha')
    await fireEvent.changeText(screen.getByLabelText('Message'), 'and')
    const before = scroller()
    await startNewChat()
    expectStartPage()
    // One of its own, so that it begins at its top
    expect(scroller()).not.toBe(before)
    expect(app.client!.getRecords()).toEqual([])
    await expectNothingKept()
    expect(await AsyncStorage.getItem('coffee-shop.collapsed')).toBe('{}')
    await unmount()

    announced = []
    await render(<Root />)
    await button('Send')
    expectStartPage()
    expect(announced).toEqual([])
  })

  test('starts only when there is something to leave, and the button keeps its place', async () => {
    openShop()
    await render(<Root />)
    await button('Send')
    const clear = vi.spyOn(app.client!, 'clear')
    expect(isNewChatOff()).toBe(true)
    await startNewChat()
    expect(clear).not.toHaveBeenCalled()
    expect(newChatNews()).toEqual([])

    await fireEvent.changeText(screen.getByLabelText('Message'), 'a la')
    expect(isNewChatOff()).toBe(false)
    await startNewChat()
    expectStartPage()
  })

  test('is told once, and the screen reader stays on the button', async () => {
    const moved = vi.spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    openShop()
    await render(<Root />)
    await ask('A latte')
    await button('Place Order: $4.75')
    const pressed = newChat()
    await startNewChat()
    await settle()
    expect(newChatNews()).toEqual(['A new chat has started.'])
    expect(announced.at(-1)).toBe('A new chat has started.')
    expect(newChat()).toBe(pressed)
    expect(moved).not.toHaveBeenCalled()

    await ask('A latte')
    await button('Place Order: $4.75')
    expect(newChatNews()).toHaveLength(1)
    await startNewChat()
    expect(newChatNews()).toHaveLength(2)
  })

  test('puts the keyboard away, which would cover the suggestions', async () => {
    openShop()
    await render(<Root />)
    await fireEvent.changeText(await screen.findByLabelText('Message'), 'a la')
    const dismiss = vi.spyOn(Keyboard, 'dismiss')
    await startNewChat()
    expect(dismiss).toHaveBeenCalledOnce()
  })

  test('keeps the orders of the shop', async () => {
    const { requests } = openShop()
    await render(<Root />)
    await track()
    await startNewChat()
    expectStartPage()
    expect(requests.map(({ method }) => method)).not.toContain('DELETE')
    await ask('Where is my order?')
    expect(await heading('Order 1001')).toBeDefined()
    expect(feed()).toEqual(['Where is my order?', '[Order 1001]'])
  })

  test('takes the sheet of the menu away', async () => {
    openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await pressButton('Add Item')
    await heading('Add an Item')
    await startNewChat()
    expectStartPage()
    expect(app.client!.getState().flows).toEqual([])
    await expectNothingKept()
  })

  test('takes a modal away that says that an order is cancelled, and tracks nothing', async () => {
    openShop()
    await render(<Root />)
    await ask('A large latte')
    await pressButton('Place Order: $5.25')
    await heading('Order 1001 Was Placed')
    await ask('Cancel my order')
    await confirmCancelling()
    await button('Done')
    await startNewChat()
    await expectNothingKept()
    expectStartPage()
    expect(app.client!.getState().flows).toEqual([])
  })

  test('hears nothing of an order that was being placed, which the shop still takes', async () => {
    const { network } = openShop()
    await render(<Root />)
    await pressButton('Order a Large Latte')
    await button('Place Order: $5.25')
    let answer: (() => void) | undefined
    network.current = async (_request, send) => {
      await new Promise<void>((resolve) => (answer = resolve))
      return send()
    }
    await pressButton('Place Order: $5.25')
    await waitFor(() => expect(answer).toBeDefined())
    await kept('coffee-shop', 'CONFIRM')
    await startNewChat()
    answer?.()
    await expectNothingKept()
    expectStartPage()

    network.current = (_request, send) => send()
    await ask('Where is my order?')
    expect(await heading('Order 1001')).toBeDefined()
  })

  test('hears nothing of an order that was being read again after a restart', async () => {
    const { network, pass } = openShop()
    const { unmount } = await render(<Root />)
    await track()
    await kept('coffee-shop', 'order.track')
    await unmount()

    pass(45)
    const answers: (() => void)[] = []
    network.current = async ({ url }, send) => {
      if (url.includes('/api/orders/')) {
        await new Promise<void>((resolve) => void answers.push(resolve))
      }
      return send()
    }
    await render(<Root />)
    await heading('Order 1001')
    await waitFor(() => expect(answers).not.toHaveLength(0))
    await startNewChat()
    for (const answer of answers) answer()
    await expectNothingKept()
    expectStartPage()
  })

  test('is not undone by a slow device that is still writing the old one', async () => {
    openShop()
    await render(<Root />)
    await button('Send')
    const finish: (() => void)[] = []
    const { setItem } = AsyncStorage
    const writeLate = async (key: string, text: string) => {
      await new Promise<void>((resolve) => void finish.push(resolve))
      await setItem(key, text)
    }
    vi.spyOn(AsyncStorage, 'setItem')
      .mockImplementationOnce(writeLate)
      .mockImplementationOnce(writeLate)
    await openOrder('latte')
    await openOrder('mocha')
    await press(await strip(/Latte/))
    // The conversation, and what was opened by hand
    await waitFor(() => expect(finish).toHaveLength(2))
    await startNewChat()
    expectStartPage()
    for (const write of finish) write()
    await expectNothingKept()
    expect(await AsyncStorage.getItem('coffee-shop.collapsed')).toBe('{}')
  })

  test('stops the answer and the message that waits for it, and the model hears of neither', async () => {
    const asked: string[][] = []
    const signals: AbortSignal[] = []
    openShop({
      model: {
        async run({ messages, write, signal }) {
          asked.push(messages.map((message) => JSON.stringify(message)))
          signals.push(signal)
          write('Let me think.')
          if (asked.length > 1) return
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
          write(' Too late.')
        },
      },
    })
    await render(<Root />)
    await ask('What is good here?')
    await screen.findByText('Let me think.')
    await ask('And now?')
    await screen.findByText('Goes out when this answer is finished.')
    await startNewChat()
    expectStartPage()
    await waitFor(() => expect(signals[0]!.aborted).toBe(true))
    await expectNothingKept()
    expectStartPage()

    await ask('Good morning')
    await screen.findByText('Let me think.')
    expect(feed()).toEqual(['Good morning', 'Let me think.'])
    expect(asked).toHaveLength(2)
    expect(asked[1]).toEqual([expect.stringContaining('Good morning')])
  })

  test('has no line that the app added to the old one', async () => {
    openShop({
      model: {
        async run({ write, signal }) {
          write('Let me think.')
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
        },
      },
    })
    const { unmount } = await render(<Root />)
    await ask('What is good here?')
    await screen.findByText('Let me think.')
    await pressButton('Stop')
    await screen.findByText('You stopped the answer.')
    await kept('coffee-shop.asides', 'You stopped the answer.')
    await startNewChat()
    expectStartPage()
    await expectNothingKept()
    expect(await AsyncStorage.getItem('coffee-shop.asides')).toBe('[]')
    await unmount()
    await render(<Root />)
    await button('Send')
    expectStartPage()
  })
})
