import { expectTypeOf } from 'vitest'
import { assign, createMachine, setup } from 'xstate'
import * as z from 'zod'
import * as mini from 'zod/mini'
import {
  applyEvent,
  canAccept,
  defineFlow,
  parseClientEvent,
  startMachine,
  type Dispatch,
  type FlowContext,
  type FlowDefinition,
  type FlowEntities,
  type FlowEntitiesInput,
  type FlowEvent,
  type FlowInternalEvent,
  type FlowProps,
  type FlowStateMeta,
  type FlowStateValue,
  type MachineState,
} from './index.ts'
import {
  orderEvents,
  orderFlow,
  orderInternalEvents,
  orderMachine,
  orderProps,
} from './place-order.test.fixture.ts'

type OrderFlow = typeof orderFlow
const meta = { title: 'Example', description: 'An example' }

export function inference() {
  expectTypeOf<OrderFlow['intentId']>().toEqualTypeOf<'order.place'>()
  expectTypeOf<FlowProps<OrderFlow>>().toEqualTypeOf<{
    lines: { id: string; price: number }[]
    paymentMethods: { id: string }[]
  }>()
  expectTypeOf<FlowEntities<OrderFlow>>().toEqualTypeOf<{
    drink?: string | undefined
    quantity: number
  }>()
  expectTypeOf<FlowEntitiesInput<OrderFlow>>().toEqualTypeOf<{
    drink?: string
    quantity?: number
  }>()
  expectTypeOf<FlowEvent<OrderFlow>>().toEqualTypeOf<
    | { type: 'SELECT_PAYMENT'; id: string }
    | { type: 'REMOVE_LINE'; index: number }
    | { type: 'ADD_LINE' }
    | { type: 'CONFIRM' }
    | { type: 'RETRY' }
    | { type: 'CANCEL' }
  >()
  // Declared ones, and those only the machine's types name
  expectTypeOf<FlowInternalEvent<OrderFlow>>().toEqualTypeOf<
    | { type: 'SUCCESS'; orderId: string }
    | { type: 'FAILURE'; message: string }
    | { type: 'done.selected'; output: { id: string } }
    | { type: 'done.dismissed' }
  >()
  expectTypeOf<FlowContext<OrderFlow>>().toEqualTypeOf<{
    paymentId: string | null
    lineCount: number
    orderId: string | null
  }>()
  expectTypeOf<FlowStateValue<OrderFlow>>().toEqualTypeOf<
    'review' | 'adding' | 'processing' | 'failed' | 'confirmed' | 'cancelled'
  >()
}

export function dispatching(dispatch: Dispatch<OrderFlow>, untyped: Dispatch) {
  void dispatch('CONFIRM')
  void dispatch({ type: 'CONFIRM' })
  void dispatch({ type: 'SELECT_PAYMENT', id: 'visa' })
  // @ts-expect-error the payload is required
  void dispatch('SELECT_PAYMENT')
  // @ts-expect-error a field is missing
  void dispatch({ type: 'SELECT_PAYMENT' })
  // @ts-expect-error the field has the wrong type
  void dispatch({ type: 'SELECT_PAYMENT', id: 1 })
  // @ts-expect-error no such event
  void dispatch('NOPE')
  // @ts-expect-error internal events are not for clients
  void dispatch({ type: 'SUCCESS', orderId: '1' })

  void untyped('ANYTHING')
  void untyped({ type: 'ANYTHING', id: 1 })
}

const unchanged = { actions: assign({}) }
const plainMachine = createMachine({
  initial: 'open',
  states: {
    open: {
      on: {
        NOTE: unchanged,
        LOOSE: unchanged,
        EMPTY: unchanged,
        SAVE: unchanged,
        PAGE: unchanged,
        CLOSE: 'closed',
      },
    },
    closed: {},
  },
})

export function optionalPayloads() {
  const flow = defineFlow({
    intentId: 'note.write',
    meta,
    schema: z.object({}),
    events: {
      NOTE: z.object({ text: z.string().optional() }),
      LOOSE: z.looseObject({ id: z.string() }),
      EMPTY: z.object({}),
      SAVE: z.object({}).meta({ title: 'Save this note' }),
      PAGE: z.object({ page: z.number().default(1) }),
    },
    machine: plainMachine,
  })
  return (dispatch: Dispatch<typeof flow>) => {
    void dispatch('NOTE')
    void dispatch('EMPTY')
    void dispatch({ type: 'EMPTY' })
    void dispatch('SAVE')
    void dispatch({ type: 'SAVE' })
    expectTypeOf<Extract<FlowEvent<typeof flow>, { type: 'SAVE' }>>().toEqualTypeOf<{
      type: 'SAVE'
    }>()
    void dispatch('PAGE')
    // @ts-expect-error a loose payload still requires its known fields
    void dispatch('LOOSE')
  }
}

export function definitionErrors() {
  const flow = { intentId: 'order.place', meta, schema: orderProps, machine: orderMachine }
  defineFlow({ ...flow, events: orderEvents, internalEvents: orderInternalEvents })
  // @ts-expect-error the machine does not know ZAP
  defineFlow({ ...flow, events: { ...orderEvents, ZAP: null } })
  // @ts-expect-error the machine does not know ZAP
  defineFlow({ ...flow, internalEvents: { ZAP: null } })
  // @ts-expect-error the machine expects a string id
  defineFlow({ ...flow, events: { SELECT_PAYMENT: z.object({ id: z.number() }) } })
  // @ts-expect-error the machine's input needs paymentMethods
  defineFlow({ ...flow, schema: z.object({ lines: z.array(z.string()) }) })
  // @ts-expect-error not an object schema
  defineFlow({ ...flow, schema: z.string() })
  // @ts-expect-error the description is required
  defineFlow({ ...flow, meta: { title: 'Place Order' } })
}

