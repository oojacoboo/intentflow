import { defineFlow, FlowError, type EventUnion, type FlowPermissions } from '@intentflow/core'
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import { vi } from 'vitest'
import { setup } from 'xstate'
import * as z from 'zod'
import { ada } from './coffee.test.fixture.ts'
import { createMcpServer, type McpServerOptions } from './index.ts'

/** The server of the given Flows, without a view */
export function serveFlows(flows: FlowRegistration[], options: Partial<McpServerOptions> = {}) {
  const registry = createRegistry({ name: 'shop', version: '1.0.0', flows })
  return createMcpServer({
    registry,
    name: 'shop',
    version: '1.0.0',
    resolveSession: () => ada,
    ...options,
  })
}

/** A Flow that does nothing, under a name of its own */
export function createEmpty(
  intentId: string,
  {
    permissions,
    description = 'A Flow',
  }: { permissions?: FlowPermissions; description?: string } = {},
): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: 'Flow', description },
    schema: z.object({}),
    permissions,
    machine: setup({}).createMachine({ initial: 'open', states: { open: {} } }),
  })
  return { flow, intent: defineIntent({ flow, examples: ['Open it'] }) }
}

/** A Flow with one handler, and whether that is declared to only read */
export function createStatus(intentId: string, readOnly?: boolean) {
  const flow = defineFlow({
    intentId,
    meta: { title: 'Status', description: 'How it stands' },
    schema: z.object({}),
    events: { REFRESH: null },
    machine: setup({ types: {} as { events: { type: 'REFRESH' } } }).createMachine({
      initial: 'open',
      states: { open: { on: { REFRESH: 'open' } } },
    }),
  })
  const refresh = vi.fn<() => void>()
  const handlers = defineEventHandlers({ flow, readOnly, handlers: { REFRESH: refresh } })
  return { flow, intent: defineIntent({ flow, examples: ['How is it?'] }), handlers, refresh }
}

const line = z.object({ item: z.string(), price: z.number() })

/** An order of several lines, with what was bought */
export function createCart() {
  const buy = vi.fn<(idempotencyKey: string) => void>()
  const flow = defineFlow({
    intentId: 'cart.buy',
    meta: { title: 'Buy', description: 'Buy several things' },
    entities: z.object({ lines: z.array(line) }),
    schema: z.object({ lines: z.array(line), total: z.number() }),
    events: { CONFIRM: null },
    machine: setup({ types: {} as { events: { type: 'CONFIRM' } } }).createMachine({
      initial: 'review',
      states: { review: { on: { CONFIRM: 'bought' } }, bought: { type: 'final' } },
    }),
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: ['Buy these'] }),
    hydrator: defineHydrator({
      flow,
      hydrate: ({ entities: { lines } }) => ({
        lines,
        total: lines.reduce((sum, { price }) => sum + price, 0),
      }),
    }),
    handlers: defineEventHandlers({
      flow,
      handlers: { CONFIRM: ({ idempotencyKey }) => buy(idempotencyKey) },
    }),
    buy,
  }
}

/** A Flow whose handler only reads, and whose props lead to a child Flow after that */
export function createDetour() {
  const events = { LOOK: null, GO: null }
  const flow = defineFlow({
    intentId: 'detour.take',
    meta: { title: 'Detour', description: 'Take another way' },
    schema: z.object({ isClosed: z.boolean() }),
    events,
    internalEvents: { FOUND: null, 'done.dismissed': null },
    machine: setup({
      types: {} as {
        events: EventUnion<typeof events> | { type: 'FOUND' } | { type: 'done.dismissed' }
      },
    }).createMachine({
      initial: 'start',
      states: {
        start: { on: { LOOK: { target: 'start', reenter: true }, FOUND: 'asking', GO: 'gone' } },
        asking: {
          meta: { child: { intentId: 'way.ask' } },
          on: { 'done.dismissed': 'start', GO: 'gone' },
        },
        gone: { type: 'final' },
      },
    }),
  })
  const hydrateWay = vi.fn<() => Record<string, never>>(() => ({}))
  const way = createEmpty('way.ask')
  const registrations: FlowRegistration[] = [
    {
      flow,
      intent: defineIntent({ flow, examples: ['Another way'] }),
      hydrator: defineHydrator({ flow, hydrate: () => ({ isClosed: false }) }),
      handlers: defineEventHandlers({
        flow,
        readOnly: true,
        handlers: { LOOK: () => ({ event: { type: 'FOUND' as const } }) },
      }),
    },
    { ...way, hydrator: defineHydrator({ flow: way.flow, hydrate: hydrateWay }) },
  ]
  return { registrations, hydrateWay }
}

/** A Flow that asks for the reason in a child of its own as soon as it opens, and one that never opens */
export function createRefund(permissions?: FlowPermissions) {
  const refund = vi.fn<(idempotencyKey: string) => void>()
  const flow = defineFlow({
    intentId: 'refund.run',
    meta: { title: 'Refund', description: 'Give the money back' },
    entities: z.object({
      order: z.string().describe('Order number; it is on the receipt'),
      amount: z.number().default(500),
    }),
    schema: z.object({ order: z.string() }),
    events: { AGAIN: null },
    internalEvents: { 'done.dismissed': null },
    permissions,
    machine: setup({
      types: {} as { events: { type: 'done.dismissed' } | { type: 'AGAIN' } },
    }).createMachine({
      initial: 'asking',
      states: {
        asking: {
          meta: { child: { intentId: 'reason.ask' } },
          on: { 'done.dismissed': 'refunded' },
        },
        refunded: { on: { AGAIN: 'refunded' } },
      },
    }),
  })
  const reason = createEmpty('reason.ask')
  const registrations: FlowRegistration[] = [
    {
      flow,
      intent: defineIntent({ flow, examples: ['Refund it'] }),
      handlers: defineEventHandlers({
        flow,
        handlers: { 'done.dismissed': ({ idempotencyKey }) => refund(idempotencyKey) },
      }),
    },
    {
      ...reason,
      hydrator: defineHydrator({
        flow: reason.flow,
        hydrate: () => {
          throw new FlowError('HYDRATION_FAILED', 'There is no reason today.')
        },
      }),
    },
  ]
  return { registrations, refund }
}
