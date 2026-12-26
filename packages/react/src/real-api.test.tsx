import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'
import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import { beforeEach, describe, expect, test } from 'vitest'
import { FlowRenderer } from './flow-renderer.tsx'
import {
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from './hooks.ts'
import type { MenuFlow, TrackFlow } from './order-flow.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'
import { createShop, type PlaceOrderFlow } from './shop.test.fixture.ts'

function PlaceOrder() {
  const { drink, paymentMethods } = useFlowProps<PlaceOrderFlow>()
  const { context, matches, can, output } = useFlowState<PlaceOrderFlow>()
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
  const { followUp, invokeFollowUp } = useFlow()
  const error = useFlowError()
  if (matches('confirmed')) {
    return (
      <section>
        <p>Order {output?.orderId}</p>
        <button type="button" onClick={() => void invokeFollowUp()}>
          {followUp?.label}
        </button>
      </section>
    )
  }
  return (
    <section>
      <h2>{drink}</h2>
      {matches('failed') && <p role="alert">{context.errorMessage}</p>}
      {error && <p role="alert">{error.message}</p>}
      {paymentMethods.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => void dispatch({ type: 'SELECT_PAYMENT', id })}
        >
          {label}
        </button>
      ))}
      <button
        type="button"
        disabled={!can('CHANGE_DRINK')}
        onClick={() => void dispatch('CHANGE_DRINK')}
      >
        Change Drink
      </button>
      <button
        type="button"
        disabled={!can('CONFIRM') && !can('RETRY')}
        onClick={() => void dispatch(can('RETRY') ? 'RETRY' : 'CONFIRM')}
      >
        Place Order
      </button>
    </section>
  )
}

function BrowseMenu() {
  const { drinks } = useFlowProps<MenuFlow>()
  const dispatch = useFlowDispatch<MenuFlow>()
  return drinks.map((drink) => (
    <button key={drink} type="button" onClick={() => void dispatch({ type: 'SELECT', drink })}>
      Take {drink}
    </button>
  ))
}

function TrackOrder() {
  const { orderId, status } = useFlowProps<TrackFlow>()
  return (
    <p>
      {orderId} is {status}
    </p>
  )
}

function Chat() {
  const { flows, messages, errors, prompt } = useIntentFlow()
  return (
    <>
      {messages.map((message) => message.role !== 'flow' && <p key={message.id}>{message.text}</p>)}
      {flows.map(({ instanceId }) => (
        <FlowRenderer key={instanceId} instanceId={instanceId} />
      ))}
      {errors[''] && <p role="alert">{errors[''].message}</p>}
      <form action={(form) => prompt(form.get('message') as string)}>
        <input name="message" aria-label="Message" />
      </form>
    </>
  )
}

const components = createClientRegistry({
  'order.place': PlaceOrder,
  'order.track': TrackOrder,
  'menu.browse': BrowseMenu,
})

/** A page as an application has it: the shop's API behind it, keywords for the words, and a store */
function openPage(shop = createShop()) {
  const client = createFlowClient({
    registry: shop.registry,
    matcher: keywordMatcher(),
    storage: sessionStorage,
  })
  const { unmount } = render(
    <StrictMode>
      <IntentFlowProvider client={client} registry={components}>
        <Chat />
      </IntentFlowProvider>
    </StrictMode>,
  )
  return { client, shop, leave: unmount }
}

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))
const say = (text: string) => userEvent.type(screen.getByLabelText('Message'), `${text}{Enter}`)

describe('a page over an API', () => {
  beforeEach(() => sessionStorage.clear())

  test('an order goes from the words to its follow-up', async () => {
    const { shop } = openPage()
    await say('I would like a mocha')
    expect(await screen.findByRole('heading', { name: 'Mocha' })).toBeDefined()
    await press('Cash')
    expect(shop.requests).toEqual(['GET /payment-methods'])
    await press('Place Order')
    expect(await screen.findByText('Order A1')).toBeDefined()
    expect([...shop.orders.values()]).toMatchObject([
      { drink: 'Mocha', quantity: 1, paymentId: 'cash' },
    ])
    await press('Track Order')
    expect(await screen.findByText('A1 is preparing')).toBeDefined()
  })

  test('a card that is declined leaves the order open, and another one pays it', async () => {
    const { shop } = openPage()
    shop.declinedCards.add('visa')
    await say('Order a latte')
    await screen.findByRole('heading', { name: 'Latte' })
    await press('Place Order')
    expect((await screen.findByRole('alert')).textContent).toBe('Your card was declined')
    expect(shop.orders.size).toBe(0)
    shop.declinedCards.clear()
    await press('Place Order')
    expect(await screen.findByText('Order A1')).toBeDefined()
  })

  test('a child Flow opens from its parent and changes it', async () => {
    openPage()
    await say('Order a latte')
    await screen.findByRole('heading', { name: 'Latte' })
    await press('Change Drink')
    await userEvent.click(await screen.findByRole('button', { name: 'Take Flat White' }))
    expect(await screen.findByRole('heading', { name: 'Flat White' })).toBeDefined()
    expect(screen.queryByRole('button', { name: /^Take/ })).toBeNull()
  })

  test('the Flows and the words are there after a reload, and the order is not placed twice', async () => {
    const { shop, leave } = openPage()
    await say('I would like a mocha')
    await screen.findByRole('heading', { name: 'Mocha' })
    await press('Place Order')
    await screen.findByText('Order A1')
    leave()
    openPage(shop)
    expect(screen.getByText('I would like a mocha')).toBeDefined()
    expect(screen.getByText('Order A1')).toBeDefined()
    expect(shop.orders.size).toBe(1)
  })

  test('a Flow that cannot open says why', async () => {
    const { client } = openPage()
    await act(() => client.invoke('order.track', { orderId: 'Z9' }))
    expect(screen.getByRole('alert').textContent).toBe('We have no such order.')
    expect(client.getState().flows).toEqual([])
  })
})
