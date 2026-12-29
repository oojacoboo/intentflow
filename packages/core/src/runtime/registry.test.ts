import { createMachine } from 'xstate'
import * as z from 'zod'
import { describe, expect, test } from 'vitest'
import { FlowDefinitionError, FlowError, defineFlow } from '../index.ts'
import {
  createRegistry,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
  type HandlersDefinition,
} from '../runtime.ts'
import {
  browseMenuFlow,
  createShop,
  createShopRegistry,
  customer,
  placeOrderFlow,
  shopRegistrations,
  trackOrderFlow,
} from './testing/registry.ts'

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

const noteWith = (more: Partial<Parameters<typeof defineFlow>[0]>) => {
  const flow = defineFlow({
    intentId: 'note.write',
    meta: { title: 'Note', description: 'Write a note' },
    schema: z.object({}),
    machine: createMachine({
      initial: 'open',
      states: { open: { on: { SAVE: 'saved' } }, saved: { type: 'final' } },
    }),
    events: { SAVE: null },
    ...more,
  } as Parameters<typeof defineFlow>[0])
  return { flow, intent: defineIntent({ flow, examples: ['Write a note'] }) }
}

describe('a Flow about a record', () => {
  const note = noteWith({
    schema: z.object({ note: z.string().optional() }),
    about: { record: 'note', id: (): string => '7' },
  } as object)
  const registerWith = (readers?: object) => () =>
    createRegistry({ name: 'test', version: '1', flows: [note, browseMenu], readers } as never)

  test.each<[string, object | undefined]>([
    ['without readers', undefined],
    ['without a reader for that record', { order: () => ({}) }],
    ['with something else than a function', { note: {} }],
  ])('is refused %s', (_what, readers) => {
    expect(registerWith(readers)).toThrow(FlowDefinitionError)
    expect(registerWith(readers)).toThrow(
      'Flow "note.write": about.record: the registry has no reader for "note"',
    )
  })

  test('is refused also when the record has the name of what every object has', () => {
    const flow = defineFlow({
      intentId: 'text.show',
      meta: { title: 'Text', description: 'Show a text' },
      schema: z.object({ toString: z.string().optional() }),
      machine: createMachine({ initial: 'open', states: { open: {} } }),
      about: { record: 'toString', id: () => '7' },
    })
    const text = { flow, intent: defineIntent({ flow, examples: ['Show a text'] }) }
    expect(() => register(text)).toThrow('no reader for "toString"')
  })

  test('is taken with one, and a reader that no Flow uses is allowed', () => {
    const readers = { note: () => 'Hello', invoice: () => ({}) }
    const registry = registerWith(readers)()
    expect(registry.readers).toEqual(readers)
    expect(Object.isFrozen(registry.readers)).toBe(true)
    expect(register(browseMenu).readers).toEqual({})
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

const browsingWith = (more: object) =>
  defineIntent({ flow: browseMenuFlow, examples: ['Menu'], ...more })

test.each<[string, object]>([
  ['intent.minimumConfidence: must be between 0 and 1', { minimumConfidence: 70 }],
  ['intent.minimumConfidence: must be between 0 and 1', { minimumConfidence: -0.1 }],
  ['intent.minimumConfidence: must be between 0 and 1', { minimumConfidence: Number.NaN }],
  ['intent.whenUnmatched: must be one of ask, proceed', { whenUnmatched: 'aks' }],
])('%s (%o)', (message, limits) => {
  expect(() => browsingWith(limits)).toThrow(FlowDefinitionError)
  expect(() => browsingWith(limits)).toThrow(message)
})

test('an intent keeps the limits it was given, and says nothing of others', () => {
  const limits = { minimumConfidence: 0, whenUnmatched: 'proceed' } as const
  expect(browsingWith(limits)).toMatchObject(limits)
  expect(Object.keys(browsingWith({}))).not.toEqual(
    expect.arrayContaining([expect.stringMatching(/^(?:minimumConfidence|whenUnmatched)$/)]),
  )
})

describe('names that a model needs to say how well its request fits', () => {
  test.each<[string, Parameters<typeof noteWith>[0]]>([
    [
      'entities/properties/unmatched: is reserved',
      { entities: z.object({ unmatched: z.string().optional() }) },
    ],
    [
      'entities/properties/confidence: is reserved',
      { entities: z.object({ confidence: z.number().optional() }) },
    ],
    [
      'events.SAVE/properties/confidence: is reserved',
      { events: { SAVE: z.object({ confidence: z.number() }) } },
    ],
    [
      'events.SAVE/properties/unmatched: is reserved',
      { events: { SAVE: z.object({ unmatched: z.array(z.string()) }) } },
    ],
    [
      'entities/properties/replaces: is reserved',
      { entities: z.object({ replaces: z.string().optional() }) },
    ],
  ])('%s', (message, more) => {
    const create = () => register(noteWith(more))
    expect(create).toThrow(FlowDefinitionError)
    expect(create).toThrow(message)
  })

  test('`replaces` is free in an event, whose tool has no such field', () => {
    const events = { SAVE: z.object({ replaces: z.string() }) }
    expect(register(noteWith({ events })).hasFlow('note.write')).toBe(true)
  })

  test('are free inside a field, and in the props', () => {
    const inside = z.object({
      guess: z.object({ confidence: z.number(), replaces: z.string() }).optional(),
    })
    const create = () =>
      register({
        ...noteWith({
          entities: inside,
          events: { SAVE: inside },
          schema: z.object({ confidence: z.number().optional() }),
        }),
      })
    expect(create).not.toThrow()
  })
})

describe('queries', () => {
  const { registry } = createShopRegistry()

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
