import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import type { FlowSnapshot } from '../../index.ts'
import { createShopRegistry } from '../testing/registry.ts'
import { createDescriber } from './describe.ts'

const { registry } = createShopRegistry()

const orderOf = (instanceId: string, more: Partial<FlowSnapshot> = {}): FlowSnapshot => ({
  v: 1,
  instanceId,
  intentId: 'order.place',
  title: 'Place Order',
  revision: 1,
  status: 'active',
  state: 'review',
  context: { paymentId: 'visa' },
  tags: [],
  events: ['SET_SIZE', 'CONFIRM'],
  props: { quantity: 1 },
  displayMode: 'inline',
  dismissable: true,
  updatedAt: '2026-01-01T09:00:00.000Z',
  ...more,
})

const describerOf = (includeData: boolean) =>
  createDescriber({
    registry,
    includeData,
    isOnlyForUser: ({ instanceId }, type) => instanceId === 'one' && type === 'CONFIRM',
  })

describe('createDescriber', () => {
  test('describes a Flow with its events, and marks those that only the user may send', () => {
    expect(describerOf(true).describe(orderOf('one'), 'open')).toEqual({
      instanceId: 'one',
      title: 'Place Order',
      tool: 'order_place',
      status: 'open',
      state: 'review',
      events: [
        {
          type: 'SET_SIZE',
          payload: {
            type: 'object',
            properties: { size: { type: 'string', enum: ['small', 'medium', 'large'] } },
            required: ['size'],
          },
        },
        { type: 'CONFIRM', onlyUser: true },
      ],
      data: { props: { quantity: 1 }, context: { paymentId: 'visa' } },
    })
  })

  test('says nothing of the title of an event, which is for the user', () => {
    const flow = registry.getFlow('order.place')!
    const CONFIRM = z.object({}).meta({ title: 'Place this order' })
    const own = createDescriber({
      registry: { getFlow: () => ({ ...flow, events: { ...flow.events, CONFIRM } }) },
      includeData: true,
      isOnlyForUser: () => false,
    })
    expect(own.describe(orderOf('two'), 'open')).toEqual(
      describerOf(true).describe(orderOf('two'), 'open'),
    )
  })

  test('leaves out what the application keeps to itself', () => {
    const done = orderOf('two', { events: [], output: { orderId: 'o1' } })
    expect(describerOf(false).describe(done, 'finished')).toEqual({
      instanceId: 'two',
      title: 'Place Order',
      tool: 'order_place',
      status: 'finished',
      state: 'review',
    })
  })

  test('lists the Flows a user can act on first, with the data of the first three', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
    const listed = describerOf(true).describeAll({
      active: ids.map((id) => orderOf(id)),
      waiting: [orderOf('parent')],
      finished: ['w', 'x', 'y', 'z'].map((id) => orderOf(id, { events: [] })),
    })
    expect(listed.map(({ instanceId, status }) => `${instanceId} ${status}`)).toEqual([
      ...ids.slice(0, 8).map((id) => `${id} open`),
      'parent waiting',
      'w finished',
      'x finished',
      'y finished',
    ])
    expect(listed.filter(({ data }) => data).map(({ instanceId }) => instanceId)).toEqual([
      'a',
      'b',
      'c',
    ])
  })
})
