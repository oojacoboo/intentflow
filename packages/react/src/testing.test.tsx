import {
  defineFlow,
  FlowError,
  type EventUnion,
  type FlowErrorPayload,
  type Session,
} from '@intentflow/core'
import { render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { StrictMode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { createGate } from './gate.test.fixture.ts'
import {
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from './hooks.ts'
import { latte, orderFlow, type OrderFlow } from './order-flow.test.fixture.ts'
import { createClientRegistry } from './registry.ts'
import { createTestClient, FlowTestProvider } from './testing.ts'

function PlaceOrder() {
  const { drink, paymentMethods } = useFlowProps<OrderFlow>()
  const { context, matches, can, pending, output } = useFlowState<OrderFlow>()
  const dispatch = useFlowDispatch<OrderFlow>()
  const { dismiss, followUp, invokeFollowUp } = useFlow()
  const error = useFlowError()

  if (matches('confirmed')) {
    return (
      <>
        <h1>Order {output?.orderId}</h1>
        <button type="button" onClick={() => void invokeFollowUp()}>
          {followUp?.label}
        </button>
      </>
    )
  }
  return (
    <>
      <h1>{drink}</h1>
      <p>Paying with {context.paymentId}</p>
      {matches('processing') && <p>{pending ? 'Placing your order' : 'Waiting'}</p>}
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
      <button type="button" disabled={!can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Place Order
      </button>
      {can('RETRY') && (
        <button type="button" onClick={() => void dispatch('RETRY')}>
          Try Again
        </button>
      )}
      <button type="button" onClick={() => void dismiss()}>
        Close
      </button>
    </>
  )
}

const Count = () => <p>{useIntentFlow().flows.length} live</p>

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

describe('<FlowTestProvider>', () => {
  test('drives a Flow component from the first choice to the end', async () => {
    const payment = createGate()
    const confirm = vi.fn<(paymentId: string | null) => void>()
    render(
      <StrictMode>
        <FlowTestProvider
          flow={orderFlow}
          props={latte}
          handlers={{
            CONFIRM: async ({ event, context, props, state }) => {
              confirm(context.paymentId)
              expect([event, props, state]).toEqual([{ type: 'CONFIRM' }, latte, 'processing'])
              await payment.opened
              return { event: { type: 'FAILURE', message: 'Card declined' } }
            },
            RETRY: () => ({ event: { type: 'SUCCESS', orderId: 'A7' } }),
          }}
        >
          <PlaceOrder />
        </FlowTestProvider>
      </StrictMode>,
    )
    await press('Cash')
    expect(await screen.findByText('Paying with cash')).toBeDefined()
    await press('Place Order')
    expect(await screen.findByText('Placing your order')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Place Order' })).toHaveProperty('disabled', true)
    payment.open()
    expect((await screen.findByRole('alert')).textContent).toBe('Card declined')
    expect(confirm).toHaveBeenCalledExactlyOnceWith('cash')
    await press('Try Again')
    expect(await screen.findByText('Order A7')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Track Order' })).toBeDefined()
  })

  test('starts from a given state', () => {
    render(
      <FlowTestProvider
        flow={orderFlow}
        props={latte}
        state={{ value: 'failed', context: { errorMessage: 'No milk left' } }}
      >
        <PlaceOrder />
      </FlowTestProvider>,
    )
    expect(screen.getByRole('alert').textContent).toBe('No milk left')
    expect(screen.getByText('Paying with visa')).toBeDefined()
  })

  test('renders the component of its registry, and a client the test holds', async () => {
    const client = createTestClient({ flow: orderFlow, props: latte })
    const invoke = vi.spyOn(client, 'invoke')
    render(
      <FlowTestProvider
        client={client}
        registry={createClientRegistry({ 'order.place': PlaceOrder })}
      />,
    )
    await press('Place Order')
    expect(await screen.findByText('Waiting')).toBeDefined()
    await client.raise({ type: 'SUCCESS', orderId: 'A8' })
    await userEvent.click(await screen.findByRole('button', { name: 'Track Order' }))
    expect(invoke).toHaveBeenCalledWith('order.track', { orderId: 'A8' })
  })

  test('renders nothing once the Flow is dismissed', async () => {
    render(
      <FlowTestProvider flow={orderFlow} props={latte}>
        <PlaceOrder />
        <Count />
      </FlowTestProvider>,
    )
    expect(screen.getByText('1 live')).toBeDefined()
    await press('Close')
    expect(screen.queryByText('Latte')).toBeNull()
  })
})

const start = (options: Partial<Parameters<typeof createTestClient<OrderFlow>>[0]> = {}) => {
  const client = createTestClient({ flow: orderFlow, props: latte, ...options })
  const current = () => client.getState().flows[0]
  const error = (): FlowErrorPayload | undefined => client.getState().errors[client.instanceId]
  return { client, current, error, send: client.send.bind(null, client.instanceId) }
}

describe('createTestClient', () => {
  test('describes the Flow as the client of an application does', () => {
    const { current } = start()
    expect(current()).toMatchObject({
      intentId: 'order.place',
      title: 'Place Order',
      flowVersion: '1.0.0',
      revision: 1,
      status: 'active',
      state: 'review',
      events: ['SELECT_PAYMENT', 'SET_QUANTITY', 'CHANGE_DRINK', 'CONFIRM', 'CANCEL'],
      displayMode: 'inline',
    })
  })

  test('the snapshot of the test client names collapseOn when it is not the default', () => {
    expect(start().current()).not.toHaveProperty('collapseOn')
    for (const collapseOn of ['any-flow', 'never'] as const) {
      const meta = { ...orderFlow.meta, collapseOn }
      expect(start({ flow: { ...orderFlow, meta } }).current()).toMatchObject({ collapseOn })
    }
  })

  test('applies the props a handler returns', async () => {
    const { current, send } = start({
      handlers: { SET_QUANTITY: ({ event }) => ({ props: { drink: `${event.quantity} Lattes` } }) },
    })
    expect(await send({ type: 'SET_QUANTITY', quantity: 2 })).toBe(true)
    expect(current()).toMatchObject({
      props: { ...latte, drink: '2 Lattes' },
      context: { quantity: 2 },
    })
  })

  test('is for the user of its session, and for nobody without one', async () => {
    const flow: OrderFlow = {
      ...orderFlow,
      permissions: { auth: 'authenticated', roles: ['customer'] },
    }
    const open = (session?: Session) => createTestClient({ flow, props: latte, session })
    const codeOf = ({ getState, instanceId }: ReturnType<typeof open>) =>
      getState().errors[instanceId]?.code
    const nobody = open()
    expect(await nobody.send(nobody.instanceId, 'CONFIRM')).toBe(false)
    expect(codeOf(nobody)).toBe('AUTH_REQUIRED')
    const other = open({ userId: 'ada' })
    expect(await other.send(other.instanceId, 'CONFIRM')).toBe(false)
    expect(codeOf(other)).toBe('PERMISSION_DENIED')
    const customer = open({ userId: 'ada', roles: ['customer'] })
    expect(await customer.send(customer.instanceId, 'CONFIRM')).toBe(true)
    expect(customer.getState().flows[0]).toMatchObject({ state: 'processing' })
  })

  test('refuses what the client refuses', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { current, error, send } = start()
    // The Flow shows what is possible in it
    expect(await send('RETRY')).toBe(false)
    expect(error()).toBeUndefined()
    expect(logged).not.toHaveBeenCalled()
    expect(await send({ type: 'SUCCESS', orderId: 'forged' })).toBe(false)
    expect(logged).toHaveBeenCalledOnce()
    expect(await send({ type: 'SELECT_PAYMENT' })).toBe(false)
    expect(error()).toMatchObject({
      code: 'INVALID_PAYLOAD',
      details: { issues: [{ path: 'id' }] },
    })
    expect(current()).toMatchObject({ state: 'review', revision: 1 })
  })

  test('applies a press at once, and takes the second one as the client does', async () => {
    const handlers = {
      CONFIRM: () => ({ event: { type: 'SUCCESS' as const, orderId: 'A7' } }),
    }
    const { current, error, send } = start({ handlers })
    const sends = [send('CONFIRM'), send('CONFIRM')]
    expect(current()).toMatchObject({ state: 'processing' })
    expect(await Promise.all(sends)).toEqual([true, false])
    expect(current()).toMatchObject({ state: 'confirmed' })
    expect(error()).toBeUndefined()
  })

  test('closes a Flow that is not dismissable only when it is finished', async () => {
    const meta = { ...orderFlow.meta, dismissable: false }
    const { client, current, error, send } = start({ flow: { ...orderFlow, meta } })
    await client.dismiss(client.instanceId)
    expect(current()).toMatchObject({ state: 'review' })
    expect(error()).toMatchObject({ code: 'INVALID_EVENT' })
    await send('CANCEL')
    await client.dismiss(client.instanceId)
    expect(current()).toBeUndefined()
  })

  test('goes back when a handler throws, and says why', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { current, error, send } = start({
      handlers: {
        CONFIRM: () => {
          throw new Error('database password is hunter2')
        },
        CANCEL: () => {
          throw new FlowError('RATE_LIMITED', 'Slow down')
        },
      },
    })
    expect(await send('CONFIRM')).toBe(false)
    expect(current()).toMatchObject({ state: 'review' })
    expect(error()).toMatchObject({ code: 'MUTATION_FAILED' })
    expect(error()?.message).not.toContain('hunter2')
    expect(logged).toHaveBeenCalledOnce()
    expect(await send('CANCEL')).toBe(false)
    expect(error()).toMatchObject({ code: 'RATE_LIMITED', message: 'Slow down' })
  })

  test.each([
    [
      'an event the state refuses',
      { event: { type: 'FAILURE' as const, message: 'Declined' } },
      'raised FAILURE, which the state "review" does not accept',
    ],
    [
      'a client event',
      { event: 'CANCEL' as 'done.dismissed' },
      'the handler of SET_QUANTITY raised CANCEL, which is an event for clients',
    ],
    [
      'props the schema refuses',
      { props: { drink: 3 as unknown as string } },
      'the props from the handler of SET_QUANTITY are not valid',
    ],
    [
      'a payload the schema refuses',
      { event: { type: 'SUCCESS' as const, orderId: 7 as unknown as string } },
      'raised SUCCESS with a wrong payload (orderId:',
    ],
    ['something else', { evnt: 'SUCCESS' } as object, 'returned "evnt"'],
    ['no object', 'SUCCESS' as unknown as object, 'returned a string'],
  ])('names the mistake when a handler returns %s', async (_, result, reason) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { current, error, send } = start({ handlers: { SET_QUANTITY: () => result } })
    expect(await send({ type: 'SET_QUANTITY', quantity: 2 })).toBe(false)
    expect(current()).toMatchObject({ state: 'review', context: { quantity: 1 } })
    expect(error()?.message).toBe('Something went wrong. Please try again.')
    expect(logged).toHaveBeenCalledOnce()
    const reported = logged.mock.calls[0]?.at(-1) as FlowError
    expect((reported.cause as Error).message).toContain(reason)
  })

  test('ends a child as its own Flow would, with the handler of that end', async () => {
    const { client, current, send } = start({
      handlers: { 'done.selected': ({ event }) => ({ props: { drink: event.output.drink } }) },
    })
    // Without waiting: the child opens a moment later
    void send('CHANGE_DRINK')
    expect(current()).toMatchObject({ state: 'choosing' })
    await client.raise({ type: 'done.selected', output: { drink: 'Mocha' } })
    expect(client.getState().flows).toMatchObject([{ state: 'review', props: { drink: 'Mocha' } }])

    await send('CHANGE_DRINK')
    expect(client.getState().flows).toMatchObject([
      { state: 'choosing' },
      { intentId: 'menu.browse', parentInstanceId: client.instanceId },
    ])
    await client.raise('done.dismissed')
    expect(client.getState().flows).toMatchObject([{ state: 'review', props: { drink: 'Mocha' } }])
    await expect(client.raise('done.dismissed')).rejects.toThrow(
      'order.place does not accept done.dismissed in the state "review"',
    )
  })

  test('opens the child of the state it starts in', async () => {
    const { client, current } = start({ state: { value: 'choosing' } })
    await client.raise({ type: 'done.selected', output: { drink: 'Mocha' } })
    expect(current()).toMatchObject({ state: 'review' })
  })

  test('raises an internal event, which nobody else can send', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { client, current, send } = start({ state: { value: 'processing' } })
    const seen: (readonly string[] | undefined)[] = []
    client.subscribe(() => seen.push(current()?.events))
    await client.raise({ type: 'FAILURE', message: 'Declined' })
    expect(current()).toMatchObject({ state: 'failed', context: { errorMessage: 'Declined' } })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((events) => events?.join() === 'RETRY,CANCEL')).toBe(true)

    await send('RETRY')
    expect(await send({ type: 'SUCCESS', orderId: 'forged' })).toBe(false)
    expect(current()).toMatchObject({ state: 'processing' })

    const orderId = 7 as unknown as string
    await expect(client.raise({ type: 'SUCCESS', orderId })).rejects.toThrow(
      'The test raised SUCCESS with a wrong payload (orderId:',
    )
    await expect(client.raise('CONFIRM' as 'done.dismissed')).rejects.toThrow(
      'The test raised CONFIRM, which is an event for clients',
    )
    await client.raise({ type: 'SUCCESS', orderId: 'A7' })
    expect(current()).toMatchObject({ status: 'done', output: { orderId: 'A7' } })
    await client.dismiss(client.instanceId)
    await expect(client.raise({ type: 'FAILURE', message: 'Late' })).rejects.toThrow(
      'order.place is closed',
    )
  })

  test('an internal event that the state goes on taking is not listed for the user', async () => {
    const internalEvents = { STATUS_CHANGED: z.object({ status: z.string() }) }
    const statusFlow = defineFlow({
      intentId: 'order.status',
      meta: { title: 'Status', description: 'Where an order is' },
      schema: z.object({}),
      events: { REFRESH: null },
      internalEvents,
      machine: setup({
        types: {} as {
          context: { status: string }
          events: { type: 'REFRESH' } | EventUnion<typeof internalEvents>
        },
      }).createMachine({
        context: { status: 'received' },
        initial: 'viewing',
        states: {
          viewing: {
            on: {
              REFRESH: { actions: assign({}) },
              STATUS_CHANGED: { actions: assign({ status: ({ event }) => event.status }) },
            },
          },
        },
      }),
    })
    const client = createTestClient({ flow: statusFlow, props: {} })
    await client.raise({ type: 'STATUS_CHANGED', status: 'ready' })
    await client.raise({ type: 'STATUS_CHANGED', status: 'picked up' })
    expect(client.getState().flows).toMatchObject([
      { context: { status: 'picked up' }, events: ['REFRESH'], revision: 3 },
    ])
  })

  test('refuses props that do not fit the schema', () => {
    const props = { ...latte, drnk: 'Latte' }
    expect(() => createTestClient({ flow: orderFlow, props })).toThrow('drnk: Unrecognized key')
  })

  test('answers what it cannot do', async () => {
    const { client } = start()
    await client.prompt('Hello')
    expect(client.getState()).toMatchObject({
      status: 'idle',
      errors: { '': { code: 'SERVICE_UNAVAILABLE' } },
    })
    await client.invoke('order.track')
    expect(client.getState().errors).toMatchObject({ '': { code: 'FLOW_NOT_FOUND' } })
  })
})
