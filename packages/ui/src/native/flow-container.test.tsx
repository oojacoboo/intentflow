import {
  Button,
  type CloseButtonProps,
  createTheme,
  FlowContainer,
  type FlowContainerProps,
  Input,
  OverlayHost,
  Stack,
  Text,
  ThemeProvider,
} from '@intentflow/ui'
import { act, fireEvent, render, screen, userEvent, within } from '@testing-library/react-native'
import { Component, createContext, type ReactNode, StrictMode, useContext } from 'react'
import {
  AccessibilityInfo,
  DeviceEventEmitter,
  Dimensions,
  StyleSheet,
  type TextStyle,
} from 'react-native'
import { describe, expect, test, vi } from 'vitest'

const wait = (milliseconds: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(() => resolve(), milliseconds)))
const nextGesture = () => wait(510)

const container = (props: Partial<FlowContainerProps> = {}) => (
  <FlowContainer
    displayMode="modal"
    dismissable
    onDismiss={() => {}}
    instanceId="flow-1"
    accessibilityLabel="Order"
    {...props}
  >
    {props.children ?? <Text variant="heading">Review Order</Text>}
  </FlowContainer>
)

const modals = () => screen.container.queryAll(({ type }) => type === 'ModalHostView')

/** Android's back button, which reaches the modal on top */
const pressBack = async () => {
  const top = modals().at(-1)
  if (top) await fireEvent(top, 'requestClose')
}

/** A tap as a device reports it: where it begins, then the press */
const pressBackdrop = async () => {
  const backdrop = screen.getByTestId('intentflow-backdrop', { includeHiddenElements: true })
  await userEvent.setup().press(backdrop)
}

const styleOf = ({ props }: { props: Record<string, unknown> }) =>
  StyleSheet.flatten(props['style'] as TextStyle) ?? {}

test('inline draws in place, with no modal', async () => {
  await render(container({ displayMode: 'inline', children: 'Latte' }))
  expect(modals()).toEqual([])
  expect(screen.getByText('Latte')).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
})

describe.each(['modal', 'sheet', 'fullscreen'] as const)('%s', (displayMode) => {
  test('opens as a modal that hides the screen behind it from a screen reader', async () => {
    await render(container({ displayMode }))
    expect(modals()).toHaveLength(1)
    expect(screen.getByLabelText('Order').props).toMatchObject({
      accessibilityViewIsModal: true,
      nativeID: 'flow-1',
    })
    expect(screen.getByRole('header', { name: 'Review Order' })).toBeDefined()
  })

  test('the back button asks to dismiss once and leaves closing to the owner', async () => {
    const onDismiss = vi.fn<() => void>()
    await render(container({ displayMode, onDismiss }))
    await pressBack()
    await pressBack()
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(modals()).toHaveLength(1)
  })

  test('the Close button asks to dismiss once', async () => {
    const onDismiss = vi.fn<() => void>()
    await render(container({ displayMode, onDismiss, closeLabel: 'Leave' }))
    const close = screen.getByRole('button', { name: 'Leave' })
    await fireEvent.press(close)
    await fireEvent.press(close)
    expect(onDismiss.mock.calls).toEqual([[]])
  })

  test('cannot be dismissed when it is not dismissable', async () => {
    const onDismiss = vi.fn<() => void>()
    await render(container({ displayMode, onDismiss, dismissable: false }))
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    await nextGesture()
    await pressBack()
    if (displayMode !== 'fullscreen') await pressBackdrop()
    expect(onDismiss).not.toHaveBeenCalled()
    expect(modals()).toHaveLength(1)
  })
})

test('stays open, without its Close button, once it can no longer be dismissed', async () => {
  const onDismiss = vi.fn<() => void>()
  const { rerender } = await render(container({ onDismiss }))
  await rerender(container({ onDismiss, dismissable: false }))
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  await pressBack()
  expect(onDismiss).not.toHaveBeenCalled()
  expect(modals()).toHaveLength(1)
})

const Leave = ({ accessibilityLabel, onPress }: CloseButtonProps) => (
  <Button accessibilityLabel={accessibilityLabel} onPress={onPress}>
    Back to the Order
  </Button>
)

