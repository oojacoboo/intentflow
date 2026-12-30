// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { Card } from './card.tsx'

test('has the mark and the name of the shop once, and a screen reader hears of neither', () => {
  const { container } = render(
    <Card title="Order 1001" printed={<p>Received</p>}>
      <button type="button">Refresh</button>
    </Card>,
  )
  expect(container.querySelectorAll('.printed-block .shop-mark')).toHaveLength(1)
  expect(container.querySelectorAll('.shop-mark')).toHaveLength(1)
  expect(container.querySelector('.shop-sign-name')?.textContent).toBe('FriendlyFace')
  expect(screen.getByRole('heading', { name: 'Order 1001' }).textContent).toBe('Order 1001')

  for (const hidden of container.querySelectorAll('[aria-hidden=true]')) hidden.remove()
  expect(container.textContent).toBe('Order 1001ReceivedRefresh')
})
