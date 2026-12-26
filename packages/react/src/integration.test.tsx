import {
  createFlowServer,
  createLocalAgent,
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
} from '@intentflow/server'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { StrictMode, useState } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { createAgUiClient } from './agui-client.ts'
import type { FlowClient } from './client.ts'
import { FlowHost, type FlowHostContainerProps } from './flow-host.tsx'
import { createGate } from './gate.test.fixture.ts'
import {
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from './hooks.ts'
import {
  latte,
  menuFlow,
  orderFlow,
  trackFlow,
  type MenuFlow,
  type OrderFlow,
  type TrackFlow,
} from './order-flow.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'

function Order() {
  const { drink, paymentMethods } = useFlowProps<OrderFlow>()
  const { context, matches, can, pending, hasTag } = useFlowState<OrderFlow>()
  const dispatch = useFlowDispatch<OrderFlow>()
  const { followUp, invokeFollowUp } = useFlow()
  const error = useFlowError()

  if (matches('confirmed')) {
    return (
      <>
        <p>Order {context.orderId} is on its way.</p>
        {followUp && <button onClick={() => void invokeFollowUp()}>{followUp.label}</button>}
      </>
    )
  }
  return (
    <>
      <h2>{drink}</h2>
      {paymentMethods.map(({ id, label }) => (
        <label key={id}>
          <input
            type="radio"
            name="payment"
            checked={context.paymentId === id}
            onChange={() => void dispatch({ type: 'SELECT_PAYMENT', id })}
          />
          {label}
        </label>
      ))}
      {hasTag('busy') && <output>Placing your order</output>}
      {error && <p role="alert">{error.message}</p>}
      <button
        disabled={pending || !can('CHANGE_DRINK')}
        onClick={() => void dispatch('CHANGE_DRINK')}
      >
        Change Drink
      </button>
      <button disabled={pending || !can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Confirm
      </button>
    </>
  )
}

function Menu() {
  const { drinks } = useFlowProps<MenuFlow>()
  const { can } = useFlowState<MenuFlow>()
  const dispatch = useFlowDispatch<MenuFlow>()
  return drinks.map((drink) => (
    <button
      key={drink}
      disabled={!can('SELECT')}
      onClick={() => void dispatch({ type: 'SELECT', drink })}
    >
      {drink}
    </button>
  ))
}

function Track() {
  const { orderId, status } = useFlowProps<TrackFlow>()
  return (
    <p>
      Order {orderId}: {status}
    </p>
  )
}

const components = createClientRegistry({
  'order.place': Order,
  'menu.browse': Menu,
  'order.track': Track,
})

function Chat() {
  const { messages, errors, prompt } = useIntentFlow()
  const [text, setText] = useState('')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setText('')
        void prompt(text)
      }}
    >
      {messages.map((message) => message.role !== 'flow' && <p key={message.id}>{message.text}</p>)}
      {errors[''] && <p role="alert">{errors[''].message}</p>}
      <input aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
      <button>Send</button>
    </form>
  )
}

function Container({
  accessibilityLabel,
  displayMode,
  onDismiss,
  children,
}: FlowHostContainerProps) {
  return (
    <section aria-label={accessibilityLabel} data-display-mode={displayMode}>
      {children}
      <button onClick={() => void onDismiss()}>Close</button>
    </section>
  )
}

const threadId = 'thread-1'
const session = { userId: 'ada' }

/** A café whose Flow server runs in the same process, as in the demo without a backend */
function openCafe() {
  let ids = 0
  const placed: { paymentId: string | null }[] = []
  const cafe = {
    placed,
    /** What went wrong on the server */
    faults: [] as unknown[],
    /** Runs before an order is placed; it may wait or throw */
    pay: async (): Promise<void> => {},
    /** Every run waits for it before the server reads it */
    connected: Promise.resolve(),
  }
  const flows = createFlowServer({
    generateId: () => `instance-${(ids += 1)}`,
    now: () => Date.parse('2026-01-01T09:00:00Z'),
    onError: (error) => cafe.faults.push(error),
    registry: createRegistry({
      name: 'cafe',
      version: '1.0.0',
      flows: [
        {
          flow: orderFlow,
          intent: defineIntent({
            flow: orderFlow,
            examples: ['Order a latte'],
            keywords: ['order'],
          }),
          hydrator: defineHydrator({ flow: orderFlow, hydrate: () => latte }),
          handlers: defineEventHandlers({
            flow: orderFlow,
            handlers: {
              async CONFIRM({ context }) {
                await cafe.pay()
                placed.push({ paymentId: context.paymentId })
                return { event: { type: 'SUCCESS', orderId: `A${placed.length}` } }
              },
              'done.selected': ({ event }) => ({ props: { drink: event.output.drink } }),
            },
          }),
        },
        {
          flow: menuFlow,
          intent: defineIntent({ flow: menuFlow, examples: ['Show me the menu'] }),
          hydrator: defineHydrator({
            flow: menuFlow,
            hydrate: () => ({ drinks: ['Mocha', 'Espresso'] }),
          }),
        },
        {
          flow: trackFlow,
          intent: defineIntent({ flow: trackFlow, examples: ['Where is my order?'] }),
          hydrator: defineHydrator({
            flow: trackFlow,
            hydrate: ({ entities: { orderId } }) => ({ orderId, status: 'brewing' }),
          }),
        },
      ],
    }),
  })
  /** Opens the application anew: another page, with nothing but the threadId of the one before */
  const visit = ({ predicts }: { predicts: boolean }): FlowClient => {
    cleanup()
    const agent = createLocalAgent(flows, {
      session: async () => {
        await cafe.connected
        return session
      },
    })
    const client = createAgUiClient({
      agent,
      threadId,
      flows: predicts ? [orderFlow, menuFlow, trackFlow] : undefined,
    })
    render(
      <StrictMode>
        <IntentFlowProvider client={client} registry={components}>
          <Chat />
          <FlowHost container={Container} />
        </IntentFlowProvider>
      </StrictMode>,
    )
    return client
  }
  return { cafe, flows, visit }
}

