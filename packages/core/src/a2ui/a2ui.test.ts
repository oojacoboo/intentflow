import addFormats from 'ajv-formats'
import {
  Ajv2020,
  type AnySchemaObject,
  type ErrorObject,
  type ValidateFunction,
} from 'ajv/dist/2020.js'
import { describe, expect, test } from 'vitest'
import { createMachine } from 'xstate'
import * as z from 'zod'
import {
  A2UI_ACTION_NAME,
  a2uiActionToEvent,
  a2uiComponentName,
  flowsToA2uiCatalog,
  flowSnapshotToA2ui,
  type A2uiCatalog,
} from '../a2ui.ts'
import { defineFlow, FlowDefinitionError, type FlowSnapshot } from '../index.ts'
import { createRegistry, defineHydrator, defineIntent, type FlowRegistration } from '../runtime.ts'
import { createShopRegistry } from '../runtime/testing/registry.ts'
import agentToRenderer from './fixtures/agent_to_renderer.json' with { type: 'json' }
import catalogDefinition from './fixtures/catalog_definition.json' with { type: 'json' }
import commonTypes from './fixtures/common_types.json' with { type: 'json' }
import rendererToAgent from './fixtures/renderer_to_agent.json' with { type: 'json' }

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
    const catalog = flowsToA2uiCatalog(createShopRegistry().registry, catalogId)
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
      flowsToA2uiCatalog(createShopRegistry().registry, catalogId),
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

/** The one message for a snapshot, once A2UI accepts it */
function messageFor(snapshot: FlowSnapshot) {
  const content = flowSnapshotToA2ui(snapshot, catalogId)
  expect(content.a2ui_operations).toHaveLength(1)
  expect(errorsOf(isAgentMessage, content.a2ui_operations[0])).toEqual([])
  return content.a2ui_operations[0]
}

const snapshot: FlowSnapshot = {
  v: 1,
  instanceId: 'i1',
  intentId: 'order.place',
  title: 'Place Order',
  revision: 1,
  status: 'active',
  state: 'review',
  context: { paymentId: 'visa', size: 'medium', orderId: null, errorMessage: null },
  tags: [],
  events: ['CONFIRM'],
  props: {
    drinks: [{ id: 'latte', name: 'Latte', price: 5 }],
    quantity: 1,
    paymentMethods: [{ id: 'visa' }],
  },
  displayMode: 'fullscreen',
  dismissable: true,
  updatedAt: '2026-01-01T09:00:00.000Z',
}

describe('flowSnapshotToA2ui', () => {
  test.each<[string, Partial<FlowSnapshot>]>([
    ['active', {}],
    ['done', { status: 'done', state: 'confirmed', events: [] }],
    ['in a nested state', { state: { review: { payment: 'choosing' } } }],
  ])('sends the whole surface of an instance that is %s', (_what, change) => {
    const changed = { ...snapshot, ...change }
    expect(messageFor(changed)).toEqual(surfaceOf(changed))
  })

  test('deletes the surface of a dismissed instance', () => {
    expect(messageFor({ ...snapshot, status: 'dismissed' })).toEqual({
      version: '1.0',
      deleteSurface: { surfaceId: 'i1' },
    })
  })

  test('the component it sends is one of the catalog, and so is its content', () => {
    const isComponent = componentValidator(
      flowsToA2uiCatalog(createShopRegistry().registry, catalogId),
    )
    const [message] = flowSnapshotToA2ui(snapshot, catalogId).a2ui_operations
    if (!message || !('createSurface' in message)) throw new Error('expected a surface')
    const { components, dataModel } = message.createSurface
    expect(errorsOf(isComponent, components[0])).toEqual([])
    expect(errorsOf(isComponent, { ...components[0], ...dataModel })).toEqual([])
  })
})

describe('a2uiActionToEvent', () => {
  test('names the event after the action, and the payload cannot change it', () => {
    const payload = { type: 'CANCEL', id: 'cash' }
    const action = actionOn('i1', { event: 'SELECT_PAYMENT', payload })
    expect(errorsOf(isRendererMessage, { version: '1.0', action })).toEqual([])
    expect(a2uiActionToEvent(action)).toEqual({
      instanceId: 'i1',
      event: { type: 'SELECT_PAYMENT', id: 'cash' },
    })
  })

  test.each<[string, Record<string, unknown>]>([
    ['no payload', { event: 'CONFIRM' }],
    ['a null payload', { event: 'CONFIRM', payload: null }],
  ])('takes %s for an event without one', (_what, context) => {
    expect(a2uiActionToEvent(actionOn('i1', context))).toEqual({
      instanceId: 'i1',
      event: { type: 'CONFIRM' },
    })
  })

  test.each<[string, unknown]>([
    ['nothing', undefined],
    ['another action', { ...actionOn('i1', { event: 'CONFIRM' }), name: 'submitForm' }],
    ['no surface', actionOn('', { event: 'CONFIRM' })],
    ['no event', actionOn('i1', {})],
    ['an empty event', actionOn('i1', { event: '' })],
    ['a payload that is no object', actionOn('i1', { event: 'A', payload: 'x' })],
  ])('gives nothing for %s', (_what, action) => {
    expect(a2uiActionToEvent(action)).toBeUndefined()
  })
})
