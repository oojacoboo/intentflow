import { EventType } from '@ag-ui/core'
import { EventSchemas } from '@ag-ui/core/schemas'
import {
  clientMessageSchema,
  defineFlow,
  FlowDefinitionError,
  FlowError,
  type FlowSnapshot,
} from '@intentflow/core'
import {
  Ajv2020,
  type AnySchemaObject,
  type ErrorObject,
  type ValidateFunction,
} from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { describe, expect, test } from 'vitest'
import { createMachine } from 'xstate'
import * as z from 'zod'
import {
  A2UI_ACTION_NAME,
  A2UI_ACTIVITY_TYPE,
  a2uiActionToClientMessage,
  a2uiComponentName,
  flowsToA2uiCatalog,
  flowSnapshotToA2ui,
  type A2uiCatalog,
} from '../a2ui.ts'
import { createRegistry, defineHydrator, defineIntent, type FlowRegistration } from '../index.ts'
import {
  collect,
  createShopServer,
  customer,
  lastSnapshot,
  snapshotsIn,
  thread,
} from '../testing/fixtures.ts'
import agentToRenderer from './fixtures/agent_to_renderer.json' with { type: 'json' }
import catalogDefinition from './fixtures/catalog_definition.json' with { type: 'json' }
import commonTypes from './fixtures/common_types.json' with { type: 'json' }
import rendererToAgent from './fixtures/renderer_to_agent.json' with { type: 'json' }
import { runA2uiAgent } from './host-example.test-d.ts'

const catalogId = 'https://example.com/flows.json'

// Not strict, because the official schemas use keywords of their own, such as returnType
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)
ajv.addSchema(commonTypes)
// A catalog names the common types relative to itself; renderers know them by that file name
ajv.addSchema({ ...commonTypes, $id: 'https://example.com/common_types.json' })

const isCatalog = ajv.compile(catalogDefinition)
const isAgentMessage = ajv.compile(agentToRenderer)
const isRendererMessage = ajv.compile(rendererToAgent)

function errorsOf(validate: ValidateFunction, value: unknown): ErrorObject[] {
  return validate(value) ? [] : (validate.errors ?? [])
}

/** Validates a component the way a renderer does, against the catalog it names */
function componentValidator(catalog: A2uiCatalog): ValidateFunction {
  ajv.removeSchema(catalogId)
  ajv.addSchema(catalog as AnySchemaObject)
  return ajv.compile({ $ref: `${catalogId}#/$defs/anyComponent` })
}

function flowWith(intentId: string, schema: z.ZodObject = z.object({})): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: 'Test', description: 'A Flow under test' },
    schema,
    machine: createMachine({ initial: 'open', states: { open: {} } }),
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: ['test'] }),
    hydrator: defineHydrator({ flow, hydrate: () => ({}) }),
  }
}

const catalogOf = (...flows: FlowRegistration[]) =>
  flowsToA2uiCatalog(createRegistry({ name: 'test', version: '1.0.0', flows }), catalogId)

/** What the renderer sends when a Flow component dispatches an event */
const actionOn = (surfaceId: string, context: Record<string, unknown>) => ({
  name: A2UI_ACTION_NAME,
  surfaceId,
  sourceComponentId: 'root',
  timestamp: '2026-01-01T09:00:00.123Z',
  context,
})

describe('a2uiComponentName', () => {
  test.each([
    ['order.place', 'OrderPlace'],
    ['order.quick_buy', 'OrderQuickBuy'],
    ['shop2.menu.browse', 'Shop2MenuBrowse'],
    ['order_.place__now', 'OrderPlaceNow'],
  ])('%s becomes %s', (intentId, name) => {
    expect(a2uiComponentName(intentId)).toBe(name)
  })

  test.each(['', 'surface', 'order-place', '1.place'])('refuses %j', (intentId) => {
    expect(() => a2uiComponentName(intentId)).toThrow(FlowDefinitionError)
  })
})