const user = userEvent.setup()
const press = (name: string) => user.click(screen.getByRole('button', { name }))
const say = (text: string) => user.type(screen.getByLabelText('Message'), `${text}{Enter}`)
const flowNamed = (name: string) => screen.queryByRole('region', { name })
const isSettled = (client: FlowClient) =>
  waitFor(() => expect(client.getState()).toMatchObject({ status: 'idle', pending: {} }))

async function order(client: FlowClient) {
  await say('Order a latte')
  await screen.findByRole('heading', { name: 'Latte' })
  await isSettled(client)
}

describe.each([
  ['without prediction', false],
  ['with prediction', true],
])('%s', (_, predicts) => {
  test('an order goes from the prompt to its follow-up', async () => {
    const { cafe, visit } = openCafe()
    const client = visit({ predicts })
    expect(screen.queryAllByRole('region')).toEqual([])
    await order(client)
    expect(screen.getByText('Order a latte')).toBeDefined()
    expect(screen.getByRole('radio', { name: 'Visa', checked: true })).toBeDefined()

    await user.click(screen.getByRole('radio', { name: 'Cash' }))
    await screen.findByRole('radio', { name: 'Cash', checked: true })
    await isSettled(client)

    const payment = createGate()
    cafe.pay = () => payment.opened
    await press('Confirm')
    expect((await screen.findByRole('status')).textContent).toBe('Placing your order')
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', true)
    payment.open()
    await screen.findByText('Order A1 is on its way.')
    expect(cafe.placed).toEqual([{ paymentId: 'cash' }])
    expect(screen.queryByRole('status')).toBeNull()

    await press('Track Order')
    await screen.findByText('Order A1: brewing')
    expect(
      screen.getAllByRole('region').map((region) => region.getAttribute('aria-label')),
    ).toEqual(['Place Order', 'Track Order'])
    await isSettled(client)
    expect(client.getState().errors).toEqual({})
    expect(cafe.faults).toEqual([])
  })

  test('a payment that fails says so and leaves the order as it was', async () => {
    const { cafe, visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    await user.click(screen.getByRole('radio', { name: 'Cash' }))
    await screen.findByRole('radio', { name: 'Cash', checked: true })
    await isSettled(client)
    const before = client.getState().flows[0]

    cafe.pay = async () => {
      throw new Error('gateway 10.0.0.1 said no')
    }
    await press('Confirm')
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Place Order did not work. Please try again.',
    )
    await isSettled(client)
    const { state, context, events, props } = before!
    expect(client.getState().flows).toMatchObject([{ state, context, events, props }])
    expect(screen.getByRole('radio', { name: 'Cash', checked: true })).toBeDefined()
    expect(screen.queryByRole('status')).toBeNull()

    cafe.pay = async () => {}
    await press('Confirm')
    await screen.findByText('Order A1 is on its way.')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(cafe.placed).toEqual([{ paymentId: 'cash' }])
  })

  test('a child Flow opens from its parent and changes it', async () => {
    const { cafe, visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    await press('Change Drink')
    const menu = await screen.findByRole('region', { name: 'Browse Menu' })
    expect(menu.dataset['displayMode']).toBe('modal')
    await isSettled(client)
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', true)

    await press('Mocha')
    await screen.findByRole('heading', { name: 'Mocha' })
    await isSettled(client)
    expect(flowNamed('Browse Menu')).toBeNull()
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', false)

    await press('Change Drink')
    await user.click(
      within(await screen.findByRole('region', { name: 'Browse Menu' })).getByRole('button', {
        name: 'Close',
      }),
    )
    await waitFor(() => expect(flowNamed('Browse Menu')).toBeNull())
    await isSettled(client)
    expect(screen.getByRole('heading', { name: 'Mocha' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', false)
    expect(client.getState().errors).toEqual({})
    expect(cafe.faults).toEqual([])
  })

  test('a Flow that is closed stays closed', async () => {
    const { visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    await press('Close')
    await waitFor(() => expect(flowNamed('Place Order')).toBeNull())
    await isSettled(client)
    expect(client.getState()).toMatchObject({ flows: [], errors: {} })

    const next = visit({ predicts })
    await isSettled(next)
    expect(next.getState().flows).toEqual([])
  })

  test('another visit to the thread finds the Flows where they were', async () => {
    const { cafe, visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    await user.click(screen.getByRole('radio', { name: 'Cash' }))
    await screen.findByRole('radio', { name: 'Cash', checked: true })
    await press('Change Drink')
    await screen.findByRole('region', { name: 'Browse Menu' })
    await isSettled(client)
    const { flows } = client.getState()

    const next = visit({ predicts })
    expect(screen.queryAllByRole('region')).toEqual([])
    await screen.findByRole('region', { name: 'Browse Menu' })
    expect(next.getState().flows).toEqual(flows)

    await press('Espresso')
    await screen.findByRole('heading', { name: 'Espresso' })
    await isSettled(next)
    await press('Confirm')
    await screen.findByText('Order A1 is on its way.')
    expect(cafe.placed).toEqual([{ paymentId: 'cash' }])
  })

  test('a page opened during a payment shows how it ended', async () => {
    const { cafe, visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    const payment = createGate()
    cafe.pay = () => payment.opened
    await press('Confirm')
    await screen.findByRole('status')

    const next = visit({ predicts })
    await screen.findByRole('status')
    payment.open()
    await screen.findByText('Order A1 is on its way.')
    await isSettled(next)
    expect(cafe.placed).toHaveLength(1)
    expect(next.getState().errors).toEqual({})
  })

  test('the words of the user act on the open Flow, with a failure too', async () => {
    const { cafe, visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    cafe.pay = async () => {
      throw new Error('no')
    }
    await say('confirm')
    await screen.findByRole('alert')
    cafe.pay = async () => {}
    await say('confirm')
    await screen.findByText('Order A1 is on its way.')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('two pages of one thread cannot both pay', async () => {
    const { cafe, flows, visit } = openCafe()
    const client = visit({ predicts })
    await order(client)
    const elsewhere = createAgUiClient({
      agent: createLocalAgent(flows, { session }),
      threadId,
    })
    await elsewhere.sync()
    const { instanceId } = elsewhere.getState().flows[0]!
    expect(await elsewhere.send(instanceId, 'CONFIRM')).toBe(true)

    await press('Confirm')
    await screen.findByText('Order A1 is on its way.')
    await isSettled(client)
    expect(cafe.placed).toHaveLength(1)
    expect(client.getState().errors).toMatchObject({ [instanceId]: { code: 'STATE_CONFLICT' } })
  })
})

/** Orders while each event is held back before the server reads it, and returns what is left at the end */
async function orderOverSlowConnection(predicts: boolean) {
  const { cafe, visit } = openCafe()
  const pay = vi.spyOn(cafe, 'pay')
  const client = visit({ predicts })
  await order(client)

  const selection = createGate()
  cafe.connected = selection.opened
  await user.click(screen.getByRole('radio', { name: 'Cash' }))
  expect(screen.queryByRole('radio', { name: 'Cash', checked: true }) !== null).toBe(predicts)
  selection.open()
  await screen.findByRole('radio', { name: 'Cash', checked: true })
  await isSettled(client)

  const confirmation = createGate()
  cafe.connected = confirmation.opened
  await press('Confirm')
  expect(screen.queryByRole('status') !== null).toBe(predicts)
  expect(pay).not.toHaveBeenCalled()
  confirmation.open()
  await screen.findByText('Order A1 is on its way.')
  await isSettled(client)
  expect(cafe.placed).toEqual([{ paymentId: 'cash' }])

  const { flows, messages: _messages, toolCalls: _toolCalls, ...others } = client.getState()
  return {
    page: document.body.innerHTML,
    // The ids of events are random
    flows: flows.map((flow) => ({ ...flow, ackEventIds: flow.ackEventIds?.length })),
    others,
  }
}

test('prediction shows the result before the server has the event, and the end is the same', async () => {
  const shown = await orderOverSlowConnection(false)
  expect(shown.flows).toMatchObject([{ state: 'confirmed', revision: 4, ackEventIds: 2 }])
  expect(await orderOverSlowConnection(true)).toEqual(shown)
})
