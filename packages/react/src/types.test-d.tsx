import type { FlowDefinition } from '@intentflow/core'
import { lazy, type ComponentType, type ReactNode } from 'react'
import { expectTypeOf } from 'vitest'
import {
  agUiAgent,
  createClientRegistry,
  FlowHost,
  useFlowDispatch,
  useFlowProps,
  useFlowState,
  type FlowClient,
  type IntentFlow,
} from './index.ts'
import { latte, orderFlow, type OrderFlow } from './order-flow.test.fixture.ts'
import { createTestClient, FlowTestProvider } from './testing.ts'

export function TypedHooks() {
  const { drink } = useFlowProps<OrderFlow>()
  expectTypeOf(drink).toEqualTypeOf<string>()

  const state = useFlowState<OrderFlow>()
  expectTypeOf(state.context.quantity).toEqualTypeOf<number>()
  expectTypeOf(state.output).toEqualTypeOf<{ orderId: string | null } | undefined>()
  expectTypeOf(state.pending).toEqualTypeOf<boolean>()
  state.matches('review')
  state.can('CONFIRM')
  state.hasTag('busy')
  // @ts-expect-error no such state
  state.matches('reveiw')
  // @ts-expect-error no such event
  state.can('CONFRIM')
  // @ts-expect-error an internal event is not for clients
  state.can('SUCCESS')
  // @ts-expect-error no such tag
  state.hasTag('bussy')

  const dispatch = useFlowDispatch<OrderFlow>()
  expectTypeOf(dispatch('CONFIRM')).toEqualTypeOf<Promise<boolean>>()
  void dispatch({ type: 'CONFIRM' })
  void dispatch({ type: 'SELECT_PAYMENT', id: 'visa' })
  // @ts-expect-error the payload is required
  void dispatch('SELECT_PAYMENT')
  // @ts-expect-error the payload has the wrong type
  void dispatch({ type: 'SELECT_PAYMENT', id: 1 })
  // @ts-expect-error no such event
  void dispatch('CONFRIM')
  // @ts-expect-error an internal event is not for clients
  void dispatch({ type: 'SUCCESS', orderId: 'A7' })
  return null
}

export function UntypedHooks() {
  const props = useFlowProps()
  expectTypeOf(props.anything).toEqualTypeOf<unknown>()
  const { value, context, matches, can, hasTag } = useFlowState()
  matches('review')
  matches({ editing: 'payment' })
  can('ANYTHING')
  hasTag('busy')
  const dispatch = useFlowDispatch()
  void dispatch('ANYTHING')
  void dispatch({ type: 'ANYTHING', id: 1 })
  // @ts-expect-error an event has a type
  void dispatch({ id: 1 })
  return { value, context }
}

interface Selected {
  type: 'SELECT_PAYMENT'
  id: string
}

export function sending(client: FlowClient, selected: Selected) {
  void client.send('order-1', 'CONFIRM')
  void client.send('order-1', { type: 'SELECT_PAYMENT', id: 'visa' })
  void client.send('order-1', selected)
  // @ts-expect-error an event has a type
  void client.send('order-1', { id: 'visa' })
}

export function startingAnew({ clear }: IntentFlow): Promise<void> {
  // @ts-expect-error it takes the whole conversation
  void clear('order-1')
  return clear()
}

export function connecting(agent: Parameters<typeof agUiAgent>[0]['agent'] & object) {
  agUiAgent({ url: '/agent', headers: { a: 'b' }, maxSteps: 3 })
  agUiAgent({ url: '/agent', headers: async () => ({ a: 'b' }) })
  agUiAgent({ agent, maxSteps: 3 })
  agUiAgent({ url: '/agent', fetch, fetchHonorsManualRedirect: true })
  // @ts-expect-error the agent has its own connection
  agUiAgent({ agent, url: '/agent' })
  // @ts-expect-error the agent would not send them
  agUiAgent({ agent, headers: { Authorization: 'Bearer token' } })
  // @ts-expect-error it needs a url or an agent
  agUiAgent({ maxSteps: 3 })
}

const Order = () => null
const NeedsProps = (_props: { id: string }) => null

export function registering() {
  createClientRegistry({
    'order.place': Order,
    'order.track': lazy(async () => ({ default: Order })),
  })
  // @ts-expect-error nothing passes props to a Flow component
  createClientRegistry({ 'order.place': NeedsProps })
}

/** The props of FlowContainer in @intentflow/ui, which this package does not depend on */
interface UiContainerProps {
  displayMode: 'inline' | 'modal' | 'fullscreen' | 'sheet'
  dismissable: boolean
  onDismiss: () => void | Promise<void>
  instanceId: string
  accessibilityLabel?: string
  closeLabel?: string
  closeButton?: ComponentType<{ accessibilityLabel: string; onPress: () => void }>
  children?: ReactNode
}

export function hosting(
  Container: ComponentType<UiContainerProps>,
  Demanding: ComponentType<UiContainerProps & { theme: string }>,
) {
  return (
    <>
      <FlowHost container={Container} filter={({ displayMode }) => displayMode !== 'inline'} />
      {/* @ts-expect-error FlowHost has no theme to give */}
      <FlowHost container={Demanding} />
    </>
  )
}

export function testing(untypedFlow: FlowDefinition) {
  createTestClient({
    flow: orderFlow,
    props: latte,
    state: { value: 'failed', context: { quantity: 2 } },
    handlers: {
      SELECT_PAYMENT: ({ event }) => {
        expectTypeOf(event).toEqualTypeOf<{ type: 'SELECT_PAYMENT'; id: string }>()
      },
      CONFIRM: async () => ({ event: { type: 'SUCCESS', orderId: 'A7' } }),
      'done.selected': ({ event }) => ({ props: { drink: event.output.drink } }),
    },
  })
  // @ts-expect-error the drink is missing
  createTestClient({ flow: orderFlow, props: { paymentMethods: [] } })
  // @ts-expect-error no such state
  createTestClient({ flow: orderFlow, props: latte, state: { value: 'faild' } })
  // @ts-expect-error a handler belongs to a client event
  createTestClient({ flow: orderFlow, props: latte, handlers: { SUCCESS: () => {} } })
  createTestClient({
    flow: orderFlow,
    props: latte,
    // @ts-expect-error a handler answers with an internal event
    handlers: { CONFIRM: () => ({ event: 'RETRY' }) },
  })
  createTestClient({
    flow: orderFlow,
    props: latte,
    // @ts-expect-error the event needs its payload
    handlers: { CONFIRM: () => ({ event: 'SUCCESS' }) },
  })

  createTestClient({
    flow: untypedFlow,
    props: {},
    handlers: { ANYTHING: () => ({ event: 'NEXT' }) },
  })
  return (
    <>
      <FlowTestProvider flow={orderFlow} props={latte} handlers={{ CONFIRM: () => {} }} />
      <FlowTestProvider client={createTestClient({ flow: orderFlow, props: latte })} />
      {/* @ts-expect-error the drink has the wrong type */}
      <FlowTestProvider flow={orderFlow} props={{ ...latte, drink: 1 }} />
    </>
  )
}