describe('flowsToA2uiCatalog', () => {
  test('describes every Flow in a valid catalog', () => {
    const catalog = flowsToA2uiCatalog(createShopServer().registry, catalogId)
    expect(errorsOf(isCatalog, catalog)).toEqual([])
    expect(Object.keys(catalog.components)).toEqual([
      'OrderPlace',
      'MenuBrowse',
      'OrderTrack',
      'OrderRush',
    ])
    expect(catalog).toMatchObject({ catalogId, protocolVersion: '1.0', title: 'coffee-shop' })
    expect(catalog.components.OrderTrack).toEqual({
      type: 'object',
      title: 'Track Order',
      description: 'Show where an order is',
      allowedParents: ['Surface'],
      properties: {
        component: { const: 'OrderTrack' },
        props: {
          anyOf: [
            {
              type: 'object',
              properties: { orderId: { type: 'string' }, status: { type: 'string' } },
              required: ['orderId', 'status'],
            },
            { $ref: 'common_types.json#/$defs/DataBinding' },
          ],
        },
        state: { $ref: 'common_types.json#/$defs/DynamicValue' },
        context: { $ref: 'common_types.json#/$defs/DynamicValue' },
      },
      required: ['component', 'props', 'state', 'context'],
    })
  })

  test('is valid without any Flow', () => {
    const catalog = catalogOf()
    expect(errorsOf(isCatalog, catalog)).toEqual([])
    expect(componentValidator(catalog)({ id: 'root', component: 'OrderPlace' })).toBe(false)
  })

  test('a component must have the props of its Flow', () => {
    const isComponent = componentValidator(
      flowsToA2uiCatalog(createShopServer().registry, catalogId),
    )
    const component = { id: 'root', component: 'OrderTrack', state: 'viewing', context: {} }
    expect(
      errorsOf(isComponent, { ...component, props: { orderId: 'o1', status: 'ready' } }),
    ).toEqual([])
    expect(isComponent({ ...component, props: { orderId: 1 } })).toBe(false)
    expect(isComponent({ ...component, component: 'OrderEat', props: {} })).toBe(false)
  })

  test('puts a named schema wherever it is used', () => {
    const money = z.object({ amount: z.number() }).meta({ id: 'shop/money' })
    const line = z.object({ price: money }).meta({ id: 'line' })
    const schema = z.object({ lines: z.array(line), total: money.optional(), $ref: z.string() })
    const catalog = catalogOf(flowWith('cart.view', schema.meta({ id: 'cart' })))
    expect(errorsOf(isCatalog, catalog)).toEqual([])
    expect(JSON.stringify(catalog)).not.toContain('shop/money')

    const isComponent = componentValidator(catalog)
    const component = { id: 'root', component: 'CartView', state: 'open', context: {} }
    const props = { lines: [{ price: { amount: 2 } }], total: { amount: 2 }, $ref: 'x' }
    expect(errorsOf(isComponent, { ...component, props })).toEqual([])
    expect(isComponent({ ...component, props: { ...props, lines: [{ price: 2 }] } })).toBe(false)
    expect(isComponent({ ...component, props: { ...props, total: { amount: '2' } } })).toBe(false)
  })

  test('refuses two Flows with one component name', () => {
    expect(() => catalogOf(flowWith('order.place'), flowWith('order.place_'))).toThrow(
      'Flow "order.place_": intentId: the A2UI component name "OrderPlace" is already used by "order.place"',
    )
  })

  const comment = z.object({
    get replies() {
      return z.array(comment)
    },
  })
  type Folder = { folders: Folder[] }
  const folder: z.ZodType<Folder> = z.lazy(() => z.object({ folders: z.array(folder) }))
  const named = z
    .object({
      get next() {
        return named.optional()
      },
    })
    .meta({ id: 'named' })

  test.each([
    ['itself', comment],
    ['a prop', z.object({ folder })],
    ['a named schema', named],
  ])('refuses a schema that is recursive in %s', (_where, schema) => {
    const register = () => catalogOf(flowWith('tree.view', schema as z.ZodObject))
    expect(register).toThrow(FlowDefinitionError)
    expect(register).toThrow(
      'Flow "tree.view": schema: an A2UI catalog cannot hold it: it is recursive',
    )
  })

  test('refuses a schema that JSON Schema cannot express', () => {
    // defineFlow refuses it as well, so this one is made by hand
    const { flow } = flowWith('day.pick')
    const dated = { ...flow, schema: z.object({ day: z.date() }) }
    const register = () =>
      catalogOf({
        flow: dated,
        intent: defineIntent({ flow: dated, examples: ['test'] }),
        hydrator: defineHydrator({ flow: dated, hydrate: () => ({ day: new Date() }) }),
      })
    expect(register).toThrow(FlowDefinitionError)
    expect(register).toThrow(/^Flow "day\.pick": schema: an A2UI catalog cannot hold it: .*date/i)
  })
})

