import type { FlowSnapshot } from '@intentflow/core'
import { createFlowClient, type FlowClient } from '@intentflow/core/runtime'
import { act, render, renderHook, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { StrictMode, useEffect, type ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createFakeClient } from './fake-client.test.fixture.ts'
import {
  useCollapsedFlows,
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
  useRenderContext,
} from './hooks.ts'
import {
  confirmedOrder,
  latte,
  orderSnapshot,
  processingOrder,
  type OrderFlow,
} from './order-flow.test.fixture.ts'
import { FlowProvider, IntentFlowProvider } from './provider.tsx'
import { forgetChoice, keepChoice, readChoices } from './readme-choices.test.fixture.ts'
import { Feed } from './readme-feed.test.fixture.tsx'
import { Question } from './readme-question.test.fixture.tsx'
import { createClientRegistry } from './registry.ts'
import { createShop } from './shop.test.fixture.ts'

const registry = createClientRegistry({})

function inFlow(client: FlowClient) {
  return ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <IntentFlowProvider client={client} registry={registry} platform="mcp">
        <FlowProvider instanceId="order-1">{children}</FlowProvider>
      </IntentFlowProvider>
    </StrictMode>
  )
}

const flowHooks = {
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useRenderContext,
}

describe('outside', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  test.each(Object.entries(flowHooks))('a Flow, %s says so', (name, useHook) => {
    expect(() => renderHook(() => useHook())).toThrow(`${name} must be used inside a Flow`)
  })

  test('the provider, useIntentFlow, useCollapsedFlows and FlowProvider say so', () => {
    const reason = 'must be used inside <IntentFlowProvider>'
    expect(() => renderHook(() => useCollapsedFlows())).toThrow(`useCollapsedFlows ${reason}`)
    expect(() => renderHook(() => useIntentFlow())).toThrow(`useIntentFlow ${reason}`)
    expect(() => render(<FlowProvider instanceId="order-1" />)).toThrow(`<FlowProvider> ${reason}`)
  })
})

test('useIntentFlow follows the state and acts on the client', async () => {
  const { client, put, change } = createFakeClient()
  const { result } = renderHook(() => useIntentFlow(), { wrapper: inFlowless(client) })
  expect(result.current).toMatchObject({ flows: [], status: 'idle', isAnswering: false })
  act(() => put(orderSnapshot()))
  expect(result.current.flows).toEqual([orderSnapshot()])
  act(() => change({ status: 'running', isAnswering: true }))
  expect(result.current).toMatchObject({ status: 'running', isAnswering: true })

  const { prompt, stop, invoke, dismiss, clear } = result.current
  await act(async () => {
    await prompt('Hello')
    await stop()
    await invoke('order.track', { orderId: 'A7' }, { displayMode: 'sheet', replaces: 'order-1' })
    await dismiss('order-1', 'timeout')
    await clear()
  })
  expect(client.prompt).toHaveBeenCalledExactlyOnceWith('Hello')
  expect(client.clear).toHaveBeenCalledOnce()
  expect(client.stop).toHaveBeenCalledOnce()
  expect(client.invoke).toHaveBeenCalledExactlyOnceWith(
    'order.track',
    { orderId: 'A7' },
    { displayMode: 'sheet', replaces: 'order-1' },
  )
  expect(client.dismiss).toHaveBeenCalledExactlyOnceWith('order-1', 'timeout')
})

function inFlowless(client: FlowClient, components = registry) {
  return ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <IntentFlowProvider client={client} registry={components}>
        {children}
      </IntentFlowProvider>
    </StrictMode>
  )
}

test('useFlowProps gives the hydrated props', () => {
  const { client } = createFakeClient([orderSnapshot()])
  const { result } = renderHook(() => useFlowProps<OrderFlow>(), { wrapper: inFlow(client) })
  expect(result.current).toEqual(latte)
})

