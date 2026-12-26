import { render, screen, userEvent } from '@testing-library/react-native'
import { expect, test, vi } from 'vitest'
import { ReviewOrder } from '../review-order.test.fixture.tsx'

// src/review-order.test.tsx does the same with the same component on the web
test('a component written once works on React Native', async () => {
  const onConfirm = vi.fn<(note: string) => void>()
  const onDismiss = vi.fn<() => void>()
  await render(<ReviewOrder onConfirm={onConfirm} onDismiss={onDismiss} />)
  expect(screen.getByRole('header', { name: 'Review Order' })).toBeDefined()
  expect(screen.getByText('Mocha')).toBeDefined()

  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Note'), 'No foam')
  const pay = screen.getByRole('button', { name: 'Pay $9.50' })
  await user.press(pay)
  await user.press(pay)
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith('No foam')

  await user.press(screen.getByRole('button', { name: 'Close' }))
  expect(onDismiss).toHaveBeenCalledTimes(1)
})
