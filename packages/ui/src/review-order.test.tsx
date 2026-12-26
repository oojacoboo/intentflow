import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { ReviewOrder } from './review-order.test.fixture.tsx'

// src/native/review-order.test.tsx does the same with the same component on React Native
test('a component written once works on the web', async () => {
  const onConfirm = vi.fn<(note: string) => void>()
  const onDismiss = vi.fn<() => void>()
  render(<ReviewOrder onConfirm={onConfirm} onDismiss={onDismiss} />)
  expect(screen.getByRole('heading', { name: 'Review Order' })).toBeDefined()
  expect(screen.getByText('Mocha')).toBeDefined()

  await userEvent.type(screen.getByLabelText('Note'), 'No foam')
  const pay = screen.getByRole('button', { name: 'Pay $9.50' })
  await userEvent.click(pay)
  await userEvent.click(pay)
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith('No foam')

  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(onDismiss).toHaveBeenCalledTimes(1)
})
