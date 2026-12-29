import { act, fireEvent, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { type ReactNode, StrictMode, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { type CloseButtonProps, FlowContainer, type FlowContainerProps, Text } from './index.ts'

// happy-dom's dialog only sets the open attribute. This adds the parts of the HTML standard the
// container relies on: a top layer that a dialog leaves when its node moves, focus that goes to the
// first control that is not inert and comes back, Escape asking the top dialog to close (and, as
// Chromium does, no longer taking no for an answer when repeated, unless closedby is "none"), and a
// close event that arrives in a later task.
const openDialogs: HTMLDialogElement[] = []
const previousFocus = new Map<HTMLDialogElement, Element | null>()
let canRefuseEscape = true

function leaveTopLayer(node: unknown) {
  const position = openDialogs.indexOf(node as HTMLDialogElement)
  if (position !== -1) openDialogs.splice(position, 1)
}

function closeDialog(dialog: HTMLDialogElement) {
  if (!dialog.open) return
  dialog.removeAttribute('open')
  leaveTopLayer(dialog)
  const previous = previousFocus.get(dialog)
  if (dialog.isConnected && previous instanceof HTMLElement) previous.focus()
  setTimeout(() => dialog.dispatchEvent(new Event('close')))
}

function handleEscape(event: KeyboardEvent) {
  const dialog = openDialogs.at(-1)
  if (event.key !== 'Escape' || !dialog || dialog.getAttribute('closedby') === 'none') return
  const cancel = new Event('cancel', { cancelable: canRefuseEscape })
  canRefuseEscape = false
  if (dialog.dispatchEvent(cancel)) closeDialog(dialog)
}

beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function show(
    this: HTMLDialogElement,
  ) {
    if (this.open || !this.isConnected) throw new Error('InvalidStateError')
    previousFocus.set(this, document.activeElement)
    this.setAttribute('open', '')
    openDialogs.push(this)
    const controls = [...this.querySelectorAll<HTMLElement>('button, input')]
    controls.find((control) => !control.closest('[inert]'))?.focus()
  })
  vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function close(
    this: HTMLDialogElement,
  ) {
    closeDialog(this)
  })
  vi.spyOn(HTMLDialogElement.prototype, 'matches').mockImplementation(function match(
    this: HTMLDialogElement,
    selector: string,
  ) {
    return selector === ':modal'
      ? openDialogs.includes(this)
      : Element.prototype.matches.call(this, selector)
  })
  document.addEventListener('keydown', handleEscape)
})

afterEach(() => {
  document.removeEventListener('keydown', handleEscape)
  openDialogs.length = 0
  previousFocus.clear()
  canRefuseEscape = true
})

const wait = (milliseconds: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, milliseconds)))
const nextTask = () => wait(0)
const nextGesture = () => wait(510)

function renderContainer(props: Partial<FlowContainerProps> = {}) {
  const onDismiss = vi.fn<() => void>()
  const view = render(
    <FlowContainer
      displayMode="modal"
      dismissable
      onDismiss={onDismiss}
      instanceId="flow-1"
      {...props}
    >
      <Text variant="heading">Review Order</Text>
      <button type="button">Confirm</button>
    </FlowContainer>,
  )
  return { onDismiss, ...view }
}

test('inline renders in place, with no dialog', () => {
  const { container } = renderContainer({ displayMode: 'inline' })
  expect(screen.queryByRole('dialog')).toBeNull()
  const wrapper = container.querySelector('[data-intentflow-instance="flow-1"]')
  expect(wrapper?.textContent).toBe('Review OrderConfirm')
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
})