/** The surface of an instance of order.place */
const surfaceOf = ({ instanceId, props, state, context }: FlowSnapshot) => ({
  version: '1.0',
  createSurface: {
    surfaceId: instanceId,
    catalogId,
    components: [
      {
        id: 'root',
        component: 'OrderPlace',
        props: { '@path': '/props' },
        state: { '@path': '/state' },
        context: { '@path': '/context' },
      },
    ],
    dataModel: { props, state, context },
  },
})

/** The one message for a snapshot, once A2UI and AG-UI both accept it */
function messageFor(snapshot: FlowSnapshot) {
  const content = flowSnapshotToA2ui(snapshot, catalogId)
  expect(content.a2ui_operations).toHaveLength(1)
  expect(errorsOf(isAgentMessage, content.a2ui_operations[0])).toEqual([])
  EventSchemas.parse({
    type: 'ACTIVITY_SNAPSHOT',
    messageId: `a2ui-${snapshot.instanceId}`,
    activityType: A2UI_ACTIVITY_TYPE,
    content,
    replace: true,
  })
  return content.a2ui_operations[0]
}

describe('flowSnapshotToA2ui', () => {
  test('sends the whole surface while the instance is active and when it is done', async () => {
    const { open, send } = createShopServer()
    const active = await open('order.place')
    expect(active.status).toBe('active')
    expect(messageFor(active)).toEqual(surfaceOf(active))

    const outputs = await send(active.instanceId, 'CONFIRM')
    expect(snapshotsIn(outputs).map(({ state }) => state)).toEqual(['processing', 'confirmed'])
    const done = lastSnapshot(outputs, 'order.place')
    expect(done.status).toBe('done')
    expect(messageFor(done)).toEqual(surfaceOf(done))
  })

  test('deletes the surface of a dismissed instance', async () => {
    const { open, flows } = createShopServer()
    const { instanceId } = await open('order.place')
    const outputs = await collect(
      flows.dismiss({ instanceId, eventId: 'close', session: customer, threadId: thread }),
    )
    const dismissed = lastSnapshot(outputs, 'order.place')
    expect(dismissed.status).toBe('dismissed')
    expect(messageFor(dismissed)).toEqual({
      version: '1.0',
      deleteSurface: { surfaceId: instanceId },
    })
  })

  test('carries a nested state', async () => {
    const snapshot = await createShopServer().open('order.place')
    const nested = { ...snapshot, state: { review: { payment: 'choosing' } } }
    expect(messageFor(nested)).toEqual(surfaceOf(nested))
  })

  test('the component it sends is one of the catalog, and so is its content', async () => {
    const { open, registry } = createShopServer()
    const isComponent = componentValidator(flowsToA2uiCatalog(registry, catalogId))
    const [message] = flowSnapshotToA2ui(await open('order.place'), catalogId).a2ui_operations
    if (!message || !('createSurface' in message)) throw new Error('expected a surface')
    const { components, dataModel } = message.createSurface
    expect(errorsOf(isComponent, components[0])).toEqual([])
    expect(errorsOf(isComponent, { ...components[0], ...dataModel })).toEqual([])
  })
})

