import { defineFlow } from '@intentflow/core'
import { createMachine } from 'xstate'
import { expectTypeOf } from 'vitest'
import * as z from 'zod'
import { defineEventHandlers, defineHydrator, type ChildDoneEvent } from './index.ts'
import { placeOrderFlow, trackOrderFlow } from './testing/fixtures.ts'

defineHydrator({
  flow: trackOrderFlow,
  hydrate({ entities }) {
    expectTypeOf(entities).toEqualTypeOf<{ orderId: string }>()
    return { orderId: entities.orderId, status: 'ready' }
  },
})

defineHydrator({
  flow: trackOrderFlow,
  // @ts-expect-error the props lack a status
  hydrate: ({ entities }) => ({ orderId: entities.orderId }),
})

defineEventHandlers({
  flow: placeOrderFlow,
  handlers: {
    SELECT_PAYMENT({ event, props, context }) {
      expectTypeOf(event).toEqualTypeOf<{ type: 'SELECT_PAYMENT'; id: string }>()
      expectTypeOf(props.quantity).toEqualTypeOf<number>()
      expectTypeOf(context.paymentId).toEqualTypeOf<string | null>()
      return { props: { quantity: 2 } }
    },
    CONFIRM: async () => ({ event: { type: 'SUCCESS', orderId: 'one' } }),
    RETRY: 'CONFIRM',
    'done.selected': ({ event, idempotencyKey, signal }) => {
      expectTypeOf(event.output).toEqualTypeOf<{ drinkId: string }>()
      expectTypeOf(idempotencyKey).toEqualTypeOf<string>()
      expectTypeOf(signal).toEqualTypeOf<AbortSignal>()
    },
    'done.*': ({ event }) => {
      expectTypeOf(event.type).toEqualTypeOf<'done.selected' | 'done.dismissed'>()
    },
  },
})

defineEventHandlers({
  flow: placeOrderFlow,
  handlers: {
    // @ts-expect-error SUCCESS needs an orderId
    CONFIRM: () => ({ event: { type: 'SUCCESS' } }),
    // @ts-expect-error a client event cannot be raised by a handler
    CANCEL: () => ({ event: 'CONFIRM' }),
    // @ts-expect-error an alias names a client event
    RETRY: 'UNKNOWN',
  },
})

defineEventHandlers({
  flow: placeOrderFlow,
  handlers: {
    // @ts-expect-error SUCCESS is not an event for clients
    SUCCESS: () => {},
  },
})

const untypedFlow = defineFlow({
  intentId: 'plain.open',
  meta: { title: 'Plain', description: 'A machine without types' },
  schema: z.object({}),
  events: { GO: null },
  machine: createMachine({
    initial: 'open',
    states: { open: { on: { GO: 'waiting' } }, waiting: { on: { 'done.*': 'open' } } },
  }),
})

defineEventHandlers({
  flow: untypedFlow,
  handlers: {
    GO: () => ({ event: 'ANYTHING' }),
    'done.selected': ({ event }) => {
      expectTypeOf(event).toEqualTypeOf<ChildDoneEvent>()
    },
  },
})
