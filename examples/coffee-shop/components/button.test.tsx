// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { Button } from './button.tsx'
import { CloseButton } from './close-button.tsx'
import { gestureMilliseconds, isStrayPress } from './second-press.ts'

/** Waits until the next press of a key is a new one, whatever was pressed before, also in another test */
const untilNoGesture = () =>
  new Promise<void>((resolve) => {
    // A timer can fire a little early by the clock that the events have their time from
    setTimeout(resolve, gestureMilliseconds + 50)
  })

test('a busy button keeps focus and ignores presses', async () => {
  const onClick = vi.fn<() => void>()
  const { rerender } = render(<Button onClick={onClick}>Place Order</Button>)
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Place Order' })
  await userEvent.click(button)
  rerender(
    <Button busy onClick={onClick}>
      Placing Order
    </Button>,
  )
  expect(button).toBe(document.activeElement)
  expect(button.disabled).toBe(false)
  expect(button.getAttribute('aria-busy')).toBe('true')
  await userEvent.click(button)
  await userEvent.keyboard('{Enter}')
  expect(onClick).toHaveBeenCalledTimes(1)
})

test('a pressed button has focus where the browser gives it none, as Safari', () => {
  render(<Button>Add Item</Button>)
  const button = screen.getByRole('button')
  fireEvent.click(button)
  expect(button).toBe(document.activeElement)
})

test('Enter in a field presses the submit button, and leaves focus in the field', async () => {
  const onSubmit = vi.fn<(event: { preventDefault: () => void }) => void>((event) =>
    event.preventDefault(),
  )
  render(
    <form onSubmit={onSubmit}>
      <input aria-label="Message" />
      <Button type="submit">Send</Button>
    </form>,
  )
  const field = screen.getByRole('textbox')
  await userEvent.type(field, 'A latte{Enter}')
  expect(onSubmit).toHaveBeenCalledTimes(1)
  expect(field).toBe(document.activeElement)

  // A pointer counts its clicks, which tells it apart
  fireEvent.click(screen.getByRole('button'), { detail: 1 })
  expect(screen.getByRole('button')).toBe(document.activeElement)
})

test('a double press counts once, with a pointer or a key', async () => {
  const onClick = vi.fn<() => void>()
  render(<Button onClick={onClick}>Refresh</Button>)
  await untilNoGesture()
  await userEvent.dblClick(screen.getByRole('button'))
  expect(onClick).toHaveBeenCalledTimes(1)
  await userEvent.keyboard('{Enter}{Enter}')
  expect(onClick).toHaveBeenCalledTimes(2)
  await untilNoGesture()
  await userEvent.keyboard('{Enter}')
  expect(onClick).toHaveBeenCalledTimes(3)
})

test('a key that is held does nothing after the button that it pressed was busy and has given focus away', async () => {
  const [onKeep, onCancel] = [vi.fn<() => void>(), vi.fn<() => void>()]
  const buttons = (busy: boolean) => (
    <>
      <Button busy={busy} onClick={onKeep}>
        Keep Order
      </Button>
      <Button onClick={onCancel}>Cancel Order</Button>
    </>
  )
  await untilNoGesture()
  const { rerender } = render(buttons(false))
  const [keep, cancel] = screen.getAllByRole('button')
  keep!.focus()
  await userEvent.keyboard('{Enter}')
  expect(onKeep).toHaveBeenCalledTimes(1)
  rerender(buttons(true))
  await untilNoGesture()
  // The browser repeats it more often than that
  await userEvent.keyboard('{Enter}')
  cancel!.focus()
  await userEvent.keyboard('{Enter}')
  expect(onKeep).toHaveBeenCalledTimes(1)
  expect(onCancel).not.toHaveBeenCalled()
  await untilNoGesture()
  await userEvent.keyboard('{Enter}')
  expect(onCancel).toHaveBeenCalledTimes(1)
})

test('a double press of a key closes, and does not press the button that has focus after it', async () => {
  const [onOpen, onClose] = [vi.fn<() => void>(), vi.fn<() => void>()]
  render(
    <>
      <Button onClick={onOpen}>Add Item</Button>
      <CloseButton
        accessibilityLabel="Close"
        onPress={() => {
          onClose()
          screen.getByRole('button', { name: 'Add Item' }).focus()
        }}
      />
    </>,
  )
  await untilNoGesture()
  screen.getByRole('button', { name: 'Close' }).focus()
  await userEvent.keyboard('{Enter}{Enter}')
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onOpen).not.toHaveBeenCalled()
})

test('a busy submit button does not send its form again', async () => {
  const onSubmit = vi.fn<(event: { preventDefault: () => void }) => void>((event) =>
    event.preventDefault(),
  )
  const form = (busy: boolean) => (
    <form onSubmit={onSubmit}>
      <Button type="submit" busy={busy}>
        Send
      </Button>
    </form>
  )
  const { rerender } = render(form(false))
  await userEvent.click(screen.getByRole('button'))
  rerender(form(true))
  await userEvent.click(screen.getByRole('button'))
  expect(onSubmit).toHaveBeenCalledTimes(1)
})

test('the second half of a double click counts where the first half was, and nowhere else', async () => {
  const onCount = vi.fn<(name: string) => void>()
  render(
    <>
      {['More', 'Large'].map((name) => (
        <button
          key={name}
          type="button"
          onClick={(event) => {
            if (!isStrayPress(event)) onCount(name)
          }}
        >
          {name}
        </button>
      ))}
    </>,
  )
  await userEvent.dblClick(screen.getByRole('button', { name: 'More' }))
  expect(onCount.mock.calls).toEqual([['More'], ['More']])
  fireEvent.click(screen.getByRole('button', { name: 'Large' }), { detail: 2 })
  expect(onCount).toHaveBeenCalledTimes(2)
})
