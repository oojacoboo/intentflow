import { FlowError } from '@intentflow/core'
import { act, render, renderHook, screen } from '@testing-library/react'
import { StrictMode, type ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { FlowClient } from './client.ts'
import { createFakeClient } from './fake-client.test.fixture.ts'
import { createGate } from './gate.test.fixture.ts'
import {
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
import { createClientRegistry } from './registry.ts'

const registry = createClientRegistry({})

function inFlow(client: FlowClient) {
  return ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <IntentFlowProvider client={client} registry={registry} platform="mcp" syncOnMount={false}>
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

  test('the provider, useIntentFlow and FlowProvider say so', () => {
    const reason = 'must be used inside <IntentFlowProvider>'
    expect(() => renderHook(() => useIntentFlow())).toThrow(`useIntentFlow ${reason}`)
    expect(() => render(<FlowProvider instanceId="order-1" />)).toThrow(`<FlowProvider> ${reason}`)
  })
})

test('useIntentFlow follows the state and acts on the client', async () => {
  const { client, receive, requests } = createFakeClient()
  const { result } = renderHook(() => useIntentFlow(), { wrapper: inFlowless(client) })
  expect(result.current).toMatchObject({ flows: [], status: 'idle' })
  act(() => receive({ type: 'flow', snapshot: orderSnapshot() }))
  expect(result.current.flows).toEqual([orderSnapshot()])

  const { prompt, invoke, dismiss, sync } = result.current
  await act(async () => {
    await Promise.all([
      prompt('Hello'),
      invoke('order.track', { orderId: 'A7' }, { displayMode: 'sheet' }),
      dismiss('order-1', 'timeout'),
      sync(),
    ])
  })
  const sent = requests.mock.calls.map(([request]) => request)
  expect(sent.find(({ type }) => type === 'prompt')).toMatchObject({ text: 'Hello' })
  expect(sent.filter(({ type }) => type !== 'prompt')).toMatchObject([
    { type: 'invoke', entities: { orderId: 'A7' }, displayMode: 'sheet' },
    { type: 'dismiss', instanceId: 'order-1', reason: 'timeout' },
    { type: 'sync' },
  ])
})

test('useIntentFlow tells that a prompt is being answered, and stops it', async () => {
  const { client } = createFakeClient([], (request, _receive, signal) =>
    request.type === 'sync'
      ? Promise.resolve()
      : new Promise((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(new Error('Aborted')))
        }),
  )
  const { result } = renderHook(() => useIntentFlow(), { wrapper: inFlowless(client) })
  act(() => void result.current.prompt('Hello'))
  expect(result.current).toMatchObject({ status: 'running', isAnswering: true })
  await act(() => result.current.stop())
  expect(result.current).toMatchObject({ status: 'idle', isAnswering: false, errors: {} })
})

function inFlowless(client: FlowClient) {
  return ({ children }: { children: ReactNode }) => (
    <StrictMode>
      <IntentFlowProvider client={client} registry={registry} syncOnMount={false}>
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
    const { client, receive } = createFakeClient([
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

    act(() =>
      receive({ type: 'flow', snapshot: orderSnapshot({ ...confirmedOrder, revision: 2 }) }),
    )
    expect(result.current).toMatchObject({ status: 'done', output: { orderId: 'A7' }, events: [] })
  })

  test('is the same object until this Flow changes', () => {
    const { client, receive } = createFakeClient([orderSnapshot()])
    const { result } = renderHook(() => useFlowState(), { wrapper: inFlow(client) })
    const before = result.current
    act(() => receive({ type: 'flow', snapshot: orderSnapshot({ instanceId: 'order-2' }) }))
    expect(result.current).toBe(before)
  })

  test('is pending until the server has answered', async () => {
    const answer = createGate()
    const { client } = createFakeClient([orderSnapshot()], () => answer.opened)
    const { result } = renderHook(
      () => ({ state: useFlowState<OrderFlow>(), dispatch: useFlowDispatch<OrderFlow>() }),
      { wrapper: inFlow(client) },
    )
    let sent: Promise<boolean> | undefined
    await act(async () => {
      sent = result.current.dispatch('CONFIRM')
    })
    expect(result.current.state.pending).toBe(true)
    await act(async () => answer.open())
    expect(result.current.state.pending).toBe(false)
    expect(await sent).toBe(false)
  })
})

test('useFlowDispatch sends events of this instance and stays the same function', async () => {
  const { client, receive, requests } = createFakeClient([orderSnapshot()])
  const { result } = renderHook(() => useFlowDispatch<OrderFlow>(), { wrapper: inFlow(client) })
  const dispatch = result.current
  await act(async () => {
    await dispatch({ type: 'SELECT_PAYMENT', id: 'cash' })
    receive({ type: 'flow', snapshot: orderSnapshot({ ...processingOrder, revision: 2 }) })
  })
  expect(requests.mock.calls[0]?.[0]).toMatchObject({
    type: 'event',
    instanceId: 'order-1',
    event: { type: 'SELECT_PAYMENT', id: 'cash' },
  })
  expect(result.current).toBe(dispatch)
})

test('useFlowError shows the error until the next snapshot', () => {
  const { client, receive } = createFakeClient([orderSnapshot()])
  const { result } = renderHook(() => useFlowError(), { wrapper: inFlow(client) })
  expect(result.current).toBeUndefined()
  const error = new FlowError('MUTATION_FAILED', 'Declined', { instanceId: 'order-1' }).toPayload()
  act(() => receive({ type: 'error', error }))
  expect(result.current).toEqual(error)
  act(() => receive({ type: 'flow', snapshot: orderSnapshot({ revision: 2 }) }))
  expect(result.current).toBeUndefined()
})

describe('useFlow', () => {
  test('describes the instance, and dismisses it', async () => {
    const { client, requests } = createFakeClient([orderSnapshot({ displayMode: 'modal' })])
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
    expect(requests.mock.calls.map(([request]) => request)).toMatchObject([
      { type: 'dismiss', instanceId: 'order-1' },
    ])
  })

  test('starts the follow-up with its entities', async () => {
    const { client, requests } = createFakeClient([orderSnapshot(confirmedOrder)])
    const { result } = renderHook(() => useFlow(), { wrapper: inFlow(client) })
    await act(async () => result.current.invokeFollowUp())
    expect(requests.mock.calls[0]?.[0]).toMatchObject({
      type: 'invoke',
      intentId: 'order.track',
      entities: { orderId: 'A7' },
    })
  })
})

test('useRenderContext tells where the Flow is rendered', () => {
  const { client } = createFakeClient([orderSnapshot({ displayMode: 'sheet' })])
  const { result } = renderHook(() => useRenderContext(), { wrapper: inFlow(client) })
  expect(result.current).toEqual({ platform: 'mcp', displayMode: 'sheet', interactive: true })
})

const Drink = () => <p>{useFlowProps<OrderFlow>().drink}</p>

test('a Flow that is dismissed takes its components with it', () => {
  const { client, receive } = createFakeClient([orderSnapshot()])
  const Wrapper = inFlow(client)
  render(
    <Wrapper>
      <Drink />
    </Wrapper>,
  )
  expect(screen.getByText('Latte')).toBeDefined()
  act(() =>
    receive({ type: 'flow', snapshot: orderSnapshot({ revision: 2, status: 'dismissed' }) }),
  )
  expect(screen.queryByText('Latte')).toBeNull()
})