describe('useFlowState', () => {
  test('describes the state without the machine', () => {
    const { client, put } = createFakeClient([
      orderSnapshot({ state: { editing: 'payment' }, tags: ['draft'] }),
    ])
    const { result } = renderHook(() => useFlowState(), { wrapper: inFlow(client) })
    const { matches, can, hasTag } = result.current
    expect(result.current).toMatchObject({
      value: { editing: 'payment' },
      context: { paymentId: 'visa' },
      status: 'active',
      output: undefined,
      tags: ['draft'],
      pending: false,
    })
    expect([matches('editing'), matches({ editing: 'payment' }), matches('review')]).toEqual([
      true,
      true,
      false,
    ])
    expect([can('CONFIRM'), can('RETRY')]).toEqual([true, false])
    expect([hasTag('draft'), hasTag('busy')]).toEqual([true, false])

    act(() => put(orderSnapshot({ ...confirmedOrder, revision: 2 })))
    expect(result.current).toMatchObject({ status: 'done', output: { orderId: 'A7' }, events: [] })
  })

  test('is the same object until this Flow changes', () => {
    const { client, put } = createFakeClient([orderSnapshot()])
    const { result } = renderHook(() => useFlowState(), { wrapper: inFlow(client) })
    const before = result.current
    act(() => put(orderSnapshot({ instanceId: 'order-2' })))
    expect(result.current).toBe(before)
  })

  test('is pending while an event of this Flow is at work', () => {
    const { client, change } = createFakeClient([orderSnapshot()])
    const { result } = renderHook(() => useFlowState(), { wrapper: inFlow(client) })
    act(() => change({ pending: { 'order-2': ['CONFIRM'] } }))
    expect(result.current.pending).toBe(false)
    act(() => change({ pending: { 'order-1': ['CONFIRM'] } }))
    expect(result.current.pending).toBe(true)
    act(() => change({ pending: {} }))
    expect(result.current.pending).toBe(false)
  })
})

test('useFlowDispatch sends events of this instance and stays the same function', async () => {
  const { client, put } = createFakeClient([orderSnapshot()])
  const { result } = renderHook(() => useFlowDispatch<OrderFlow>(), { wrapper: inFlow(client) })
  const dispatch = result.current
  await act(async () => {
    expect(await dispatch({ type: 'SELECT_PAYMENT', id: 'cash' })).toBe(true)
    client.send.mockResolvedValueOnce(false)
    expect(await dispatch('CONFIRM')).toBe(false)
    put(orderSnapshot({ ...processingOrder, revision: 2 }))
  })
  expect(client.send.mock.calls).toEqual([
    ['order-1', { type: 'SELECT_PAYMENT', id: 'cash' }],
    ['order-1', 'CONFIRM'],
  ])
  expect(result.current).toBe(dispatch)
})

test('useFlowError shows the error of this Flow while the client has it', () => {
  const { client, change, fail } = createFakeClient([orderSnapshot()])
  const { result } = renderHook(() => useFlowError(), { wrapper: inFlow(client) })
  act(() => fail('order-2', 'Not yours'))
  expect(result.current).toBeUndefined()
  act(() => fail('order-1', 'Declined'))
  expect(result.current).toMatchObject({ code: 'MUTATION_FAILED', message: 'Declined' })
  act(() => change({ errors: {} }))
  expect(result.current).toBeUndefined()
})

describe('useFlow', () => {
  test('describes the instance, and dismisses it', async () => {
    const { client } = createFakeClient([orderSnapshot({ displayMode: 'modal' })])
    const { result } = renderHook(() => useFlow(), { wrapper: inFlow(client) })
    expect(result.current).toMatchObject({
      instanceId: 'order-1',
      intentId: 'order.place',
      title: 'Place Order',
      displayMode: 'modal',
      dismissable: true,
      followUp: undefined,
    })
    await act(async () => {
      await result.current.invokeFollowUp()
      await result.current.dismiss()
    })
    expect(client.invoke).not.toHaveBeenCalled()
    expect(client.dismiss.mock.calls).toEqual([['order-1', undefined]])
  })

  test('starts the follow-up with its entities', async () => {
    const { client } = createFakeClient([orderSnapshot(confirmedOrder)])
    const { result } = renderHook(() => useFlow(), { wrapper: inFlow(client) })
    await act(async () => result.current.invokeFollowUp())
    expect(client.invoke).toHaveBeenCalledExactlyOnceWith('order.track', { orderId: 'A7' })
  })
})

test('useRenderContext tells where the Flow is rendered', () => {
  const { client } = createFakeClient([orderSnapshot({ displayMode: 'sheet' })])
  const { result } = renderHook(() => useRenderContext(), { wrapper: inFlow(client) })
  expect(result.current).toEqual({ platform: 'mcp', displayMode: 'sheet', interactive: true })
})

const Drink = () => <p>{useFlowProps<OrderFlow>().drink}</p>

