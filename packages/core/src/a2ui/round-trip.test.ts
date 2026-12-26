import addFormats from 'ajv-formats'
import {
  Ajv2020,
  type AnySchemaObject,
  type ErrorObject,
  type ValidateFunction,
} from 'ajv/dist/2020.js'
import { expect, test } from 'vitest'
import {
  A2UI_ACTION_NAME,
  a2uiActionToEvent,
  flowsToA2uiCatalog,
  flowSnapshotToA2ui,
} from '../a2ui.ts'
import type { FlowSnapshot } from '../index.ts'
import { createShopEngine, lastOf, refusalOf } from '../runtime/testing/engine.ts'
import agentToRenderer from './fixtures/agent_to_renderer.json' with { type: 'json' }
import commonTypes from './fixtures/common_types.json' with { type: 'json' }
import rendererToAgent from './fixtures/renderer_to_agent.json' with { type: 'json' }

// The Flows here come from an engine. What a snapshot or a catalog becomes by itself is in a2ui.test.ts

const catalogId = 'https://example.com/flows.json'

// Not strict, because the official schemas use keywords of their own, such as returnType
const ajv = new Ajv2020({ strict: false, allErrors: true })
addFormats.default(ajv)
ajv.addSchema(commonTypes)
// A catalog names the common types relative to itself; renderers know them by that file name
ajv.addSchema({ ...commonTypes, $id: 'https://example.com/common_types.json' })

const isAgentMessage = ajv.compile(agentToRenderer)
const isRendererMessage = ajv.compile(rendererToAgent)

function errorsOf(validate: ValidateFunction, value: unknown): ErrorObject[] {
  return validate(value) ? [] : (validate.errors ?? [])
}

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
  const { a2ui_operations: operations } = flowSnapshotToA2ui(snapshot, catalogId)
  expect(operations).toHaveLength(1)
  expect(errorsOf(isAgentMessage, operations[0])).toEqual([])
  return operations[0]
}

test('the whole surface is sent while the Flow is active and when it is done', async () => {
  const { open, followSend } = createShopEngine()
  const active = await open('order.place')
  expect(active.status).toBe('active')
  expect(messageFor(active)).toEqual(surfaceOf(active))

  const { changes } = await followSend(active.instanceId, 'CONFIRM')
  expect(changes.map(({ state }) => state)).toEqual(['processing', 'confirmed'])
  for (const snapshot of changes) expect(messageFor(snapshot)).toEqual(surfaceOf(snapshot))
  expect(changes.at(-1)?.status).toBe('done')
})

test('the surface of a Flow that is dismissed is deleted', async () => {
  const { open, followDismiss } = createShopEngine()
  const { instanceId } = await open('order.place')
  const dismissed = lastOf(await followDismiss(instanceId), 'order.place')
  expect(dismissed.status).toBe('dismissed')
  expect(messageFor(dismissed)).toEqual({
    version: '1.0',
    deleteSurface: { surfaceId: instanceId },
  })
})

test('the component that is sent is one of the catalog, and so is its content', async () => {
  const { open, registry } = createShopEngine()
  ajv.addSchema(flowsToA2uiCatalog(registry, catalogId) as AnySchemaObject)
  const isComponent = ajv.compile({ $ref: `${catalogId}#/$defs/anyComponent` })
  const [message] = flowSnapshotToA2ui(await open('order.place'), catalogId).a2ui_operations
  if (!message || !('createSurface' in message)) throw new Error('expected a surface')
  const { components, dataModel } = message.createSurface
  expect(errorsOf(isComponent, components[0])).toEqual([])
  expect(errorsOf(isComponent, { ...components[0], ...dataModel })).toEqual([])
})

test('a click comes back to the machine, and a second one places no second order', async () => {
  const { open, engine, shop } = createShopEngine()
  const { instanceId } = await open('order.place')
  const perform = (context: Record<string, unknown>) => {
    const action = {
      name: A2UI_ACTION_NAME,
      surfaceId: instanceId,
      sourceComponentId: 'root',
      timestamp: '2026-01-01T09:00:00.123Z',
      context,
    }
    expect(errorsOf(isRendererMessage, { version: '1.0', action })).toEqual([])
    return engine.send(a2uiActionToEvent(action)!)
  }

  const chosen = await perform({ event: 'SELECT_PAYMENT', payload: { id: 'cash' } })
  expect(chosen.context.paymentId).toBe('cash')
  expect((await perform({ event: 'CONFIRM' })).state).toBe('confirmed')
  expect(await refusalOf(perform({ event: 'CONFIRM' }))).toMatchObject({
    code: 'INVALID_TRANSITION',
  })
  expect(shop.placed).toEqual([{ paymentId: 'cash', idempotencyKey: `${instanceId}:CONFIRM:0` }])
})
