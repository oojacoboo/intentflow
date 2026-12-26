import { FlowDefinitionError, FlowError, defineFlow } from '@intentflow/core'
import { createMachine } from 'xstate'
import * as z from 'zod'
import { describe, expect, test } from 'vitest'
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
  type HandlersDefinition,
} from './index.ts'
import {
  browseMenuFlow,
  createShop,
  createShopServer,
  customer,
  placeOrderFlow,
  shopRegistrations,
  trackOrderFlow,
} from './testing/fixtures.ts'

function plainFlow(intentId: string): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: intentId, description: intentId },
    schema: z.object({}),
    machine: createMachine({ initial: 'open', states: { open: {} } }),
  })
  return { flow, intent: defineIntent({ flow, examples: [intentId] }) }
}

const register = (...flows: FlowRegistration[]) =>
  createRegistry({ name: 'test', version: '1.0.0', flows })

const [placeOrder, browseMenu, trackOrder] = shopRegistrations(createShop()) as [
  FlowRegistration,
  FlowRegistration,
  FlowRegistration,
]
const others = shopRegistrations(createShop()).slice(1)

function handlers(entries: HandlersDefinition['handlers']): HandlersDefinition {
  return { flow: placeOrderFlow, handlers: entries }
}

const ids = (flows: { intentId: string }[]) => flows.map(({ intentId }) => intentId)

const pointing = (state: object) => {
  const flow = defineFlow({
    intentId: 'visit.plan',
    meta: { title: 'Plan Visit', description: 'Plan a visit' },
    schema: z.object({}),
    machine: createMachine({
      initial: 'open',
      states: { open: { initial: 'inner', states: { inner: state } } },
    }),
  })
  return { flow, intent: defineIntent({ flow, examples: ['Plan a visit'] }) }
}

const withoutHydrator = ({ entities }: { entities: z.ZodObject }) => {
  const flow = defineFlow({
    intentId: 'bill.show',
    meta: { title: 'Bill', description: 'Show a bill' },
    entities,
    schema: z.object({
      size: z.string(),
      total: z.number(),
      note: z.string().optional(),
      tip: z.number().default(0),
      currency: z.string().catch('USD'),
    }),
    machine: createMachine({ initial: 'open', states: { open: {} } }),
  })
  return { flow, intent: defineIntent({ flow, examples: ['Show my bill'] }) }
}