describe.each(['modal', 'sheet', 'fullscreen'] as const)('%s', (displayMode) => {
  test('opens as a modal dialog named by its heading', () => {
    renderContainer({ displayMode })
    const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Review Order' })
    expect(dialog.open).toBe(true)
    expect(openDialogs).toEqual([dialog])
    expect(dialog.classList.contains(`if-dialog-${displayMode}`)).toBe(true)
    expect(dialog.dataset['intentflowInstance']).toBe('flow-1')
  })

  test('Escape asks to dismiss once and leaves closing to the owner', async () => {
    const { onDismiss } = renderContainer({ displayMode })
    await userEvent.keyboard('{Escape}')
    await nextTask()
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(screen.getByRole<HTMLDialogElement>('dialog').open).toBe(true)
  })

  test('the Close button asks to dismiss once', async () => {
    const { onDismiss } = renderContainer({ displayMode })
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('cannot be dismissed when it is not dismissable', async () => {
    const { onDismiss } = renderContainer({ displayMode, dismissable: false })
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(dialog)
    await nextTask()
    expect(onDismiss).not.toHaveBeenCalled()
    expect(dialog.open).toBe(true)
  })
})

test.each(['modal', 'sheet'] as const)(
  'a click on the %s backdrop asks to dismiss once',
  async (displayMode) => {
    const { onDismiss } = renderContainer({ displayMode })
    await nextGesture()
    await userEvent.click(screen.getByRole('dialog'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  },
)

test('stays open as it is, without its Close button, once it can no longer be dismissed', async () => {
  const onDismiss = vi.fn<() => void>()
  const Question = ({ hasEnded = false }) => (
    <FlowContainer
      displayMode="modal"
      dismissable={!hasEnded}
      onDismiss={onDismiss}
      instanceId="flow-1"
    >
      <button type="button">Confirm</button>
    </FlowContainer>
  )
  const { rerender } = render(<Question />)
  const dialog = screen.getByRole<HTMLDialogElement>('dialog')
  const confirm = screen.getByRole('button', { name: 'Confirm' })
  confirm.focus()
  rerender(<Question hasEnded />)
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  expect(document.activeElement).toBe(confirm)
  await userEvent.keyboard('{Escape}')
  await nextTask()
  expect(onDismiss).not.toHaveBeenCalled()
  expect(openDialogs).toEqual([dialog])
})

test('the second click of a double click on what opened the overlay does not dismiss it', async () => {
  const onDismissed = vi.fn<() => void>()
  render(<Opener onDismissed={onDismissed} />)
  await userEvent.click(screen.getByRole('button', { name: 'Order' }))
  // Where the opener was, there is the backdrop now
  await userEvent.click(screen.getByRole('dialog'))
  expect(onDismissed).not.toHaveBeenCalled()
  await nextGesture()
  await userEvent.click(screen.getByRole('dialog'))
  expect(onDismissed).toHaveBeenCalledTimes(1)
})

test('the second click of a double click on content that is gone does not dismiss', async () => {
  const { onDismiss } = renderContainer()
  await nextGesture()
  const dialog = screen.getByRole('dialog')
  fireEvent.mouseDown(dialog, { detail: 2 })
  fireEvent.click(dialog, { detail: 2 })
  expect(onDismiss).not.toHaveBeenCalled()
  fireEvent.mouseDown(dialog, { detail: 1 })
  fireEvent.click(dialog, { detail: 1 })
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

test('a click inside does not dismiss, nor does a press that only ends on the backdrop', async () => {
  const { onDismiss } = renderContainer()
  const content = screen.getByRole('button', { name: 'Confirm' })
  await userEvent.click(content)
  await userEvent.pointer([
    { keys: '[MouseLeft>]', target: content },
    { keys: '[/MouseLeft]', target: screen.getByRole('dialog') },
  ])
  expect(onDismiss).not.toHaveBeenCalled()
})

test('an owner that keeps the Flow is asked once for each Escape', async () => {
  const { onDismiss } = renderContainer()
  for (let presses = 1; presses <= 3; presses += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each press follows the last one's close event
    await userEvent.keyboard('{Escape}')
    // oxlint-disable-next-line no-await-in-loop
    await nextGesture()
    expect(onDismiss).toHaveBeenCalledTimes(presses)
  }
  expect(screen.getByRole<HTMLDialogElement>('dialog').open).toBe(true)
})

test('an owner that is still dismissing is not asked again', async () => {
  let settle: (() => void) | undefined
  const onDismiss = vi.fn<() => Promise<void>>(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve
      }),
  )
  renderContainer({ onDismiss })
  await userEvent.keyboard('{Escape}{Escape}')
  await userEvent.click(screen.getByRole('dialog'))
  expect(onDismiss).toHaveBeenCalledTimes(1)

  await nextGesture()
  await userEvent.keyboard('{Escape}')
  expect(onDismiss).toHaveBeenCalledTimes(1)

  settle?.()
  await nextTask()
  await userEvent.keyboard('{Escape}')
  expect(onDismiss).toHaveBeenCalledTimes(2)
})

test('a double click on Close asks once, and a later click asks again', async () => {
  const { onDismiss } = renderContainer()
  const close = screen.getByRole('button', { name: 'Close' })
  await userEvent.dblClick(close)
  expect(onDismiss).toHaveBeenCalledTimes(1)
  await nextGesture()
  await userEvent.click(close)
  expect(onDismiss).toHaveBeenCalledTimes(2)
})

const Cross = ({ accessibilityLabel, onPress }: CloseButtonProps) => (
  <button type="button" className="cross" aria-label={accessibilityLabel} onClick={onPress} />
)

test("the application's own Close button takes the place of the kit's, and dismisses once", async () => {
  const { onDismiss } = renderContainer({ closeButton: Cross, closeLabel: 'Leave' })
  const close = screen.getByRole('button', { name: 'Leave' })
  expect(close.className).toBe('cross')
  expect(close.parentElement?.className).toContain('if-dialog-close')
  expect(screen.getAllByRole('button')).toHaveLength(2)
  await userEvent.dblClick(close)
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

test("the application's own Close button is left out with the kit's", () => {
  const { rerender } = renderContainer({ closeButton: Cross, dismissable: false })
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  rerender(
    <FlowContainer
      displayMode="inline"
      dismissable
      onDismiss={() => {}}
      instanceId="flow-1"
      closeButton={Cross}
    />,
  )
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
})

test.each([
  ['the kit', undefined],
  ['the application', Cross],
])('focus starts on the content, though the Close button of %s comes first', (_, closeButton) => {
  renderContainer({ closeButton })
  const [first] = screen.getAllByRole('button')
  expect(first).toBe(screen.getByRole('button', { name: 'Close' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm' }))
})

test('repeated Escapes on an overlay that is not dismissable leave it, and the focus in it, alone', async () => {
  render(
    <FlowContainer displayMode="modal" dismissable={false} onDismiss={() => {}} instanceId="flow-1">
      <button type="button">Confirm</button>
      <input aria-label="Coupon" />
    </FlowContainer>,
  )
  const dialog = screen.getByRole('dialog')
  const coupon = screen.getByLabelText('Coupon')
  await userEvent.type(coupon, 'FREE{Escape}{Escape}{Escape}')
  await nextTask()
  expect(dialog.getAttribute('closedby')).toBe('none')
  expect(openDialogs).toEqual([dialog])
  expect(document.activeElement).toBe(coupon)
})

test('a close the browser forces leaves focus where it was', async () => {
  render(
    <FlowContainer displayMode="modal" dismissable onDismiss={() => {}} instanceId="flow-1">
      <button type="button">Confirm</button>
      <input aria-label="Tip" />
    </FlowContainer>,
  )
  const tip = screen.getByLabelText('Tip')
  tip.focus()
  closeDialog(screen.getByRole<HTMLDialogElement>('dialog'))
  await nextTask()
  expect(document.activeElement).toBe(tip)
})

const stagedOverlay = (stage: 'Review' | 'Confirmed') => (
  <FlowContainer displayMode="modal" dismissable onDismiss={() => {}} instanceId="flow-1">
    <Text key={stage} variant="heading">
      {stage}
    </Text>
    <Text variant="heading">Pickup</Text>
  </FlowContainer>
)

test('an overlay is named by its first heading in document order, whichever arrived last', () => {
  const { rerender } = render(stagedOverlay('Review'))
  expect(screen.getByRole('dialog', { name: 'Review' })).toBeDefined()
  rerender(stagedOverlay('Confirmed'))
  expect(screen.getByRole('dialog', { name: 'Confirmed' })).toBeDefined()
})

test.each([
  [true, 1],
  [false, 0],
])('a close the browser forces (dismissable %s) shows it again', async (dismissable, calls) => {
  const { onDismiss } = renderContainer({ dismissable })
  const dialog = screen.getByRole<HTMLDialogElement>('dialog')
  closeDialog(dialog)
  await nextTask()
  expect(dialog.open).toBe(true)
  expect(onDismiss).toHaveBeenCalledTimes(calls)
})

function Opener({ onDismissed }: { onDismissed: () => void }) {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        Order
      </button>
      {isOpen && (
        <FlowContainer
          displayMode="modal"
          dismissable
          instanceId="flow-1"
          onDismiss={() => {
            onDismissed()
            setIsOpen(false)
          }}
        >
          <button type="button">Confirm</button>
        </FlowContainer>
      )}
    </>
  )
}

test('focus moves in, and returns to where it was once the owner removes the Flow', async () => {
  const onDismissed = vi.fn<() => void>()
  render(
    <StrictMode>
      <Opener onDismissed={onDismissed} />
    </StrictMode>,
  )
  const opener = screen.getByRole('button', { name: 'Order' })
  await userEvent.click(opener)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm' }))
  await nextTask()

  await userEvent.keyboard('{Escape}')
  await nextTask()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
  expect(onDismissed).toHaveBeenCalledTimes(1)
})

test('with two overlays open only the top one is dismissed', async () => {
  const dismissParent = vi.fn<() => void>()
  const dismissChild = vi.fn<() => void>()
  const parent = (
    <FlowContainer
      displayMode="fullscreen"
      dismissable
      onDismiss={dismissParent}
      instanceId="parent"
      accessibilityLabel="Order"
    >
      <button type="button">Add Item</button>
    </FlowContainer>
  )
  const { rerender } = render(<div>{parent}</div>)
  const addItem = screen.getByRole('button', { name: 'Add Item' })
  rerender(
    <div>
      {parent}
      <FlowContainer
        displayMode="sheet"
        dismissable
        onDismiss={dismissChild}
        instanceId="child"
        accessibilityLabel="Menu"
      >
        <button type="button">Latte</button>
      </FlowContainer>
    </div>,
  )
  await userEvent.keyboard('{Escape}')
  expect(dismissChild).toHaveBeenCalledTimes(1)
  expect(dismissParent).not.toHaveBeenCalled()

  rerender(<div>{parent}</div>)
  expect(screen.getByRole<HTMLDialogElement>('dialog', { name: 'Order' }).open).toBe(true)
  expect(document.activeElement).toBe(addItem)
})

test('an overlay inside another keeps its events to itself', async () => {
  const dismissOuter = vi.fn<() => void>()
  const dismissInner = vi.fn<() => void>()
  render(
    <FlowContainer
      displayMode="modal"
      dismissable
      onDismiss={dismissOuter}
      instanceId="outer"
      accessibilityLabel="Outer"
    >
      <FlowContainer
        displayMode="modal"
        dismissable
        onDismiss={dismissInner}
        instanceId="inner"
        accessibilityLabel="Inner"
      />
    </FlowContainer>,
  )
  await nextGesture()
  await userEvent.click(screen.getByRole('dialog', { name: 'Inner' }))
  expect(dismissInner).toHaveBeenCalledTimes(1)
  expect(dismissOuter).not.toHaveBeenCalled()
})

const plainOverlay = (instanceId: string, children?: ReactNode) => (
  <FlowContainer
    key={instanceId}
    displayMode="modal"
    dismissable
    onDismiss={() => {}}
    instanceId={instanceId}
    accessibilityLabel={instanceId}
  >
    <button type="button">{`In ${instanceId}`}</button>
    {children}
  </FlowContainer>
)

const page = (instanceIds: string[]) => (
  <div>
    <button type="button">Order</button>
    {instanceIds.map((instanceId) => plainOverlay(instanceId))}
  </div>
)

const stackedNames = () => openDialogs.map((dialog) => dialog.getAttribute('aria-label'))

test.each([false, true])(
  'overlays mounted together open from the outside in (StrictMode %s)',
  (isStrict) => {
    const nested = plainOverlay('outer', plainOverlay('middle', plainOverlay('inner')))
    render(isStrict ? <StrictMode>{nested}</StrictMode> : nested)
    expect(stackedNames()).toEqual(['outer', 'middle', 'inner'])
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'In inner' }))
    if (isStrict) return
    const shown = vi.mocked(HTMLDialogElement.prototype).showModal.mock
      .contexts as HTMLDialogElement[]
    expect(shown.map((dialog) => dialog.getAttribute('aria-label'))).toEqual([
      'outer',
      'middle',
      'inner',
    ])
  },
)

test.each([
  ['together', [[]]],
  ['from the bottom up', [['b'], []]],
  ['from the top down', [['a'], []]],
])('focus returns to the opener when stacked overlays go %s', (_, steps) => {
  const { rerender } = render(page([]))
  const opener = screen.getByRole('button', { name: 'Order' })
  opener.focus()
  rerender(page(['a']))
  rerender(page(['a', 'b']))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'In b' }))
  for (const instanceIds of steps) rerender(page(instanceIds))
  expect(document.activeElement).toBe(opener)
})

test('overlays whose order in the page changes stay modal, in the order they were opened', () => {
  // As in a browser, a dialog leaves the top layer when its node is taken out to be moved
  for (const name of ['insertBefore', 'appendChild'] as const) {
    const insert = Element.prototype[name] as (...nodes: unknown[]) => Node
    vi.spyOn(Element.prototype, name).mockImplementation(function move(
      this: Element,
      ...nodes: unknown[]
    ) {
      leaveTopLayer(nodes[0])
      return insert.apply(this, nodes)
    })
  }
  const { rerender } = render(page(['a', 'b', 'c']))
  screen.getByRole('button', { name: 'In c' }).focus()
  rerender(page(['c', 'b', 'a']))
  expect(stackedNames()).toEqual(['a', 'b', 'c'])
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'In c' }))
})
