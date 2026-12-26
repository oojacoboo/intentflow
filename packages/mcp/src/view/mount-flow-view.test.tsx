// @vitest-environment jsdom
import { FlowError } from '@intentflow/core'
import {
  createClientRegistry,
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
  useRenderContext,
  type FlowHostContainerProps,
} from '@intentflow/react'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import { screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  ada,
  createCoffeeShop,
  createGate,
  viewHtml,
  type menuFlow,
  type orderFlow,
  type trackFlow,
} from '../coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  sessionFromToken,
  snapshotOf,
  viewTokensOf,
} from '../connect.test.fixture.ts'
import { createMcpServer } from '../index.ts'
import { mountFlowView, type FlowView } from '../view.ts'
import { createHost, stubResizeObserver } from './host.test.fixture.ts'

function Order() {
  const { drinks, quantity } = useFlowProps<typeof orderFlow>()
  const { matches, context } = useFlowState<typeof orderFlow>()
  const dispatch = useFlowDispatch<typeof orderFlow>()
  const { followUp, invokeFollowUp, dismiss } = useFlow()
  const { prompt } = useIntentFlow()
  const { platform } = useRenderContext()
  const error = useFlowError()
  if (matches('placed')) {
    return (
      <>
        <h2>Order {context.orderId}</h2>
        <button onClick={() => void dismiss()}>Close</button>
        <button onClick={() => void invokeFollowUp()}>{followUp?.label}</button>
      </>
    )
  }
  return (
    <section aria-label={`Order on ${platform}`}>
      <p>
        {quantity} x {drinks.join(', ')}
      </p>
      {error && <p role="alert">{error.message}</p>}
      <button onClick={() => void dispatch('ADD_ITEM')}>Add Item</button>
      <button onClick={() => void dispatch({ type: 'SET_QUANTITY', quantity: quantity + 1 })}>
        More
      </button>
      <button onClick={() => void dispatch('CONFIRM')}>Confirm</button>
      <button onClick={() => void dismiss()}>Close</button>
      <button onClick={() => void prompt('What is a mocha?')}>Ask</button>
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
  return <p>Your order is {useFlowProps<typeof trackFlow>().progress}</p>
}

const registry = createClientRegistry({
  'order.place': Order,
  'menu.browse': Menu,
  'order.track': Track,
})

let view: FlowView | undefined

beforeEach(() => {
  stubResizeObserver()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  document.body.innerHTML = '<div id="root"></div>'
})

afterEach(() => {
  view?.unmount()
  view = undefined
  document.documentElement.removeAttribute('style')
  document.body.removeAttribute('style')
  vi.unstubAllGlobals()
})

/** Opens a Flow with a tool call and shows its result, as a host does */
async function openView(
  options: {
    result?: (opened: CallToolResult) => CallToolResult
    context?: McpUiHostContext
    container?: (props: FlowHostContainerProps) => ReactNode
    now?: () => number
  } = {},
) {
  const shop = createCoffeeShop({ now: options.now })
  const mcp = createMcpServer({
    flows: shop.flows,
    name: 'shop',
    version: '1.0.0',
    resolveSession: sessionFromToken,
    view: { html: viewHtml },
    confirm: 'trust-host',
  })
  const client = await connectHttp(mcp, { session: ada })
  const opened = await call(client, 'order_place', { drink: 'latte', quantity: 2 })
  const modelContext: string[] = []
  const host = await createHost({ client, context: options.context, modelContext })
  view = mountFlowView({
    registry,
    container: options.container,
    transport: host.transport,
  })
  await host.show(options.result?.(opened) ?? opened)
  return { ...shop, client, host, opened, modelContext, user: userEvent.setup() }
}

/** The user comes back to the page */
function returnToPage(): void {
  document.dispatchEvent(new Event('visibilitychange'))
}

test('shows the Flow of the tool result and applies what the user does', async () => {
  const { user, charges, modelContext } = await openView()
  expect(await screen.findByRole('region', { name: 'Order on mcp' })).toBeTruthy()
  expect(screen.getByText('2 x <b>latte</b>')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(await screen.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
  expect(charges).toHaveLength(1)
  // The model learns of it without being asked
  await waitFor(() => expect(modelContext.at(-1)).toContain('Status: finished'))
  expect(modelContext.join()).not.toContain('viewTokens')

  await user.click(screen.getByRole('button', { name: 'Track It' }))
  expect(await screen.findByText('Your order is brewing')).toBeTruthy()
})

test('shows a child Flow, and what its end did to the parent', async () => {
  const { user } = await openView()
  await user.click(await screen.findByRole('button', { name: 'Add Item' }))
  await user.click(await screen.findByRole('button', { name: 'Take mocha' }))
  expect(await screen.findByText('2 x <b>latte</b>, mocha')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Take mocha' })).toBeNull()
})

test('shows why something failed, and lets the user try again', async () => {
  const { user, failures, charges } = await openView()
  failures.push(new FlowError('MUTATION_FAILED', 'Your card was declined'))
  await user.click(await screen.findByRole('button', { name: 'Confirm' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Your card was declined')
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  expect(await screen.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
  expect(charges).toHaveLength(1)
})

test('a click counts for the order that the view shows, not for what the model made of it', async () => {
  const { client, opened, charges, user } = await openView()
  // After this click the view has also finished asking how the order stands
  await user.click(await screen.findByRole('button', { name: 'More' }))
  await screen.findByText('3 x <b>latte</b>')
  const { instanceId } = snapshotOf(opened)
  const more = { instanceId, event: 'SET_QUANTITY', payload: { quantity: 9 } }
  await call(client, 'flow_send_event', more)
  expect(screen.getByText('3 x <b>latte</b>')).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  await screen.findByText('9 x <b>latte</b>')
  expect((await screen.findByRole('alert')).textContent).toBe(
    'This changed in the meantime. Please check it and try again.',
  )
  expect(charges).toEqual([])

  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  await screen.findByRole('heading', { name: /^Order / })
  expect(charges).toHaveLength(1)
})

test('two clicks right after each other both count', async () => {
  const { client, opened, charges } = await openView()
  await screen.findByText('2 x <b>latte</b>')
  screen.getByRole('button', { name: 'More' }).click()
  screen.getByRole('button', { name: 'Confirm' }).click()
  await screen.findByRole('heading', { name: /^Order / })
  expect(charges).toHaveLength(1)
  const { instanceId } = snapshotOf(opened)
  const ordered = snapshotOf(await call(client, 'flow_get', { instanceId }))
  expect(ordered.props).toMatchObject({ quantity: 3 })
})

test('pays once when the answer to a click is lost', async () => {
  const { user, client, charges } = await openView()
  const confirm = await screen.findByRole('button', { name: 'Confirm' })
  const request = client.request.bind(client)
  const lost: unknown[] = []
  vi.spyOn(client, 'request').mockImplementation(async (...input: Parameters<typeof request>) => {
    const answer = await request(...input)
    if (lost.length === 0 && charges.length > 0) {
      lost.push(answer)
      throw new Error('socket hang up')
    }
    return answer
  })
  await user.click(confirm)
  expect(await screen.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
  expect(lost).toHaveLength(1)
  expect(charges).toHaveLength(1)
})

test('takes a Flow away that was closed, here or elsewhere', async () => {
  const { user, client, opened } = await openView()
  await screen.findByRole('button', { name: 'Confirm' })
  const instanceId = snapshotOf(opened).instanceId
  await call(client, 'flow_ui_event', {
    viewTokens: Object.values(viewTokensOf(opened)),
    message: { type: 'dismiss', eventId: 'elsewhere', instanceId },
  })
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy()
  returnToPage()
  expect((await screen.findByRole('status')).textContent).toBe('This has ended.')

  view?.unmount()
  document.body.innerHTML = '<div id="root"></div>'
  await openView()
  await user.click(await screen.findByRole('button', { name: 'Close' }))
  expect((await screen.findByRole('status')).textContent).toBe('This has ended.')
})

test('keeps the receipt of a finished Flow that the server has forgotten, until the user closes it', async () => {
  const clock = { time: Date.now() }
  const { user } = await openView({ now: () => clock.time })
  await user.click(await screen.findByRole('button', { name: 'Confirm' }))
  await screen.findByRole('heading', { name: 'Order A1' })
  await user.click(screen.getByRole('button', { name: 'Track It' }))
  await screen.findByText('Your order is brewing')

  clock.time += 31 * 60 * 1000
  returnToPage()
  // The one that was still open is gone
  await waitFor(() => expect(screen.queryByText('Your order is brewing')).toBeNull())
  expect(screen.getByRole('heading', { name: 'Order A1' })).toBeTruthy()

  await user.click(screen.getByRole('button', { name: 'Close' }))
  expect((await screen.findByRole('status')).textContent).toBe('This has ended.')
  expect(screen.queryByRole('alert')).toBeNull()
  returnToPage()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.queryByRole('heading', { name: 'Order A1' })).toBeNull()
})

test('takes a press on the order while the choice from its menu is still on its way', async () => {
  const { user, client } = await openView()
  await user.click(await screen.findByRole('button', { name: 'Add Item' }))
  const menu = await screen.findByRole('button', { name: 'Take mocha' })
  const isOnItsWay = createGate()
  const request = client.request.bind(client)
  vi.spyOn(client, 'request').mockImplementationOnce(async (...given: unknown[]) => {
    await isOnItsWay.opened
    return Reflect.apply(request, undefined, given)
  })
  await user.click(menu)
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
  isOnItsWay.open()
  await screen.findByRole('heading', { name: 'Order A1' })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('proves only what each request is about, however many Flows it has shown', async () => {
  const { user, client, opened } = await openView()
  const request = vi.spyOn(client, 'request')
  const tokensSent = () =>
    request.mock.calls.flatMap(([{ params }]) => {
      const { arguments: input } = (params ?? {}) as {
        arguments?: { viewTokens: string[]; message: { type: string } }
      }
      return input ? [[input.message.type, input.viewTokens.length]] : []
    })
  for (const _ of [1, 2, 3]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, as a user does it
    await user.click(await screen.findByRole('button', { name: 'Add Item' }))
    // oxlint-disable-next-line no-await-in-loop
    await user.click(await screen.findByRole('button', { name: 'Take mocha' }))
    // The order offers the same button while the menu is open, so wait until the choice has been taken
    // oxlint-disable-next-line no-await-in-loop
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Take mocha' })).toBeNull())
  }
  await screen.findByText('2 x <b>latte</b>, mocha, mocha, mocha')
  returnToPage()
  await waitFor(() => expect(tokensSent().at(-1)).toEqual(['sync', 1]))
  expect(tokensSent().filter(([type]) => type === 'event')).toEqual(
    Array.from({ length: 6 }, () => ['event', 1]),
  )
  expect(Object.keys(viewTokensOf(opened))).toHaveLength(1)
})

test('shows how the Flow stands now when a conversation is opened again', async () => {
  const { client, opened } = await openView()
  await screen.findByRole('button', { name: 'Confirm' })
  await call(client, 'flow_send_event', {
    instanceId: snapshotOf(opened).instanceId,
    event: 'CONFIRM',
  })
  view?.unmount()
  document.body.innerHTML = '<div id="root"></div>'

  const again = await createHost({ client })
  view = mountFlowView({ registry, transport: again.transport })
  await again.show(opened)
  expect(await screen.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
})

test('says what a host without the tokens cannot do', async () => {
  const { user, charges } = await openView({ result: ({ _meta, ...opened }) => opened })
  await user.click(await screen.findByRole('button', { name: 'Confirm' }))
  expect((await screen.findByRole('alert')).textContent).toBe(
    'This can only be used from the Flow itself.',
  )
  expect(charges).toEqual([])
})

test('hands a prompt to the conversation of the host', async () => {
  const { user, host } = await openView()
  await user.click(await screen.findByRole('button', { name: 'Ask' }))
  await waitFor(() =>
    expect(host.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What is a mocha?' }] },
    ]),
  )

  host.refuseMessages()
  await user.click(screen.getByRole('button', { name: 'Ask' }))
  expect((await screen.findByRole('alert')).textContent).toBe('The message was not sent.')
})

test('presents Flows in the container it was given', async () => {
  await openView({
    container: ({ displayMode, accessibilityLabel, children }) => (
      <article aria-label={`${accessibilityLabel}, ${displayMode}`}>{children}</article>
    ),
  })
  expect(await screen.findByRole('article', { name: 'Place Order, inline' })).toBeTruthy()
})

test('shows the message of a tool error, and a cancelled call', async () => {
  const { host } = await openView({
    result: () => ({
      isError: true,
      content: [{ type: 'text', text: '**Decaf is sold out**' }],
      structuredContent: {
        code: 'HYDRATION_FAILED',
        message: 'Decaf is sold out',
        category: 'user',
      },
    }),
  })
  expect(await screen.findByRole('alert')).toBeTruthy()
  await host.bridge.sendToolCancelled({ reason: 'The user stopped it' })
  expect(await screen.findByText('This was cancelled.')).toBeTruthy()
})

test('does not break on a result it cannot read', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  await openView({ result: () => ({ content: [], structuredContent: { version: 99 } }) })
  expect((await screen.findByRole('alert')).textContent).toBe('This could not be shown.')
  expect(report).toHaveBeenCalled()
})

test('looks like its host, also when that changes', async () => {
  const { host } = await openView({
    context: {
      theme: 'dark',
      styles: { variables: { '--color-text-primary': 'rgb(1, 2, 3)' } as never },
      containerDimensions: { maxHeight: 600, width: 400 },
      safeAreaInsets: { top: 1, right: 2, bottom: 3, left: 4 },
    },
  })
  await screen.findByRole('button', { name: 'Confirm' })
  const { documentElement: page, body } = document
  expect(page.dataset.theme).toBe('dark')
  expect(page.style.getPropertyValue('--color-text-primary')).toBe('rgb(1, 2, 3)')
  expect(page.style).toMatchObject({ maxHeight: '600px', width: '100vw', height: '' })
  expect(body.style.padding).toBe('1px 2px 3px 4px')

  host.bridge.setHostContext({ theme: 'light', containerDimensions: { height: 500 } })
  await waitFor(() => expect(page.dataset.theme).toBe('light'))
  expect(page.style).toMatchObject({ maxHeight: '', width: '', height: '100vh' })
})

test('leaves the page when the host closes the view', async () => {
  const { host } = await openView()
  await screen.findByRole('button', { name: 'Confirm' })
  await host.bridge.teardownResource({})
  await waitFor(() => expect(document.getElementById('root')?.childElementCount).toBe(0))
})