test('a Flow that is dismissed takes its components with it', () => {
  const { client, put } = createFakeClient([orderSnapshot()])
  const Wrapper = inFlow(client)
  render(
    <Wrapper>
      <Drink />
    </Wrapper>,
  )
  expect(screen.getByText('Latte')).toBeDefined()
  act(() => put(orderSnapshot({ revision: 2, status: 'dismissed' })))
  expect(screen.queryByText('Latte')).toBeNull()
})

const secondOrder = orderSnapshot({ instanceId: 'order-2' })

interface FirstOrderProps {
  flowCount: number
  isCollapsed: boolean
  onRender: (seen: { flowCount: number; isCollapsed: boolean }) => void
}

function FirstOrder({ flowCount, isCollapsed, onRender }: FirstOrderProps) {
  onRender({ flowCount, isCollapsed })
  return <p>{isCollapsed ? 'Collapsed' : 'Open'}</p>
}

function FirstOrderInFeed({ onRender }: Pick<FirstOrderProps, 'onRender'>) {
  const { flows } = useIntentFlow()
  const { isCollapsed } = useCollapsedFlows()
  return (
    <FirstOrder flowCount={flows.length} isCollapsed={isCollapsed('order-1')} onRender={onRender} />
  )
}

/** Renders the first order below the hook, and notes what it was told in each render */
function renderFirstOrder(client: FlowClient) {
  const seen: { flowCount: number; isCollapsed: boolean }[] = []
  render(<FirstOrderInFeed onRender={(told) => seen.push(told)} />, { wrapper: inFlowless(client) })
  return seen
}

const shownOrders = () => screen.getAllByText(/^id-/).map(({ textContent }) => textContent)

const hiddenTexts = () =>
  [...document.querySelectorAll('[hidden]')].map(({ textContent }) => textContent)