describe('a2uiActionToClientMessage', () => {
  test('brings a click back to the machine, once', async () => {
    const { open, flows, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const perform = async (context: Record<string, unknown>) => {
      const action = actionOn(instanceId, context)
      expect(errorsOf(isRendererMessage, { version: '1.0', action })).toEqual([])
      const message = a2uiActionToClientMessage(action)
      expect(clientMessageSchema.parse(message)).toEqual(message)
      const { type: _type, ...input } = message
      const outputs = await collect(flows.send({ ...input, session: customer, threadId: thread }))
      return lastSnapshot(outputs, 'order.place')
    }

    const chosen = await perform({ event: 'SELECT_PAYMENT', payload: { id: 'cash' } })
    expect(chosen.context.paymentId).toBe('cash')
    expect((await perform({ event: 'CONFIRM' })).state).toBe('confirmed')
    expect((await perform({ event: 'CONFIRM' })).state).toBe('confirmed')
    expect(shop.placed).toHaveLength(1)
  })

  test('two choices in the same second are two events; one sent again is not', async () => {
    const { open, flows } = createShopServer()
    const { instanceId } = await open('order.place')
    const choose = async (size: string) => {
      const action = {
        ...actionOn(instanceId, { event: 'SET_SIZE', payload: { size } }),
        timestamp: '2026-06-02T08:57:23Z',
      }
      const { type: _type, ...input } = a2uiActionToClientMessage(action)
      const outputs = await collect(flows.send({ ...input, session: customer, threadId: thread }))
      return lastSnapshot(outputs, 'order.place')
    }

    const large = await choose('large')
    const small = await choose('small')
    expect(small).toMatchObject({ revision: large.revision + 1, context: { size: 'small' } })
    expect((await choose('small')).revision).toBe(small.revision)
  })

  test('names the event after the action, and the payload cannot change it', () => {
    const payload = { type: 'CANCEL', id: 'cash' }
    expect(a2uiActionToClientMessage(actionOn('i1', { event: 'SELECT_PAYMENT', payload }))).toEqual(
      {
        type: 'event',
        instanceId: 'i1',
        eventId: '2026-01-01T09:00:00.123Z root SELECT_PAYMENT {"type":"CANCEL","id":"cash"}',
        event: { type: 'SELECT_PAYMENT', id: 'cash' },
      },
    )
  })

  test('keeps the eventId a component gives, and takes a null payload for none', () => {
    const context = { event: 'CONFIRM', payload: null, eventId: 'click-1' }
    expect(a2uiActionToClientMessage(actionOn('i1', context))).toEqual({
      type: 'event',
      instanceId: 'i1',
      eventId: 'click-1',
      event: { type: 'CONFIRM' },
    })
  })

  test.each<[string, unknown, string]>([
    ['nothing', undefined, ''],
    ['another action', { ...actionOn('i1', { event: 'CONFIRM' }), name: 'submitForm' }, 'name'],
    ['no surface', actionOn('', { event: 'CONFIRM' }), 'surfaceId'],
    ['no event', actionOn('i1', {}), 'context.event'],
    ['an empty event', actionOn('i1', { event: '' }), 'context.event'],
    [
      'a payload that is no object',
      actionOn('i1', { event: 'A', payload: 'x' }),
      'context.payload',
    ],
  ])('refuses %s', (_what, action, path) => {
    let thrown: unknown
    try {
      a2uiActionToClientMessage(action)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(FlowError)
    expect(thrown).toMatchObject({ code: 'INVALID_MESSAGE', details: { issues: [{ path }] } })
  })
})

test('the host example sends a click to the Flow, not the last message, and answers with surfaces', async () => {
  const { flows, open, shop } = createShopServer()
  const { instanceId } = await open('order.place')
  const input = {
    threadId: thread,
    runId: 'r1',
    messages: [{ id: 'm1', role: 'user' as const, content: 'show me the menu' }],
    tools: [],
    context: [],
  }
  const click = { a2uiAction: { userAction: actionOn(instanceId, { event: 'CONFIRM' }) } }
  const events = await collect(
    runA2uiAgent(flows, { ...input, forwardedProps: click }, customer, catalogId),
  )
  for (const event of events) EventSchemas.parse(event)
  expect(shop.placed).toHaveLength(1)

  const surfaces = events.flatMap((event) =>
    event.type === EventType.ACTIVITY_SNAPSHOT && event.activityType === A2UI_ACTIVITY_TYPE
      ? [event]
      : [],
  )
  expect(surfaces.map(({ messageId }) => messageId)).toEqual([
    `a2ui-surface-${instanceId}`,
    `a2ui-surface-${instanceId}`,
  ])
  expect(surfaces.at(-1)?.content).toMatchObject({
    a2ui_operations: [{ createSurface: { dataModel: { state: 'confirmed' } } }],
  })

  const prompted = await collect(runA2uiAgent(flows, input, customer, catalogId))
  expect(prompted).toContainEqual(expect.objectContaining({ toolCallName: 'menu_browse' }))
})
