import { describe, expect, test, vi } from 'vitest'
import * as z from 'zod'
import { createMachine } from 'xstate'
import { defineFlow } from '../index.ts'
import {
  createRegistry,
  createRunner,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type HandleRequest,
} from '../runtime.ts'
import { refusalOf } from './testing/engine.ts'
import { createOrders } from './testing/orders.ts'
import { createShop, createShopRegistry, customer, shopRegistrations } from './testing/registry.ts'

const { signal } = new AbortController()

function shopRunner() {
  const { shop, registry } = createShopRegistry()
  return { shop, registry, runner: createRunner({ registry, session: customer }) }
}

const confirming = (more: Partial<HandleRequest> = {}): HandleRequest => ({
  instance: { instanceId: 'flow_1', intentId: 'order.place' },
  event: { type: 'CONFIRM' },
  props: {
    drinks: [{ id: 'latte', name: 'Latte', price: 5 }],
    quantity: 1,
    paymentMethods: [{ id: 'visa' }],
  },
  context: { paymentId: 'visa' },
  state: 'processing',
  idempotencyKey: 'flow_1:CONFIRM:0',
  ...more,
})

const adding = (payload: object) =>
  confirming({
    instance: { instanceId: 'flow_1', intentId: 'list.edit' },
    event: { type: 'ADD', ...payload },
    props: {},
  })

describe('hydrate', () => {
  test('answers with parsed props, from the hydrator or from the entities', async () => {
    const { runner } = shopRunner()
    const request = { intentId: 'order.track', entities: { orderId: '7', extra: 1 }, unmatched: [] }
    expect(await runner.hydrate(request, signal)).toEqual({
      props: { orderId: '7', status: 'brewing' },
    })
    const plain = { intentId: 'order.rush', entities: { ignored: true }, unmatched: [] }
    expect(await runner.hydrate(plain, signal)).toEqual({ props: {} })
  })

  test('says what the Flow shows', async () => {
    const flow = defineFlow({
      intentId: 'note.show',
      meta: { title: 'Show Note', description: 'Shows a note' },
      entities: z.object({ id: z.string() }),
      schema: z.object({ id: z.string() }),
      machine: createMachine({ initial: 'open', states: { open: {} } }),
    })
    const registry = createRegistry({
      name: 'notes',
      version: '1.0.0',
      flows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Show the note'] }),
          hydrator: defineHydrator({
            flow,
            hydrate: ({ entities }) => entities,
            instanceKey: ({ id }) => id,
          }),
        },
      ],
    })
    const request = { intentId: 'note.show', entities: { id: 'n1' }, unmatched: [] }
    expect(await createRunner({ registry }).hydrate(request, signal)).toEqual({
      props: { id: 'n1' },
      instanceKey: 'n1',
    })
  })

  test('refuses what does not parse, and a Flow that is unknown or not for this user', async () => {
    const { registry, runner, shop } = shopRunner()
    const ask = (intentId: string, entities = {}, by = runner) =>
      refusalOf(by.hydrate({ intentId, entities, unmatched: [] }, signal))
    expect(await ask('order.track')).toMatchObject({ code: 'INVALID_ENTITIES' })
    expect(await ask('gone.run')).toMatchObject({ code: 'FLOW_NOT_FOUND' })
    // Without a session it is nobody's
    expect(await ask('order.place', {}, createRunner({ registry }))).toMatchObject({
      code: 'AUTH_REQUIRED',
    })
    shop.readMenu = () => ({ drinks: 'none' })
    expect(await ask('menu.browse')).toMatchObject({ code: 'INVALID_PROPS' })
  })
})