describe('useCollapsedFlows', () => {
  test('it collapses in the commit that adds the newer one', () => {
    const { client, put } = createFakeClient([orderSnapshot()])
    const seen = renderFirstOrder(client)
    act(() => put(secondOrder))
    expect(screen.getByText('Collapsed')).toBeDefined()
    expect(seen).toContainEqual({ flowCount: 1, isCollapsed: false })
    expect(seen).not.toContainEqual({ flowCount: 2, isCollapsed: false })
  })

  test('a Flow replaced by its successor does not open an older one in between', () => {
    const { client, put, change } = createFakeClient([orderSnapshot(), secondOrder])
    const seen = renderFirstOrder(client)
    act(() => change({ status: 'running' }))
    act(() => put({ ...secondOrder, status: 'dismissed' }))
    act(() => put(orderSnapshot({ instanceId: 'order-3' })))
    act(() => change({ status: 'idle' }))
    expect(seen).toContainEqual({ flowCount: 1, isCollapsed: true })
    expect(seen.filter(({ isCollapsed }) => !isCollapsed)).toEqual([])
  })

  test('one about the same record collapses the older one, in the list of the conversation too', () => {
    const about = { record: 'order', id: 'A7' }
    const receipt = orderSnapshot({ ...confirmedOrder, about })
    const { client, put } = createFakeClient([receipt])
    const { result, rerender } = renderHook(
      ({ feed }: { feed?: FlowSnapshot[] }) => useCollapsedFlows({ feed }),
      { wrapper: inFlowless(client), initialProps: {} },
    )
    const tracker = orderSnapshot({ instanceId: 'track-1', intentId: 'order.track', about })
    rerender({ feed: [receipt, tracker] })
    expect(result.current.isCollapsed('order-1')).toBe(true)
    rerender({})
    expect(result.current.isCollapsed('order-1')).toBe(false)
    act(() => put(tracker))
    expect(result.current.isCollapsed('order-1')).toBe(true)
    // What the API says of the order now is no newer Flow
    act(() => result.current.toggle('order-1'))
    act(() => put({ ...receipt, revision: 9, props: { ...receipt.props, drink: 'Mocha' } }))
    expect(result.current.isCollapsed('order-1')).toBe(false)
  })

  test('a press, a change by the model, a question and an answer in words collapse nothing', () => {
    const { client, put, change } = createFakeClient([orderSnapshot({ collapseOn: 'any-flow' })])
    const { result } = renderHook(() => useCollapsedFlows(), { wrapper: inFlowless(client) })
    act(() => put(orderSnapshot({ collapseOn: 'any-flow', revision: 2 })))
    act(() =>
      change({
        messages: [
          ...client.getState().messages,
          { id: 'user-1', role: 'user', text: 'Make it two' },
          { id: 'answer-1', role: 'assistant', text: 'Two it is.' },
        ],
        clarification: { message: 'Which one?', options: [{ label: 'Latte' }] },
        pending: { 'order-1': ['CONFIRM'] },
      }),
    )
    expect(result.current.isCollapsed('order-1')).toBe(false)
    expect(result.current.hasStrip('order-1')).toBe(false)
  })

  test('follows a press and an error', () => {
    const { client, put, change, fail } = createFakeClient([orderSnapshot(), secondOrder])
    const { result } = renderHook(() => useCollapsedFlows(), { wrapper: inFlowless(client) })
    const isCollapsed = () => result.current.isCollapsed('order-1')
    expect(isCollapsed()).toBe(true)
    act(() => result.current.toggle('order-1'))
    expect(isCollapsed()).toBe(false)
    act(() => result.current.toggle('order-1'))
    expect(isCollapsed()).toBe(true)

    act(() => fail('order-1', 'Declined'))
    expect(isCollapsed()).toBe(false)
    act(() => put(orderSnapshot({ instanceId: 'order-3' })))
    expect(isCollapsed()).toBe(false)
    act(() => change({ errors: {} }))
    expect(isCollapsed()).toBe(false)
  })

  test('the older one opens when the newer one is closed', () => {
    const { client, put } = createFakeClient([orderSnapshot(), secondOrder])
    const { result } = renderHook(() => useCollapsedFlows(), { wrapper: inFlowless(client) })
    expect(result.current.isCollapsed('order-1')).toBe(true)
    act(() => put({ ...secondOrder, status: 'dismissed' }))
    expect(result.current.isCollapsed('order-1')).toBe(false)
    expect(result.current.hasStrip('order-1')).toBe(true)
  })

  test('what the user chose before is read once', () => {
    const { client } = createFakeClient([orderSnapshot(), secondOrder])
    const { result, rerender } = renderHook(
      ({ initial }: { initial: Record<string, boolean> }) => useCollapsedFlows({ initial }),
      { wrapper: inFlowless(client), initialProps: { initial: { 'order-1': false } } },
    )
    expect(result.current.isCollapsed('order-1')).toBe(false)
    expect(result.current.hasStrip('order-1')).toBe(true)
    rerender({ initial: { 'order-1': true } })
    expect(result.current.isCollapsed('order-1')).toBe(false)
  })

  test('tells of a press and of nothing else', () => {
    const { client, put, change, fail } = createFakeClient([orderSnapshot()])
    const onToggle = vi.fn<(instanceId: string, isCollapsed: boolean) => void>()
    const { result } = renderHook(
      () => useCollapsedFlows({ initial: { 'order-1': false }, onToggle }),
      { wrapper: inFlowless(client) },
    )
    act(() => put(secondOrder))
    act(() => fail('order-1', 'Declined'))
    act(() => change({ errors: {} }))
    act(() => put(orderSnapshot({ instanceId: 'order-3' })))
    expect(result.current.isCollapsed('order-1')).toBe(true)
    expect(onToggle).not.toHaveBeenCalled()

    act(() => result.current.toggle('order-1'))
    // Two presses before anything is rendered
    act(() => {
      result.current.toggle('order-1')
      result.current.toggle('order-1')
    })
    act(() => result.current.toggle('unknown'))
    expect(onToggle.mock.calls).toEqual([
      ['order-1', false],
      ['order-1', true],
      ['order-1', false],
    ])
    expect(result.current.isCollapsed('order-1')).toBe(false)
  })

  test('tells when a rule has ended a choice, and once', () => {
    const { client, put, change, fail } = createFakeClient([orderSnapshot(), secondOrder])
    const onForget = vi.fn<(instanceId: string) => void>()
    const { result } = renderHook(
      () => useCollapsedFlows({ initial: { 'order-1': false, gone: true }, onForget }),
      { wrapper: inFlowless(client) },
    )
    // A choice that nothing contradicts stays, and so does one for a Flow that is not there
    act(() => put(orderSnapshot({ revision: 2 })))
    expect(onForget).not.toHaveBeenCalled()

    act(() => put(orderSnapshot({ instanceId: 'order-3' })))
    expect(result.current.isCollapsed('order-1')).toBe(true)
    expect(onForget.mock.calls).toEqual([['order-1']])
    // Without a choice there is nothing to forget
    act(() => put(orderSnapshot({ instanceId: 'order-4' })))
    expect(onForget).toHaveBeenCalledTimes(1)

    act(() => result.current.toggle('order-1'))
    act(() =>
      change({
        messages: client
          .getState()
          .messages.map((message) =>
            message.role === 'flow' && message.instanceId === 'order-1'
              ? { ...message, id: 'order-1#2' }
              : message,
          ),
      }),
    )
    expect(onForget.mock.calls).toEqual([['order-1'], ['order-1']])

    // An error opens it, which is what the user chose the first time and not the second
    act(() => result.current.toggle('order-1'))
    act(() => fail('order-1', 'Declined'))
    expect(onForget).toHaveBeenCalledTimes(2)
    act(() => result.current.toggle('order-1'))
    act(() => fail('order-1', 'Declined again'))
    expect(onForget.mock.calls).toHaveLength(3)
  })

  test('tells it of a choice from before that an error ends at once', () => {
    const { client, fail } = createFakeClient([orderSnapshot(), secondOrder])
    fail('order-1', 'Declined')
    const onForget = vi.fn<(instanceId: string) => void>()
    const { result } = renderHook(
      () => useCollapsedFlows({ initial: { 'order-1': true }, onForget }),
      { wrapper: inFlowless(client) },
    )
    expect(result.current.isCollapsed('order-1')).toBe(false)
    expect(onForget.mock.calls).toEqual([['order-1']])
  })

  test('a choice that a rule ended does not come back with a reload', () => {
    sessionStorage.clear()
    keepChoice('order-1', false)
    keepChoice('order-2', true)
    const options = { initial: readChoices(), onToggle: keepChoice, onForget: forgetChoice }
    const { client, put } = createFakeClient([orderSnapshot(), secondOrder])
    renderHook(() => useCollapsedFlows(options), { wrapper: inFlowless(client) })
    expect(readChoices()).toEqual({ 'order-1': false, 'order-2': true })
    act(() => put(orderSnapshot({ instanceId: 'order-3' })))
    expect(readChoices()).toEqual({})
    sessionStorage.clear()
  })

  test('reads the list of the conversation when it gets one', () => {
    const { client } = createFakeClient([orderSnapshot()])
    // A new list for each render, as a careless caller makes it
    const { result, rerender } = renderHook(
      ({ newer }: { newer: string[] }) =>
        useCollapsedFlows({
          feed: ['order-1', ...newer].map((instanceId) => ({
            instanceId,
            intentId: 'order.place',
          })),
        }),
      { wrapper: inFlowless(client), initialProps: { newer: [] as string[] } },
    )
    expect(result.current.isCollapsed('order-1')).toBe(false)
    rerender({ newer: ['elsewhere'] })
    expect(result.current.isCollapsed('order-1')).toBe(true)
    expect(result.current.isCollapsed('elsewhere')).toBe(false)
  })

  test('the functions stay the same between unrelated changes', () => {
    const { client, put, change, fail } = createFakeClient([orderSnapshot(), secondOrder])
    const { result, rerender } = renderHook(() => useCollapsedFlows(), {
      wrapper: inFlowless(client),
    })
    const before = result.current
    rerender()
    act(() =>
      change({
        messages: [
          ...client.getState().messages,
          { id: 'answer-1', role: 'assistant', text: 'Hello' },
        ],
      }),
    )
    act(() => fail('order-2', 'Declined'))
    act(() => put(orderSnapshot({ instanceId: 'order-2', revision: 2 })))
    act(() => put(orderSnapshot({ instanceId: 'track-1', intentId: 'order.track' })))
    expect(result.current).toBe(before)

    act(() => before.toggle('order-1'))
    expect(result.current.isCollapsed).not.toBe(before.isCollapsed)
    expect(result.current.hasStrip).toBe(before.hasStrip)
    expect(result.current.toggle).toBe(before.toggle)
  })
})

