// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { FlowEnd, FlowStrip, type FlowStripProps } from './flow-strip.tsx'

const line = 'The payment did not go through. Not placed yet.'

function openStrip(props: Partial<FlowStripProps> = {}) {
  const onPress = vi.fn<() => void>()
  const strip = (changes: Partial<FlowStripProps> = {}) => (
    <FlowStrip
      title="Your Order"
      line={line}
      isDone={false}
      hasProblem={false}
      isCollapsed
      controls="flow_1"
      onPress={onPress}
      {...props}
      {...changes}
    />
  )
  const { container, rerender } = render(strip())
  return {
    container,
    onPress,
    change: (changes: Partial<FlowStripProps>) => rerender(strip(changes)),
  }
}

test('a press opens it once, however often it is clicked', async () => {
  const { onPress, change } = openStrip()
  const button = screen.getByRole('button', { name: `Your Order ${line}` })
  expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(button.getAttribute('aria-controls')).toBe('flow_1')
  await userEvent.dblClick(button)
  expect(onPress).toHaveBeenCalledOnce()
  change({ isCollapsed: false })
  expect(button.getAttribute('aria-expanded')).toBe('true')
})

test('a problem is read out while the card with it is hidden, and nothing else is', () => {
  const { change } = openStrip()
  const readOut = screen.getByRole('status')
  expect(readOut.textContent).toBe('')
  change({ hasProblem: true })
  expect(readOut.textContent).toBe(line)
  change({ hasProblem: true, isCollapsed: false })
  expect(readOut.textContent).toBe('')
})

test('only what is done has a check mark', () => {
  const { container, change } = openStrip()
  expect(container.querySelector('.check-mark')).toBeNull()
  change({ isDone: true })
  expect(container.querySelector('.check-mark')).not.toBeNull()
})

test("has the shop's mark before its sign, and a screen reader hears nothing of it", () => {
  openStrip({ line: undefined })
  const button = screen.getByRole('button', { name: 'Your Order' })
  const [, mark, sign] = button.children
  expect(mark!.matches('.shop-mark[aria-hidden=true]')).toBe(true)
  expect(sign!.matches('.plus-minus')).toBe(true)
})

test('what is left of a closed card is read out, and is no button', () => {
  const { container } = render(
    <FlowEnd title="Order 1001 Is Cancelled" line="$5.25 goes back." isDone />,
  )
  expect(screen.getByRole('status').textContent).toBe('Order 1001 Is Cancelled $5.25 goes back.')
  expect(screen.queryByRole('button')).toBeNull()
  expect(container.querySelectorAll('.shop-mark[aria-hidden=true]')).toHaveLength(1)
})