describe('createRegistry refuses', () => {
  test.each<[string, () => unknown]>([
    ['is registered twice', () => register(browseMenu, browseMenu)],
    ['is already used by', () => register(plainFlow('a.b_c'), plainFlow('a.b.c'))],
    ['is reserved', () => register(plainFlow('dismiss.flow'))],
    ['is reserved', () => register(plainFlow('ask.clarification'))],
    ['is reserved', () => register(plainFlow('event.list'))],
    [
      'intent: belongs to the Flow "order.track"',
      () => register({ ...browseMenu, intent: trackOrder.intent }),
    ],
    [
      'hydrator: belongs to the Flow',
      () => register({ ...browseMenu, hydrator: trackOrder.hydrator }),
    ],
    [
      'handlers: belongs to the Flow',
      () => register({ ...browseMenu, handlers: trackOrder.handlers }),
    ],
    [
      'intent: belongs to another definition with the same intentId',
      () => register({ ...browseMenu, intent: plainFlow('menu.browse').intent }),
    ],
    [
      'Flow "menu.browse": hydrator: must come from',
      () => register({ ...browseMenu, hydrator: (() => ({})) as never }),
    ],
    ['Flow "menu.browse": intent: is required', () => register({ flow: browseMenuFlow } as never)],
    ['flows[1]: must be { flow, intent', () => register(browseMenu, undefined as never)],
    ['flows[0]: must be { flow, intent', () => register({ intent: browseMenu.intent } as never)],
    ['flows: must be a list', () => createRegistry({ name: 'test', version: '1' } as never)],
    [
      'defaultPermissions.auth: must be "anonymous" or "authenticated"',
      () =>
        createRegistry({
          name: 'test',
          version: '1',
          flows: [browseMenu],
          defaultPermissions: { auth: 'authentication' as never },
        }),
    ],
    [
      'schema/properties/total: is required, but is not among the entities',
      () => register(withoutHydrator({ entities: z.object({ size: z.string() }) })),
    ],
    [
      'handlers.SUCCESS: is neither a client event',
      () => register({ ...placeOrder, handlers: handlers({ SUCCESS: () => {} }) }, ...others),
    ],
    [
      'handlers.RETRY: "CONFIRM" has no handler',
      () => register({ ...placeOrder, handlers: handlers({ RETRY: 'CONFIRM' }) }, ...others),
    ],
    [
      'handlers.RETRY: "CANCEL" has no handler',
      () =>
        register(
          {
            ...placeOrder,
            handlers: handlers({ RETRY: 'CANCEL', CANCEL: 'CONFIRM', CONFIRM: () => {} }),
          },
          ...others,
        ),
    ],
    ['intent.disambiguateFrom: "order.track" is not registered', () => register(placeOrder)],
    [
      'Flow "visit.plan": machine.states.open.states.inner.meta.child: "menu.brwse" is not registered',
      () => register(pointing({ meta: { child: { intentId: 'menu.brwse' } } }), browseMenu),
    ],
    [
      'machine.states.open.states.inner.meta.followUp: "menu.brwse" is not registered',
      () => register(pointing({ meta: { followUp: { intentId: 'menu.brwse' } } }), browseMenu),
    ],
    [
      'machine.states.open.states.inner.meta.followUp: "menu.brwse" is not registered',
      () => register(pointing({ meta: { followUp: 'menu.brwse' } }), browseMenu),
    ],
    [
      'handlers.done.slected: no registered Flow ends in the state "slected"',
      () =>
        register({ ...placeOrder, handlers: handlers({ 'done.slected': () => {} }) }, ...others),
    ],
    [
      'handlers.done.confirmed: is not handled by any state of the machine',
      () =>
        register({ ...placeOrder, handlers: handlers({ 'done.confirmed': () => {} }) }, ...others),
    ],
    [
      'handlers.done.sel*: only "done.*" stands for several events',
      () => register({ ...placeOrder, handlers: handlers({ 'done.sel*': () => {} }) }, ...others),
    ],
    [
      'handlers.done.selected.*: only "done.*" stands for several events',
      () =>
        register({ ...placeOrder, handlers: handlers({ 'done.selected.*': () => {} }) }, ...others),
    ],
    [
      'handlers.*: is neither a client event',
      () => register({ ...placeOrder, handlers: handlers({ '*': () => {} }) }, ...others),
    ],
  ])('%s', (message, create) => {
    expect(create).toThrow(FlowDefinitionError)
    expect(create).toThrow(message)
  })
})

test('takes a child and a follow-up that are registered, in any order, and other meta', () => {
  const meta = { child: { intentId: 'menu.browse' }, followUp: 'visit.plan', icon: 'cup' }
  expect(() => register(pointing({ meta }), browseMenu)).not.toThrow()
  expect(() => register(browseMenu, pointing({ meta }))).not.toThrow()
})

test('takes a Flow without a hydrator whose entities can give every required prop', () => {
  const entities = [
    // Whoever leaves an optional one out is asked for it
    z.object({ size: z.string(), total: z.number().optional() }),
    z.looseObject({}),
  ]
  for (const each of entities) {
    expect(() => register(withoutHydrator({ entities: each }))).not.toThrow()
  }
})

test.each<[string, () => unknown]>([
  ['intent.flow: must be a Flow', () => defineIntent({ examples: ['Menu'] } as never)],
  ['hydrator.flow: must be a Flow', () => defineHydrator({ hydrate: () => ({}) } as never)],
  ['hydrator.hydrate: must be', () => defineHydrator({ flow: browseMenuFlow } as never)],
  ['handlers.flow: must be a Flow', () => defineEventHandlers({ handlers: {} } as never)],
])('%s', (message, define) => {
  expect(define).toThrow(FlowDefinitionError)
  expect(define).toThrow(message)
})

test('an intent needs an example', () => {
  expect(() => defineIntent({ flow: browseMenuFlow, examples: [' '] })).toThrow('intent.examples')
})