describe('the feed of the README', () => {
  beforeEach(() => sessionStorage.clear())

  test('a receipt stays: it has neither the strip nor collapses', async () => {
    const { client } = createFakeClient([
      orderSnapshot({ ...confirmedOrder, title: 'Receipt', props: { ...latte, drink: 'Mocha' } }),
      orderSnapshot({ instanceId: 'order-2', title: 'First Order' }),
      orderSnapshot({ instanceId: 'order-3', title: 'Second Order' }),
    ])
    render(<Feed />, {
      wrapper: inFlowless(client, createClientRegistry({ 'order.place': Drink })),
    })
    const strip = screen.getByRole('button')
    expect(strip.textContent).toBe('First Order')
    expect(strip.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('Mocha')).toBeDefined()
    // Still mounted
    expect(hiddenTexts()).toEqual(['Latte'])
    await userEvent.click(strip)
    expect(strip.getAttribute('aria-expanded')).toBe('true')
    expect(hiddenTexts()).toEqual([])
  })

  test('what the user chose is there after a reload', async () => {
    const { client } = createFakeClient([orderSnapshot(), secondOrder])
    const wrapper = inFlowless(client, createClientRegistry({ 'order.place': Drink }))
    const { unmount } = render(<Feed />, { wrapper })
    expect(hiddenTexts()).toEqual(['Latte'])
    await userEvent.click(screen.getByRole('button'))
    unmount()
    render(<Feed />, { wrapper })
    expect(hiddenTexts()).toEqual([])
    await userEvent.click(screen.getByRole('button'))
    expect(hiddenTexts()).toEqual(['Latte'])
  })

  test('the component of a Flow that moved stays mounted', async () => {
    const mounts: string[] = []
    const Order = () => {
      const { instanceId } = useFlow()
      const { quantity } = useFlowState<OrderFlow>().context
      useEffect(() => void mounts.push(instanceId), [instanceId])
      return (
        <label>
          {`${instanceId}: ${quantity}`}
          <input aria-label={`Note of ${instanceId}`} />
        </label>
      )
    }
    let opened = 0
    const client = createFlowClient({
      registry: createShop().registry,
      matcher: {
        match: async ({ otherFlows }) => ({
          type: 'event',
          instanceId: otherFlows![0]!.instanceId,
          event: { type: 'SET_QUANTITY', quantity: 3 },
        }),
      },
      generateId: () => `id-${(opened += 1)}`,
    })
    await client.invoke('order.place')
    await client.invoke('order.place')
    const [first, second] = client.getState().flows.map(({ instanceId }) => instanceId)
    render(<Feed />, {
      wrapper: ({ children }: { children: ReactNode }) => (
        <IntentFlowProvider
          client={client}
          registry={createClientRegistry({ 'order.place': Order })}
        >
          {children}
        </IntentFlowProvider>
      ),
    })
    expect(shownOrders()).toEqual([`${first}: 1`, `${second}: 1`])
    expect(hiddenTexts()).toEqual([`${first}: 1`])
    await userEvent.click(screen.getByRole('button'))
    await userEvent.type(screen.getByLabelText(`Note of ${first}`), 'No sugar')
    expect(mounts).toEqual([first, second])

    await act(() => client.prompt('Three of the first one'))
    expect(client.getState().messages.at(-1)).toEqual({
      id: `${first}#2`,
      role: 'flow',
      instanceId: first,
    })
    expect(shownOrders()).toEqual([`${second}: 1`, `${first}: 3`])
    expect(hiddenTexts()).toEqual([`${second}: 1`])
    expect(screen.getByLabelText(`Note of ${first}`)).toHaveProperty('value', 'No sugar')
    // With message.id as the key, the first would be here twice
    expect(mounts).toEqual([first, second])
  })
})

test('an answer of the README to a question opens its Flow in the place of the one it names', async () => {
  const { client, change } = createFakeClient()
  render(<Question />, { wrapper: inFlowless(client) })
  expect(screen.queryByRole('button')).toBeNull()
  act(() =>
    change({
      clarification: {
        message: 'Shall I open another order?',
        options: [
          {
            label: 'Yes',
            intentId: 'order.place',
            entities: { drink: 'mocha' },
            replaces: 'order-1',
          },
          { label: 'No', text: 'Keep my order' },
          { label: 'Mocha' },
        ],
      },
    }),
  )
  for (const name of ['Yes', 'No', 'Mocha']) {
    // oxlint-disable-next-line no-await-in-loop -- one press after the other
    await userEvent.click(screen.getByRole('button', { name }))
  }
  expect(client.invoke.mock.calls).toEqual([
    ['order.place', { drink: 'mocha' }, { replaces: 'order-1' }],
  ])
  expect(client.prompt.mock.calls).toEqual([['Keep my order'], ['Mocha']])
})
