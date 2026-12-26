import type { FlowSnapshot } from '@intentflow/core'
import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { lazy, StrictMode, type ComponentType } from 'react'
import { beforeEach, describe, expect, test, vi, type MockInstance } from 'vitest'
import type { FlowFallbacks, FlowPlatform } from './context.ts'
import { createFakeClient } from './fake-client.test.fixture.ts'
import { FlowErrorBoundary } from './flow-error-boundary.tsx'
import { FlowRenderer } from './flow-renderer.tsx'
import { createGate } from './gate.test.fixture.ts'
import { useFlow, useFlowProps, useFlowState } from './hooks.ts'
import {
  confirmedOrder,
  orderSnapshot,
  processingOrder,
  type OrderFlow,
} from './order-flow.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry, type ClientRegistry, type FlowComponent } from './registry.ts'

function renderFlow(
  component?: FlowComponent,
  {
    snapshot = orderSnapshot(),
    ...providerProps
  }: {
    snapshot?: FlowSnapshot
    platform?: FlowPlatform
    fallbacks?: FlowFallbacks
    registry?: ClientRegistry
  } = {},
) {
  const connected = createFakeClient([snapshot])
  render(
    <StrictMode>
      <IntentFlowProvider
        client={connected.client}
        registry={createClientRegistry(component ? { 'order.place': component } : {})}
        syncOnMount={false}
        {...providerProps}
      >
        <FlowRenderer instanceId={snapshot.instanceId} />
      </IntentFlowProvider>
    </StrictMode>,
  )
  return connected
}

const Drink = () => <p>{useFlowProps<OrderFlow>().drink}</p>
const FinishedOrder = () => {
  const { value } = useFlowState()
  if (value === 'processing') throw new Error('no such state')
  return <p>{String(value)}</p>
}
const Loading = () => <p>Loading {useFlow().title}</p>
const Unknown = () => <p>No {useFlow().intentId}</p>

let logged: MockInstance<typeof console.error>
beforeEach(() => {
  // React logs every error that a boundary catches
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})

test('renders the registered component inside its Flow', () => {
  renderFlow(Drink)
  expect(screen.getByText('Latte')).toBeDefined()
})

describe('a component that throws', () => {
  let isBroken = true
  const Fragile = () => {
    if (isBroken) throw new Error('no such drink')
    return <Drink />
  }
  beforeEach(() => {
    isBroken = true
  })

  test('is replaced by a notice, and rendered again on request', async () => {
    renderFlow(Fragile)
    expect(screen.getByRole('alert').textContent).toContain('Place Order could not be shown.')
    isBroken = false
    await userEvent.click(screen.getByRole('button', { name: 'Try Again' }))
    expect(screen.getByText('Latte')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('is rendered again when the server sends a newer state', () => {
    const { receive } = renderFlow(FinishedOrder, {
      snapshot: orderSnapshot({ ...processingOrder }),
    })
    expect(screen.getByRole('alert')).toBeDefined()
    act(() =>
      receive({ type: 'flow', snapshot: orderSnapshot({ ...confirmedOrder, revision: 9 }) }),
    )
    expect(screen.getByText('confirmed')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('can be dismissed from the notice', async () => {
    const { requests } = renderFlow(Fragile)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(requests.mock.calls[0]?.[0]).toMatchObject({ type: 'dismiss', instanceId: 'order-1' })
  })

  test("is replaced by the application's own fallback", async () => {
    renderFlow(Fragile, {
      fallbacks: {
        error: ({ error, retry }) => (
          <button type="button" onClick={retry}>
            {(error as Error).message}
          </button>
        ),
      },
    })
    isBroken = false
    await userEvent.click(screen.getByRole('button', { name: 'no such drink' }))
    expect(screen.getByText('Latte')).toBeDefined()
  })
})

describe('a lazy component', () => {
  test('shows the loading fallback until it is there', async () => {
    const imported = createGate()
    const load = async () => {
      await imported.opened
      return { default: Drink }
    }
    renderFlow(lazy(load), { fallbacks: { loading: Loading } })
    expect(screen.getByText('Loading Place Order')).toBeDefined()
    await act(async () => imported.open())
    expect(screen.getByText('Latte')).toBeDefined()
  })

  test('is imported again after the import failed', async () => {
    const load = vi
      .fn<() => Promise<{ default: ComponentType }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockResolvedValue({ default: Drink })
    renderFlow(lazy(load))
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Try Again' }))
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Try Again' }))
    expect(await screen.findByText('Latte')).toBeDefined()
    expect(load).toHaveBeenCalledTimes(3)
  })
})

describe('an intent without a component', () => {
  let warn: MockInstance<typeof console.warn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  test('shows its title and a way out', async () => {
    const { requests } = renderFlow()
    expect(screen.getByRole('alert').textContent).toContain('Place Order cannot be shown here.')
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(requests.mock.calls[0]?.[0]).toMatchObject({ type: 'dismiss' })
    expect(logged).not.toHaveBeenCalled()
  })

  test('has no way out when the Flow is not dismissable', () => {
    renderFlow(undefined, { snapshot: orderSnapshot({ dismissable: false }) })
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('renders no HTML element on a native platform', () => {
    renderFlow(undefined, { platform: 'native' })
    expect(document.body.textContent).toBe('')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pass "fallbacks"'))
  })

  test.each<[FlowPlatform, FlowFallbacks]>([
    ['web', {}],
    ['native', {}],
    ['web', { unknown: Unknown }],
  ])('tells the developer which ones there are, on %s with %j', (platform, fallbacks) => {
    renderFlow(undefined, {
      platform,
      fallbacks,
      registry: createClientRegistry({ 'order.plcae': Drink, 'menu.browse': Drink }),
    })
    expect(warn).toHaveBeenCalledWith(
      '[intentflow] The client registry has no component for "order.place", only for: "order.plcae", "menu.browse"',
    )
  })

  test('says nothing when there is a component', () => {
    renderFlow(Drink)
    expect(warn).not.toHaveBeenCalled()
  })

  test("shows the application's own fallback", () => {
    renderFlow(undefined, { platform: 'native', fallbacks: { unknown: Unknown } })
    expect(screen.getByText('No order.place')).toBeDefined()
  })
})

test('an instance that is not live renders nothing', () => {
  const { client } = createFakeClient()
  render(
    <IntentFlowProvider client={client} registry={createClientRegistry({})} syncOnMount={false}>
      <FlowRenderer instanceId="gone-1" />
    </IntentFlowProvider>,
  )
  expect(document.body.textContent).toBe('')
})

test('an error boundary starts afresh with another key, and reports the error', () => {
  const onError = vi.fn<(error: unknown) => void>()
  const failure = new Error('broken')
  const Broken = () => {
    throw failure
  }
  const guarded = (resetKey: string, isBroken: boolean) => (
    <FlowErrorBoundary resetKey={resetKey} onError={onError} fallback={() => <p>Failed</p>}>
      {isBroken ? <Broken /> : <p>Fine</p>}
    </FlowErrorBoundary>
  )
  const { rerender } = render(guarded('a', true))
  rerender(guarded('a', false))
  expect(screen.getByText('Failed')).toBeDefined()
  rerender(guarded('b', false))
  expect(screen.getByText('Fine')).toBeDefined()
  expect(onError.mock.calls[0]?.[0]).toBe(failure)
})