/** A handler for every end of a child, with one end that the Flow declares and one that only its machine knows */
function parentRunner() {
  const received: unknown[] = []
  const flow = defineFlow({
    intentId: 'list.edit',
    meta: { title: 'Edit List', description: 'Adds to a list' },
    schema: z.object({}),
    internalEvents: {
      'done.selected': z.object({ output: z.object({ drinkId: z.string() }) }),
      'done.finished': null,
    },
    machine: createMachine({
      initial: 'open',
      states: {
        open: {
          meta: { child: { intentId: 'menu.browse' } },
          on: { 'done.selected': 'open', 'done.finished': 'open', 'done.dismissed': 'open' },
        },
      },
    }),
  })
  const parents = createRegistry({
    name: 'lists',
    version: '1.0.0',
    flows: [
      {
        flow,
        intent: defineIntent({ flow, examples: ['Add it'] }),
        handlers: defineEventHandlers({
          flow,
          handlers: { 'done.*': ({ event }) => void received.push(event) },
        }),
      },
      ...shopRegistrations(createShop()).filter((other) => other.flow.intentId === 'menu.browse'),
    ],
  })
  const runner = createRunner({ registry: parents })
  const end = (event: HandleRequest['event']) => runner.handle({ ...adding({}), event }, signal)
  return { received, end }
}

describe('handle', () => {
  test('runs the handler with what it is given, and an alias under its own type', async () => {
    const { runner, shop } = shopRunner()
    expect(await runner.handle(confirming(), signal)).toEqual({
      event: { type: 'SUCCESS', orderId: 'order-1' },
    })
    await runner.handle(confirming({ event: { type: 'RETRY' }, idempotencyKey: 'again' }), signal)
    expect(shop.placed).toEqual([
      { paymentId: 'visa', idempotencyKey: 'flow_1:CONFIRM:0' },
      { paymentId: 'visa', idempotencyKey: 'again' },
    ])
    expect(shop.signals).toEqual([signal, signal])
  })

  test('answers nothing for an event without a handler', async () => {
    const { runner } = shopRunner()
    expect(await runner.handle(confirming({ event: { type: 'CANCEL' } }), signal)).toBeUndefined()
  })

  test('refuses an event that the Flow does not have', async () => {
    const { runner } = shopRunner()
    for (const type of ['STEAL', 'SUCCESS', 'toString']) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      expect(await refusalOf(runner.handle(confirming({ event: { type } }), signal))).toMatchObject(
        {
          code: 'INVALID_EVENT',
        },
      )
    }
  })

  test('refuses props and events that do not parse, and a Flow that is not for this user', async () => {
    const { registry, runner, shop } = shopRunner()
    expect(await refusalOf(runner.handle(confirming({ props: {} }), signal))).toMatchObject({
      code: 'INVALID_PROPS',
    })
    const stranger = createRunner({ registry, session: { userId: 'bob' } })
    expect(await refusalOf(stranger.handle(confirming(), signal))).toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(shop.placed).toEqual([])
  })

  test('parses the payload of an event', async () => {
    const received: unknown[] = []
    const events = { ADD: z.object({ what: z.string() }) }
    const flow = defineFlow({
      intentId: 'list.edit',
      meta: { title: 'Edit List', description: 'Adds to a list' },
      schema: z.object({}),
      events,
      machine: createMachine({
        initial: 'open',
        states: { open: { on: { ADD: 'open' } } },
      }),
    })
    const registry = createRegistry({
      name: 'lists',
      version: '1.0.0',
      flows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Add it'] }),
          handlers: defineEventHandlers({
            flow,
            handlers: { ADD: ({ event }) => void received.push(event) },
          }),
        },
      ],
    })
    const runner = createRunner({ registry })
    await runner.handle(adding({ what: 'milk', forged: true }), signal)
    expect(received).toEqual([{ type: 'ADD', what: 'milk' }])
    expect(await refusalOf(runner.handle(adding({}), signal))).toMatchObject({
      code: 'INVALID_PAYLOAD',
    })
  })
})

