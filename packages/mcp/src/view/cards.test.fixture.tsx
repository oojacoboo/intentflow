import type { FlowDefinition } from '@intentflow/core'
import {
  createClientRegistry,
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
  useRenderContext,
} from '@intentflow/react'
import type { CallToolResult } from '@modelcontextprotocol/client'
import { within } from '@testing-library/react'
import { vi } from 'vitest'
import {
  ada,
  createCoffeeShop,
  menuFlow,
  orderFlow,
  trackFlow,
  viewHtml,
} from '../coffee.test.fixture.ts'
import { call, connectHttp, sessionFromToken, snapshotOf } from '../connect.test.fixture.ts'
import { createMcpServer, type McpServerOptions } from '../index.ts'
import { mountFlowView, type FlowView, type FlowViewOptions } from '../view.ts'
import { createHost, stubResizeObserver, type HostOptions } from './host.test.fixture.ts'

function Order() {
  const { drinks, quantity, price } = useFlowProps<typeof orderFlow>()
  const { matches, can, context } = useFlowState<typeof orderFlow>()
  const dispatch = useFlowDispatch<typeof orderFlow>()
  const { followUp, invokeFollowUp, dismiss } = useFlow()
  const { prompt, invoke } = useIntentFlow()
  const orderAnother = () => void invoke('order.place', { drink: 'mocha' })
  const { platform } = useRenderContext()
  const error = useFlowError()
  if (matches('placed')) {
    return (
      <>
        <h2>Order {context.orderId}</h2>
        <button onClick={() => void dismiss()}>Close</button>
        <button onClick={() => void invokeFollowUp()}>{followUp?.label}</button>
        <button onClick={orderAnother}>Order Another</button>
      </>
    )
  }
  return (
    <section aria-label={`Order on ${platform}`}>
      <p>
        {quantity} x {drinks.join(', ')} for {price}
      </p>
      {context.note && <p>Note: {context.note}</p>}
      {matches('paying') && <p>Paying</p>}
      {error && <p role="alert">{error.message}</p>}
      <button onClick={() => void dispatch('ADD_ITEM')}>Add Item</button>
      <button onClick={() => void dispatch({ type: 'SET_NOTE', note: `${context.note ?? ''}!` })}>
        Note
      </button>
      <button onClick={() => void dispatch({ type: 'SET_QUANTITY', quantity: quantity + 1 })}>
        More
      </button>
      <button disabled={!can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Confirm
      </button>
      <button onClick={() => void dismiss()}>Close</button>
      <button onClick={() => void prompt('What is a mocha?')}>Ask</button>
      <button onClick={orderAnother}>Order Another</button>
    </section>
  )
}

function Menu() {
  const { drinks } = useFlowProps<typeof menuFlow>()
  const dispatch = useFlowDispatch<typeof menuFlow>()
  return drinks.map((drink) => (
    <button key={drink} onClick={() => void dispatch({ type: 'SELECT', drink })}>
      Take {drink}
    </button>
  ))
}

function Track() {
  const dispatch = useFlowDispatch<typeof trackFlow>()
  return (
    <>
      <p>Your order is {useFlowProps<typeof trackFlow>().progress}</p>
      <button onClick={() => void dispatch('REFRESH')}>Refresh</button>
    </>
  )
}

export const flows: FlowDefinition[] = [orderFlow, menuFlow, trackFlow]
export const registry = createClientRegistry({
  'order.place': Order,
  'menu.browse': Menu,
  'order.track': Track,
})

const views = new Set<FlowView>()

/** Makes the page of a host. Call it before each test, and `removeCards` after */
export function preparePage(): void {
  stubResizeObserver()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  localStorage.clear()
}

export function removeCards(): void {
  for (const view of views) view.unmount()
  views.clear()
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('style')
  document.body.removeAttribute('style')
  vi.unstubAllGlobals()
  vi.useRealTimers()
}

export type DrawOptions = Omit<HostOptions, 'client'> & Partial<FlowViewOptions>

/** A conversation in a host, with an MCP server of a coffee shop */
export async function startConversation(options: Partial<McpServerOptions> = {}) {
  const shop = createCoffeeShop()
  const mcp = createMcpServer({
    registry: shop.registry,
    name: 'shop',
    version: '1.0.0',
    resolveSession: sessionFromToken,
    view: { html: viewHtml },
    onError: () => {},
    ...options,
  })
  const client = await connectHttp(mcp, { session: ada })

  /** Draws the view of a tool result, as the host does for each call and each time it comes into sight again */
  async function draw(
    result: CallToolResult,
    { context, takesModelContext, viewState, keptState, ...view }: DrawOptions = {},
  ) {
    const host = await createHost({ client, context, takesModelContext, viewState, keptState })
    const element = document.createElement('div')
    document.body.append(element)
    const mounted = mountFlowView({ flows, registry, element, transport: host.transport, ...view })
    views.add(mounted)
    await host.show(result)
    return {
      host,
      element,
      result,
      /** Of the Flow that the call opened, if it did */
      instanceId: snapshotOf(result)?.instanceId ?? '',
      ui: within(element),
      press: async (name: string) => (await within(element).findByRole('button', { name })).click(),
      /** The host takes the view off the page, for example because it is out of sight */
      remove() {
        mounted.unmount()
        views.delete(mounted)
        element.remove()
      },
    }
  }

  /** The model opens a Flow. Each has a later time than the one before */
  async function open(tool = 'order_place', input: Record<string, unknown> = {}, _meta?: object) {
    await new Promise((resolve) => {
      setTimeout(resolve, 3)
    })
    const defaults = tool === 'order_place' ? { drink: 'latte', quantity: 2 } : {}
    return call(client, tool, { ...defaults, ...input }, { ..._meta })
  }

  return {
    ...shop,
    client,
    draw,
    open,
    /** The model sends an event in an order of its own */
    send: (event: string) =>
      call(client, 'flow_send_event', {
        tool: 'order_place',
        input: { drink: 'latte' },
        events: [{ event }],
      }),
    /** The model opens a Flow, and the host draws it */
    show: async (tool?: string, input?: Record<string, unknown>, view?: DrawOptions) =>
      draw(await open(tool, input), view),
  }
}

export type Card = Awaited<ReturnType<Awaited<ReturnType<typeof startConversation>>['draw']>>

/** Longer than a view waits before it keeps or tells something */
export const aMoment = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 700)
  })