export function plainMachines() {
  const flow = defineFlow({
    intentId: 'note.close',
    meta,
    schema: mini.object({ id: mini.string() }),
    events: { CLOSE: null },
    machine: plainMachine,
  })
  expectTypeOf<FlowProps<typeof flow>>().toEqualTypeOf<{ id: string }>()
  expectTypeOf<FlowEvent<typeof flow>>().toEqualTypeOf<{ type: 'CLOSE' }>()
  expectTypeOf<FlowEntities<typeof flow>>().toEqualTypeOf<Record<string, never>>()
  const internalEvent: FlowInternalEvent<typeof flow> = { type: 'ANYTHING', id: 1 }
  const stateValue: FlowStateValue<typeof flow> = 'anything'
  return { internalEvent, stateValue }
}

interface PaymentSelected {
  type: 'SELECT_PAYMENT'
  id: string
}

export function applyingEvents(state: MachineState, selected: PaymentSelected) {
  applyEvent(orderFlow, state, { type: 'SELECT_PAYMENT', id: 'cash' })
  applyEvent(orderFlow, state, selected)
  canAccept(orderFlow, state, { type: 'done.selected', output: { id: 'latte' } })
  canAccept(orderFlow, state, selected)
  // @ts-expect-error an event has a type
  applyEvent(orderFlow, state, { id: 'cash' })

  const parsed = parseClientEvent(orderFlow, { type: 'SELECT_PAYMENT', id: 'cash' })
  if (parsed.ok) {
    expectTypeOf(parsed.event).toEqualTypeOf<FlowEvent<OrderFlow>>()
    applyEvent(orderFlow, state, parsed.event)
  }
}

interface TrackEntities {
  orderId: string
}

const trackEntities = ({ context }: { context: { id: string } }): TrackEntities => ({
  orderId: context.id,
})

export const interfaceEntities: FlowStateMeta<{ id: string }> = {
  child: { intentId: 'order.track', entities: trackEntities },
  followUp: { intentId: 'order.track', entities: trackEntities },
}

/** Only checked, because it has definitions that `defineFlow` refuses */
export function wrongRecords() {
  const flow = {
    intentId: 'order.show',
    meta,
    schema: orderProps,
    machine: orderMachine,
    events: orderEvents,
    internalEvents: orderInternalEvents,
  } as const
  // @ts-expect-error a record has to be a prop
  defineFlow({ ...flow, about: { record: 'line', id: () => '1' } })
  // @ts-expect-error the id is a text
  defineFlow({ ...flow, about: { record: 'lines', id: ({ props }) => props.lines.length } })
  // @ts-expect-error no such prop to take the id from
  defineFlow({ ...flow, about: { record: 'lines', id: ({ props }) => props.orderId } })
  defineFlow({
    ...flow,
    // @ts-expect-error an event of the user is no internal one
    about: { record: 'lines', id: () => '1', event: () => ({ type: 'CONFIRM' }) },
  })
  defineFlow({
    ...flow,
    // @ts-expect-error the payload is required
    about: { record: 'lines', id: () => '1', event: () => ({ type: 'SUCCESS' }) },
  })
}

export function aboutRecords(): FlowDefinition[] {
  const flow = defineFlow({
    intentId: 'order.show',
    meta,
    schema: orderProps,
    machine: orderMachine,
    events: orderEvents,
    internalEvents: orderInternalEvents,
    about: {
      record: 'lines',
      id({ props, context }) {
        expectTypeOf(props).toEqualTypeOf<FlowProps<OrderFlow>>()
        expectTypeOf(context).toEqualTypeOf<FlowContext<OrderFlow>>()
        return context.orderId ?? undefined
      },
      event: ({ props }) => ({ type: 'SUCCESS', orderId: props.lines[0]?.id ?? '' }),
    },
  })
  const quiet = defineFlow({
    ...flow,
    // Nothing to hear for some of what was read
    about: {
      record: 'lines',
      id: () => '1',
      event({ props }) {
        const line = props.lines[0]
        return line && { type: 'SUCCESS', orderId: line.id }
      },
    },
  })
  const loose = defineFlow({
    intentId: 'note.close',
    meta,
    schema: z.object({ note: z.string() }),
    machine: plainMachine,
    // Any event will do where the Flow declares no internal ones
    about: { record: 'note', id: ({ props }) => props.note, event: () => ({ type: 'NOTE' }) },
  })
  // The other types of the definition are as they are without it
  expectTypeOf<FlowProps<typeof flow>>().toEqualTypeOf<FlowProps<OrderFlow>>()
  const flows: FlowDefinition[] = [flow, quiet, loose, orderFlow]
  const renamed = defineFlow({ ...flow, meta: { ...meta, title: 'Another Order' } })
  expectTypeOf(renamed.intentId).toEqualTypeOf<'order.show'>()
  return [...flows, renamed]
}

export function withoutEvents() {
  const flow = defineFlow({
    intentId: 'note.show',
    meta,
    schema: z.object({ id: z.string() }),
    machine: setup({}).createMachine({}),
  })
  expectTypeOf<FlowEvent<typeof flow>>().toEqualTypeOf<never>()
  // @ts-expect-error the props are typed
  startMachine(flow, { id: 1 })
  // Different Flows fit in one list
  const flows: FlowDefinition[] = [flow, orderFlow]
  return flows
}
