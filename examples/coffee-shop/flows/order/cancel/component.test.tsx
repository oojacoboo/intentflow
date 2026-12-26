// @vitest-environment jsdom
import { createTestClient, FlowTestProvider, type TestHandlers } from '@intentflow/react/testing'
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { orderWith } from '../order.test.fixture.ts'
import { CancelOrder } from './component.tsx'
import { cancelOrderFlow, type CancelOrderFlow } from './definition.ts'

function openQuestion(CONFIRM: TestHandlers<CancelOrderFlow>['CONFIRM']) {
  const client = createTestClient({
    flow: cancelOrderFlow,
    session: { userId: 'alex' },
    props: { order: orderWith('received') },
    handlers: { CONFIRM },
  })
  render(
    <FlowTestProvider client={client}>
      <CancelOrder />
    </FlowTestProvider>,
  )
  return client
}

const isStruck = () =>
  screen.getByText('Alex').closest('.name-panel')?.querySelector('.strike') !== null

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

test('confirming cancels and says where the money goes', async () => {
  const client = openQuestion(() => ({ event: { type: 'CANCELLED' } }))
  expect(screen.getByRole('heading', { name: 'Cancel Order 1001?' })).toBeDefined()
  expect(screen.getByText('2 × Latte, large. $10.50 goes back to Visa ending 4242.')).toBeDefined()
  await press('Cancel Order')
  expect(await screen.findByRole('heading', { name: 'Order 1001 Is Cancelled' })).toBeDefined()
  expect(screen.getByText('$10.50 goes back to Visa ending 4242.')).toBeDefined()
  expect(isStruck()).toBe(true)
  await press('Done')
  await waitFor(() => expect(client.getState().flows).toEqual([]))
})

test('keeping the order closes the question', async () => {
  const client = openQuestion(undefined)
  await press('Keep Order')
  await waitFor(() => expect(client.getState().flows).toEqual([]))
})

test('the button that cancelled keeps focus, and closes the dialog next', async () => {
  const client = openQuestion(() => ({ event: { type: 'CANCELLED' } }))
  await press('Cancel Order')
  expect(await screen.findByRole('button', { name: 'Done' })).toBe(document.activeElement)
  expect(screen.getByRole('alert').textContent).toBe('$10.50 goes back to Visa ending 4242.')
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(client.getState().flows).toEqual([]))
})

test('while it cancels, the question stays and takes no other answer', async () => {
  let finish: (() => void) | undefined
  const work = new Promise<void>((resolve) => {
    finish = resolve
  })
  openQuestion(async () => {
    await work
    return { event: { type: 'CANCELLED' } }
  })
  await press('Cancel Order')
  const button = screen.getByRole('button', { name: 'Cancelling' })
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(button).toBe(document.activeElement)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Keep Order' }).disabled).toBe(true)
  expect(screen.getByRole('heading', { name: 'Cancel Order 1001?' })).toBeDefined()
  finish?.()
  expect(await screen.findByRole('button', { name: 'Done' })).toBe(button)
})

test('a refusal leaves nothing but the reason and a way out', async () => {
  const reason = 'Order 1001 is ready for pickup, so it can no longer be cancelled.'
  const client = openQuestion(() => ({ event: { type: 'REFUSED', reason } }))
  await press('Cancel Order')
  expect((await screen.findByRole('alert')).textContent).toBe(reason)
  expect(screen.queryByText(/goes back to/)).toBeNull()
  expect(isStruck()).toBe(false)
  expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Close'])
  await press('Close')
  await waitFor(() => expect(client.getState().flows).toEqual([]))
})

test.each([
  [{ type: 'CANCELLED' }, 'Order 1001 Is Cancelled'],
  [{ type: 'REFUSED', reason: 'It is ready.' }, 'Too Late to Cancel Order 1001'],
] as const)('a double click on Cancel Order leaves the outcome up: %o', async (event, title) => {
  const client = openQuestion(() => ({ event }))
  await userEvent.dblClick(screen.getByRole('button', { name: 'Cancel Order' }))
  expect(await screen.findByRole('heading', { name: title })).toBeDefined()
  expect(client.getState().flows).toHaveLength(1)
})

test('a cancellation that breaks off shows the error under the question, which stays', async () => {
  openQuestion(() => {
    throw new Error('no network')
  })
  await press('Cancel Order')
  expect(await screen.findByRole('alert')).toBeDefined()
  expect(screen.getByRole('heading', { name: 'Cancel Order 1001?' })).toBeDefined()
})
