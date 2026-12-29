// @vitest-environment jsdom
import { createTestClient, FlowTestProvider } from '@intentflow/react/testing'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { OrderStatus } from '../../../shop/order.ts'
import { orderWith } from '../order.test.fixture.ts'
import { TrackOrder } from './component.tsx'
import { trackOrderFlow } from './definition.ts'

/** `next` is what the shop answers after the first look at the order */
function openTracking(status: OrderStatus, next: OrderStatus = status) {
  let looks = 0
  const client = createTestClient({
    flow: trackOrderFlow,
    session: { userId: 'alex' },
    props: { order: orderWith(status) },
    handlers: {
      REFRESH() {
        looks += 1
        const found = looks === 1 ? status : next
        return {
          props: { order: orderWith(found) },
          event: { type: 'STATUS_CHANGED', status: found },
        }
      },
    },
  })
  render(
    <FlowTestProvider client={client}>
      <TrackOrder />
    </FlowTestProvider>,
  )
  return { client, countLooks: () => looks }
}

/** Waits for the look at the order that the card takes when it appears */
const refreshButton = () => screen.findByRole('button', { name: 'Refresh' })

const queryCancel = () => screen.queryByRole('button', { name: 'Cancel Order' })

test('an order can be cancelled until a refresh finds it ready', async () => {
  openTracking('preparing', 'ready')
  expect(
    within(screen.getByRole('list', { name: 'Items' })).getByRole('listitem').textContent,
  ).toBe('2×\u00a0Latte, large$10.50')
  expect(queryCancel()).not.toBeNull()
  await userEvent.click(await refreshButton())
  expect(await screen.findByText('It is waiting for you at 12 Market Street.')).toBeDefined()
  expect(queryCancel()).toBeNull()
})

test('it shows how the order was paid for, once', () => {
  openTracking('received')
  expect(screen.getByText('Paid with Visa ending 4242.')).toBeDefined()
  cleanup()
  // The text of its status says where the money goes
  openTracking('cancelled')
  expect(screen.getByText('$10.50 goes back to Visa ending 4242.')).toBeDefined()
  expect(screen.queryByText(/^Paid with/)).toBeNull()
})

test('cancelling waits for the question, which can give focus back to the button', async () => {
  const { client } = openTracking('received')
  const button = queryCancel()!
  await userEvent.click(button)
  expect(client.getState().flows[0]?.state).toBe('cancelling')
  expect(button).toBe(document.activeElement)
  // The client warns of an event that the Flow does not take
  const warn = vi.spyOn(console, 'warn').mockReturnValue()
  await userEvent.click(button)
  expect(warn).not.toHaveBeenCalled()
  warn.mockRestore()
})

test('the button beside Cancel Order takes focus once the order is cancelled', async () => {
  const { client } = openTracking('received')
  await userEvent.click(queryCancel()!)
  await act(() => client.raise('done.cancelled'))
  expect(queryCancel()).toBe(document.activeElement)
  await act(() => client.raise({ type: 'STATUS_CHANGED', status: 'cancelled' }))
  expect(queryCancel()).toBeNull()
  expect(screen.getByRole('button', { name: 'Order Again' })).toBe(document.activeElement)
})

function showPage(visibilityState: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visibilityState)
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

describe('an order that goes on while nobody looks', () => {
  test('is looked up when the card appears, and when the page comes back to the front', async () => {
    const { countLooks } = openTracking('preparing', 'ready')
    await refreshButton()
    expect(countLooks()).toBe(1)
    showPage('hidden')
    expect(countLooks()).toBe(1)
    showPage('visible')
    expect(await screen.findByText('It is waiting for you at 12 Market Street.')).toBeDefined()
    expect(countLooks()).toBe(2)
  })

  test('is left alone once nothing can happen to it any more', () => {
    const { countLooks } = openTracking('picked_up')
    showPage('visible')
    expect(countLooks()).toBe(0)
  })
})

test('the extras stand under the drink', () => {
  const order = orderWith('received')
  const client = createTestClient({
    flow: trackOrderFlow,
    session: { userId: 'alex' },
    props: {
      order: { ...order, lines: [{ ...order.lines[0]!, extras: ['honey', 'extra-shot'] }] },
    },
  })
  render(
    <FlowTestProvider client={client}>
      <TrackOrder />
    </FlowTestProvider>,
  )
  expect(screen.getByText('with honey and extra shot')).toBeDefined()
})

test.each([
  ['received', ['ReceivedDone', 'Preparing', 'Ready', 'Picked Up'], 'Received'],
  ['preparing', ['ReceivedDone', 'PreparingNow', 'Ready', 'Picked Up'], 'Preparing'],
  ['ready', ['ReceivedDone', 'PreparingDone', 'ReadyDone', 'Picked Up'], 'Ready'],
  ['picked_up', ['ReceivedDone', 'PreparingDone', 'ReadyDone', 'Picked UpDone'], 'Picked Up'],
] as const)('an order that is %s shows how far it is', (status, steps, current) => {
  openTracking(status)
  const items = within(screen.getByRole('list', { name: 'Progress' })).getAllByRole('listitem')
  expect(items.map(({ textContent }) => textContent)).toEqual(steps)
  expect(items.find((item) => item.getAttribute('aria-current') === 'step')).toBe(
    screen.getByText(current, { selector: 'li > span' }).parentElement,
  )
  expect(screen.getByRole('heading', { name: current })).toBeDefined()
})

test('a cancelled order has the name struck through in place of the progress', () => {
  openTracking('cancelled')
  expect(screen.getByRole('heading', { name: 'Cancelled' })).toBeDefined()
  expect(screen.queryByRole('list', { name: 'Progress' })).toBeNull()
  const name = screen.getByText('Alex')
  expect(name.closest('.name-panel')?.querySelector('.strike')).not.toBeNull()
})

test('the button that refreshed keeps focus when the order turns out to be picked up', async () => {
  openTracking('ready', 'picked_up')
  const button = await refreshButton()
  await userEvent.click(button)
  expect(await screen.findByRole('button', { name: 'Order Again' })).toBe(button)
  expect(button).toBe(document.activeElement)
})

test.each([
  ['picked_up', 'You have it. Enjoy!'],
  ['cancelled', '$10.50 goes back to Visa ending 4242.'],
] as const)('an order that is %s can be ordered again', async (status, text) => {
  openTracking(status)
  expect(screen.getByText(text)).toBeDefined()
  expect(screen.getByRole('button', { name: 'Order Again' })).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
})

test('a double click on Refresh does not order again', async () => {
  const { client } = openTracking('ready', 'picked_up')
  const invoke = vi.spyOn(client, 'invoke').mockResolvedValue()
  await userEvent.dblClick(await refreshButton())
  expect(await screen.findByRole('button', { name: 'Order Again' })).toBeDefined()
  expect(invoke).not.toHaveBeenCalled()
})

test('the second click of a double click on Order Again comes too late to order twice', async () => {
  const { client } = openTracking('cancelled')
  const invoke = vi.spyOn(client, 'invoke').mockResolvedValue()
  const orderAgain = await screen.findByRole('button', { name: 'Order Again' })
  await userEvent.click(orderAgain)
  // The first answer has come, so the button is not busy any more
  expect(orderAgain.getAttribute('aria-busy')).not.toBe('true')
  await userEvent.click(orderAgain)
  expect(invoke).toHaveBeenCalledTimes(1)
})