test("the application's own Close button takes the place of the kit's", async () => {
  const onDismiss = vi.fn<() => void>()
  await render(container({ onDismiss, closeButton: Leave }))
  const close = screen.getByRole('button', { name: 'Close' })
  expect(within(close).getByText('Back to the Order')).toBeDefined()
  expect(screen.queryByText('×')).toBeNull()
  await fireEvent.press(close)
  await fireEvent.press(close)
  expect(onDismiss.mock.calls).toEqual([[]])
})

test('a press on the backdrop dismisses, unless it belongs to the double tap that opened it', async () => {
  const onDismiss = vi.fn<() => void>()
  await render(container({ onDismiss }))
  await pressBackdrop()
  expect(onDismiss).not.toHaveBeenCalled()
  await nextGesture()
  await pressBackdrop()
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

test('an owner that is still dismissing is not asked again', async () => {
  let settle: (() => void) | undefined
  const onDismiss = vi.fn<() => Promise<void>>(
    () =>
      new Promise<void>((resolve) => {
        settle = resolve
      }),
  )
  await render(container({ onDismiss }))
  await pressBack()
  await nextGesture()
  await pressBack()
  expect(onDismiss).toHaveBeenCalledTimes(1)

  settle?.()
  await wait(0)
  await pressBack()
  expect(onDismiss).toHaveBeenCalledTimes(2)
})

const screenWith = (instanceIds: string[]) => (
  <Stack>
    {instanceIds.map((instanceId) => (
      <FlowContainer
        key={instanceId}
        displayMode="modal"
        dismissable
        onDismiss={() => {}}
        instanceId={instanceId}
        accessibilityLabel={instanceId}
      >
        <Input label={`Note in ${instanceId}`} />
      </FlowContainer>
    ))}
  </Stack>
)

/** The modals each modal is inside, outermost first; iOS shows none that is next to another */
const nesting = () =>
  modals().map((modal) =>
    within(modal)
      .getAllByLabelText(/^[abc]$/)
      .map(({ props }) => props['accessibilityLabel']),
  )

test.each([false, true])(
  'an overlay next to an open one is drawn inside it (StrictMode %s)',
  async (isStrict) => {
    const inMode = (screenful: ReactNode) =>
      isStrict ? <StrictMode>{screenful}</StrictMode> : <>{screenful}</>
    const { rerender } = await render(inMode(screenWith(['a'])))
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Note in a'), 'first')
    await rerender(inMode(screenWith(['a', 'b', 'c'])))
    expect(nesting()).toEqual([['a', 'b', 'c'], ['b', 'c'], ['c']])
    await user.type(screen.getByLabelText('Note in b'), 'second')

    await rerender(inMode(screenWith(['a', 'b'])))
    expect(nesting()).toEqual([['a', 'b'], ['b']])
    await rerender(inMode(screenWith(['a'])))
    expect(nesting()).toEqual([['a']])
    await rerender(inMode(screenWith([])))
    expect(nesting()).toEqual([])
  },
)

test('what is typed in an overlay survives another one opening and closing above it', async () => {
  const { rerender } = await render(screenWith(['a']))
  const note = screen.getByLabelText('Note in a')
  await rerender(screenWith(['a', 'b']))
  expect(screen.getByLabelText('Note in a')).toBe(note)
  await rerender(screenWith(['a']))
  expect(screen.getByLabelText('Note in a')).toBe(note)
})

test('an overlay stays open when the one below it goes', async () => {
  const { rerender } = await render(screenWith(['a', 'b', 'c']))
  await rerender(screenWith(['b', 'c']))
  expect(nesting()).toEqual([['b', 'c'], ['c']])
  await rerender(screenWith(['c']))
  expect(nesting()).toEqual([['c']])
})

const hosted = (instanceIds: string[]) => <OverlayHost>{screenWith(instanceIds)}</OverlayHost>
const labels = () =>
  screen.getAllByLabelText(/^[abc]$/).map(({ props }) => props['accessibilityLabel'])

const TableNumber = createContext('none')
const Confirm = () =>
  container({ accessibilityLabel: 'b', children: <Text>Table {useContext(TableNumber)}</Text> })
const flowWithConfirm = (displayMode: 'inline' | 'modal') => (
  <OverlayHost>
    {container({
      displayMode,
      accessibilityLabel: 'a',
      children: (
        <TableNumber value="7">
          <Confirm />
        </TableNumber>
      ),
    })}
  </OverlayHost>
)

describe('in an OverlayHost', () => {
  test('an overlay keeps its state when the ones below it close, in any order', async () => {
    const { rerender } = await render(hosted(['a', 'b', 'c']))
    expect(nesting()).toEqual([['a', 'b', 'c'], ['b', 'c'], ['c']])
    const note = screen.getByLabelText('Note in c')
    await userEvent.setup().type(note, 'No foam')
    await rerender(hosted(['b', 'c']))
    await rerender(hosted(['c']))
    expect(labels()).toEqual(['c'])
    expect(screen.getByLabelText('Note in c')).toBe(note)
    expect(screen.getByDisplayValue('No foam')).toBe(note)

    // What was left of the ones below goes with the last one above them
    expect(modals()).toHaveLength(3)
    await rerender(hosted([]))
    expect(modals()).toEqual([])
  })

  test('an overlay that replaces the one below opens above the one that stayed', async () => {
    const { rerender } = await render(hosted(['a', 'b']))
    const note = screen.getByLabelText('Note in b')
    await rerender(hosted(['b', 'c']))
    expect(labels()).toEqual(['b', 'c'])
    expect(screen.getByLabelText('Note in b')).toBe(note)
  })

  test('an overlay that replaces the only one takes over its modal', async () => {
    const { rerender } = await render(hosted(['a']))
    const [modal] = modals()
    await userEvent.setup().type(screen.getByLabelText('Note in a'), 'No foam')
    await rerender(hosted(['b']))
    expect(labels()).toEqual(['b'])
    expect(modals()).toEqual([modal])
    expect(screen.queryByDisplayValue('No foam')).toBeNull()
  })

  test('an overlay updates, and its events reach its owner', async () => {
    const onDismiss = vi.fn<() => void>()
    const order = (text: string) => (
      <OverlayHost>{container({ onDismiss, children: <Text>{text}</Text> })}</OverlayHost>
    )
    const { rerender } = await render(order('One'))
    await rerender(order('Two'))
    expect(screen.queryByText('One')).toBeNull()
    expect(screen.getByText('Two')).toBeDefined()
    await pressBack()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  test('an overlay that a Flow draws itself still reads the contexts of that Flow', async () => {
    const { unmount } = await render(flowWithConfirm('modal'))
    expect(nesting()).toEqual([['a', 'b'], ['b']])
    expect(screen.getByText('Table 7')).toBeDefined()
    await unmount()
    await render(flowWithConfirm('inline'))
    expect(screen.getByText('Table 7')).toBeDefined()
  })

  test('its insets keep an overlay clear of the system bars', async () => {
    const insets = { top: 40, right: 1, bottom: 24, left: 2 }
    const opened = (displayMode: 'modal' | 'sheet' | 'fullscreen') => (
      <OverlayHost insets={insets}>{container({ displayMode })}</OverlayHost>
    )
    const { rerender } = await render(opened('fullscreen'))
    const panelStyle = () => styleOf(screen.getByLabelText('Order'))
    expect(panelStyle()).toMatchObject({
      paddingTop: 40,
      paddingRight: 1,
      paddingBottom: 24,
      paddingLeft: 2,
    })
    await rerender(opened('sheet'))
    expect(panelStyle()).toMatchObject({ paddingRight: 1, paddingBottom: 24, paddingLeft: 2 })
    expect(panelStyle()).not.toHaveProperty('paddingTop')
    await rerender(opened('modal'))
    expect(panelStyle()).not.toHaveProperty('paddingBottom')
    const frame = screen.getByLabelText('Order').parent
    expect(frame && styleOf(frame)).toMatchObject({
      paddingTop: 40,
      paddingBottom: 24,
      paddingLeft: 16,
    })
  })
})

test('without an OverlayHost an overlay starts over when the one below it closes', async () => {
  const { rerender } = await render(screenWith(['a', 'b']))
  await userEvent.setup().type(screen.getByLabelText('Note in b'), 'No foam')
  await rerender(screenWith(['b']))
  expect(screen.getByLabelText('Note in b')).toBeDefined()
  expect(screen.queryByDisplayValue('No foam')).toBeNull()
})

test.each(['modal', 'sheet'] as const)(
  'a %s moves up when the keyboard opens',
  async (displayMode) => {
    await render(container({ displayMode, children: <Input label="Note" /> }))
    const { width, height } = Dimensions.get('window')
    const avoiding = screen.container
      .queryAll(({ props }) => typeof props['onLayout'] === 'function')
      .at(0)
    if (!avoiding) throw new Error('Nothing measures the space above the keyboard')
    await fireEvent(avoiding, 'layout', {
      persist: () => {},
      nativeEvent: { layout: { x: 0, y: 0, width, height } },
    })
    await act(() => {
      DeviceEventEmitter.emit('keyboardWillShow', {
        duration: 0,
        easing: 'keyboard',
        endCoordinates: { screenX: 0, screenY: height - 300, width, height: 300 },
      })
    })
    await wait(0)
    expect(styleOf(avoiding).paddingBottom).toBe(300)
    // The native adjustment would scroll the field away as well
    const scrollers = screen.container.queryAll(
      ({ props }) => props['automaticallyAdjustKeyboardInsets'] === true,
    )
    expect(scrollers).toEqual([])
  },
)

test('VoiceOver, which does not read the label of a group, is told what opened', async () => {
  const announce = vi
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockReturnValue()
  const { rerender } = await render(container({ accessibilityLabel: 'Place Order' }))
  await rerender(container({ accessibilityLabel: 'Place Order' }))
  expect(announce.mock.calls.map(([text]) => text)).toEqual(['Place Order'])
})

const Broken = () => {
  throw new Error('No menu')
}

class Boundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  override render() {
    return this.state.failed ? <Text>{`Caught by ${this.props.name}`}</Text> : this.props.children
  }
}

test('an error boundary inside a container catches what fails in it', async () => {
  vi.spyOn(console, 'error').mockReturnValue()
  await render(
    <>
      {container({ accessibilityLabel: 'a' })}
      {container({
        accessibilityLabel: 'b',
        children: (
          <Boundary name="b">
            <Broken />
          </Boundary>
        ),
      })}
    </>,
  )
  expect(screen.getByText('Caught by b')).toBeDefined()
  expect(nesting()).toEqual([['a', 'b'], ['b']])
})

test('an overlay written inside another opens above it and keeps its events to itself', async () => {
  const dismissOuter = vi.fn<() => void>()
  const dismissInner = vi.fn<() => void>()
  await render(
    container({
      onDismiss: dismissOuter,
      accessibilityLabel: 'a',
      children: container({ onDismiss: dismissInner, accessibilityLabel: 'b' }),
    }),
  )
  expect(nesting()).toEqual([['a', 'b'], ['b']])
  await pressBack()
  expect(dismissInner).toHaveBeenCalledTimes(1)
  expect(dismissOuter).not.toHaveBeenCalled()
})

test('an overlay above another updates, and keeps the theme it was given', async () => {
  const theme = createTheme({ colors: { background: '#111111', text: '#eeeeee' } })
  const themed = (text: string) => (
    <>
      {container({ accessibilityLabel: 'a' })}
      <ThemeProvider theme={theme}>
        {container({ accessibilityLabel: 'b', children: <Text>{text}</Text> })}
      </ThemeProvider>
    </>
  )
  const { rerender } = await render(themed('One'))
  await rerender(themed('Two'))
  expect(screen.queryByText('One')).toBeNull()
  expect(styleOf(screen.getByText('Two')).color).toBe('#eeeeee')
  expect(styleOf(screen.getByLabelText('b')).backgroundColor).toBe('#111111')
  expect(styleOf(screen.getByLabelText('a')).backgroundColor).toBe('#ffffff')
})