describe('handle, for the end of a child', () => {
  test('parses what came with it by the schema that the Flow declares', async () => {
    const { end, received } = parentRunner()
    await end({ type: 'done.selected', output: { drinkId: 'latte', price: 0 }, forged: true })
    await end({ type: 'done.finished', output: { drinkId: 'latte' } })
    // Declared nowhere, so its output is all there is to pass on
    await end({ type: 'done.dismissed', output: 'nothing', forged: true })
    expect(received).toEqual([
      { type: 'done.selected', output: { drinkId: 'latte' } },
      { type: 'done.finished' },
      { type: 'done.dismissed', output: 'nothing' },
    ])
  })

  test('refuses one that does not parse, and tells the application', async () => {
    const { end, received } = parentRunner()
    for (const event of [
      { type: 'done.selected' },
      { type: 'done.selected', output: { drinkId: 7 } },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      expect(await refusalOf(end(event))).toMatchObject({
        code: 'INVALID_PAYLOAD',
        cause: {
          message:
            'Flow "list.edit": what came with "done.selected" does not fit its schema in internalEvents',
        },
      })
    }
    expect(received).toEqual([])
  })

  test('refuses one that no state takes, also with a handler for every end', async () => {
    const { end, received } = parentRunner()
    expect(await refusalOf(end({ type: 'done.paid', output: {} }))).toMatchObject({
      code: 'INVALID_EVENT',
    })
    expect(received).toEqual([])
  })
})

test('says which events have a handler, and which Flows only read', () => {
  const { registry, runner } = shopRunner()
  expect(runner.handles('order.place', 'CONFIRM')).toBe(true)
  expect(runner.handles('order.place', 'RETRY')).toBe(true)
  expect(runner.handles('order.place', 'done.selected')).toBe(true)
  expect(runner.handles('order.place', 'done.dismissed')).toBe(false)
  expect(runner.handles('order.place', 'SET_SIZE')).toBe(false)
  expect(runner.handles('gone.run', 'CONFIRM')).toBe(false)
  expect(runner.isReadOnly('order.place')).toBe(false)
  expect(runner.isReadOnly('gone.run')).toBe(false)
  const track = registry.getRegistration('order.track')!
  const reading = createRunner({
    registry: { ...registry, getRegistration: () => ({ ...track, isReadOnly: true }) },
  })
  expect(reading.isReadOnly('order.track')).toBe(true)
})

describe('read', () => {
  test('asks the reader that the Flow names, with the id and the signal', async () => {
    const { registry, orders } = createOrders()
    orders.set('1001', { id: '1001', status: 'ready' })
    const readers = { order: vi.fn<(id: string) => unknown>((id) => orders.get(id)) }
    const runner = createRunner({ registry: { ...registry, readers } })
    const request = { intentId: 'order.track', id: '1001' }
    expect(await runner.read?.(request, signal)).toEqual({ id: '1001', status: 'ready' })
    expect(readers.order).toHaveBeenCalledExactlyOnceWith('1001', { signal })
    expect(await runner.read?.({ ...request, id: '7' }, signal)).toBeUndefined()
  })

  test('answers nothing for a Flow about no record, and refuses one that it does not know', async () => {
    const { runner } = shopRunner()
    expect(await runner.read?.({ intentId: 'order.track', id: '7' }, signal)).toBeUndefined()
    const refused = await refusalOf(runner.read!({ intentId: 'order.steal', id: '7' }, signal))
    expect(refused.code).toBe('FLOW_NOT_FOUND')
  })

  test('reads nothing for a user without the permission', async () => {
    const flow = defineFlow({
      intentId: 'invoice.show',
      meta: { title: 'Invoice', description: 'Shows an invoice' },
      schema: z.object({ invoice: z.string().optional() }),
      machine: createMachine({ initial: 'open', states: { open: {} } }),
      permissions: { roles: ['manager'] },
      about: { record: 'invoice', id: () => '7' },
    })
    const invoice = vi.fn<() => string>(() => 'secret')
    const registry = createRegistry({
      name: 'test',
      version: '1',
      flows: [{ flow, intent: defineIntent({ flow, examples: ['Show the invoice'] }) }],
      readers: { invoice },
    })
    const request = { intentId: 'invoice.show', id: '7' }
    const forCustomer = createRunner({ registry, session: customer })
    expect((await refusalOf(forCustomer.read!(request, signal))).code).toBe('PERMISSION_DENIED')
    expect(invoice).not.toHaveBeenCalled()
    const forManager = createRunner({ registry, session: { userId: 'm', roles: ['manager'] } })
    expect(await forManager.read!(request, signal)).toBe('secret')
  })
})