describe('queries', () => {
  const { registry } = createShopServer()

  test('getFlow and hasFlow', () => {
    expect(registry.getFlow('menu.browse')).toBe(browseMenuFlow)
    expect(registry.getFlow('toString')).toBeUndefined()
    expect(registry.hasFlow('menu.browse')).toBe(true)
    expect(registry.hasFlow('menu.unknown')).toBe(false)
  })

  test('getFlows filters by category, session and active Flow', () => {
    expect(ids(registry.getFlows())).toEqual([
      'order.place',
      'menu.browse',
      'order.track',
      'order.rush',
    ])
    expect(ids(registry.getFlows({ category: 'orders' }))).toEqual(['order.place', 'order.track'])
    expect(ids(registry.getFlows({ category: 'orders', session: {} }))).toEqual(['order.track'])
    expect(ids(registry.getFlows({ activeFlow: 'order.track' }))).not.toContain('order.rush')
    expect(ids(registry.getFlows({ activeFlow: 'order.place' }))).toContain('order.rush')
    expect(registry.getCategories()).toEqual(['orders', 'menu'])
  })

  test('checkPermissions', () => {
    expect(registry.checkPermissions('order.place', customer)).toEqual({ allowed: true })
    expect(registry.checkPermissions('order.place', {})).toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(registry.checkPermissions('order.place', { userId: 'bob' })).toMatchObject({
      code: 'PERMISSION_DENIED',
    })
    expect(() => registry.checkPermissions('menu.unknown', {})).toThrow(FlowError)
  })

  test('defaultPermissions apply to Flows that declare none', () => {
    const strict = createRegistry({
      name: 'strict',
      version: '1',
      defaultPermissions: { auth: 'authenticated' },
      flows: [browseMenu],
    })
    expect(strict.checkPermissions('menu.browse', {})).toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(strict.checkPermissions('menu.browse', { userId: 'ada' })).toEqual({ allowed: true })
  })

  test('search ranks the Flow it names first', () => {
    const search = (query: string) => ids(registry.search(query).map(({ flow }) => flow))
    expect(search('track my orders')[0]).toBe('order.track')
    expect(search('menu')[0]).toBe('menu.browse')
    expect(search('brow')).toEqual(['menu.browse'])
    expect(search('order')).toEqual(expect.arrayContaining(['order.place', 'order.track']))
    expect(search('the')).toEqual([])
    expect(search('helicopter')).toEqual([])
    expect(ids(registry.search('order', { session: {} }).map(({ flow }) => flow))).not.toContain(
      'order.place',
    )
  })

  test('toToolDefinitions describes the Flows the session may start now', () => {
    const tools = registry.toToolDefinitions({ session: customer })
    expect(tools.map(({ name }) => name)).toEqual(['order_place', 'menu_browse', 'order_track'])
    expect(registry.toToolDefinitions({ session: {} }).map(({ name }) => name)).not.toContain(
      'order_place',
    )
    expect(
      registry
        .toToolDefinitions({ session: customer, activeFlow: 'order.place' })
        .map(({ name }) => name),
    ).toContain('order_rush')

    const [tool] = tools
    expect(tool).toMatchObject({
      intentId: 'order.place',
      title: 'Place Order',
      inputSchema: {
        type: 'object',
        properties: { size: { type: 'string', enum: ['small', 'medium', 'large'] } },
      },
    })
    expect(tool?.description).toBe(
      [
        'Place Order: Order drinks for pickup',
        'Can: Choose a payment method',
        'Cannot: Pickup only',
        'Not to be confused with: order_track',
        'Example requests: Order a large latte | I want to buy two espressos',
      ].join('\n'),
    )
    expect(JSON.parse(JSON.stringify(tools))).toEqual(tools)
  })

  test('resolveToolName', () => {
    expect(registry.resolveToolName('order_place')).toBe('order.place')
    expect(registry.resolveToolName('order.place')).toBeUndefined()
  })

  test('toCapabilityManifest', () => {
    const manifest = registry.toCapabilityManifest({ session: {} })
    expect(manifest).toMatchObject({ name: 'coffee-shop', version: '1.0.0' })
    expect(ids(manifest.flows)).toEqual(['menu.browse', 'order.track', 'order.rush'])
    expect(registry.toCapabilityManifest().flows[0]).toEqual({
      intentId: 'order.place',
      title: 'Place Order',
      description: 'Order drinks for pickup',
      version: '1.2.0',
      category: 'orders',
      displayMode: 'fullscreen',
      examples: ['Order a large latte', 'I want to buy two espressos'],
      capabilities: ['Choose a payment method'],
      limitations: ['Pickup only'],
    })
  })

  test('cannot be changed', () => {
    expect(Object.isFrozen(registry)).toBe(true)
    expect(trackOrderFlow.intentId).toBe('order.track')
  })
})
