import { describe, expect, test } from 'vitest'
import {
  clarifyPayloadSchema,
  createToolNameMap,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  toolName,
  type ClarifyPayload,
  type FlowErrorPayload,
  type FlowSnapshot,
} from './index.ts'

const snapshot: FlowSnapshot = {
  v: 1,
  instanceId: 'flow-1',
  intentId: 'order.place',
  title: 'Place Order',
  revision: 0,
  status: 'active',
  state: { wizard: { address: 'editing' } },
  context: { paymentId: null },
  tags: [],
  events: ['CONFIRM'],
  props: { lines: [] },
  displayMode: 'inline',
  dismissable: true,
  updatedAt: '2026-12-24T10:00:00.000Z',
}

const fullSnapshot: FlowSnapshot = {
  ...snapshot,
  flowVersion: '1.0.0',
  revision: 4,
  status: 'done',
  state: 'confirmed',
  output: { orderId: 'order-1' },
  parentInstanceId: 'flow-0',
  followUp: { intentId: 'order.track', label: 'Track Order', entities: { orderId: 'order-1' } },
  dismissReason: 'completed',
}

const errorPayload: FlowErrorPayload = {
  code: 'MUTATION_FAILED',
  category: 'external',
  message: 'The card was declined',
  instanceId: 'flow-1',
  details: { issues: [] },
  recoverable: true,
  retryAfter: 5,
  recovery: [{ type: 'retry', label: 'Try Again', event: 'RETRY' }],
}

const clarify: ClarifyPayload = {
  message: 'Which one?',
  field: 'size',
  options: [
    { label: 'Large', text: 'a large one' },
    { label: 'Track', intentId: 'order.track' },
    { label: 'Two Lattes', intentId: 'order.place', entities: { quantity: 2 }, replaces: 'flow-1' },
  ],
}

describe('flowSnapshotSchema', () => {
  test.each([
    ['the smallest snapshot', snapshot],
    ['a full snapshot', fullSnapshot],
  ])('accepts %s', (_name, value) => {
    expect(flowSnapshotSchema.parse(value)).toEqual(value)
  })

  test('reads a snapshot without collapseOn, and each of its values', () => {
    expect(flowSnapshotSchema.parse(snapshot)).not.toHaveProperty('collapseOn')
    for (const collapseOn of ['same-flow', 'any-flow', 'never'] as const) {
      expect(flowSnapshotSchema.parse({ ...snapshot, collapseOn })).toEqual({
        ...snapshot,
        collapseOn,
      })
    }
  })

  test('reads a snapshot with about, and one without it', () => {
    expect(flowSnapshotSchema.parse(snapshot)).not.toHaveProperty('about')
    const about = { record: 'order', id: '1001' }
    expect(flowSnapshotSchema.parse({ ...snapshot, about })).toEqual({ ...snapshot, about })
  })

  test('keeps fields it does not know', () => {
    const newer = {
      ...fullSnapshot,
      priority: 1,
      followUp: { ...fullSnapshot.followUp, icon: 'map' },
    }
    expect(flowSnapshotSchema.parse(newer)).toEqual(newer)
  })

  test.each([
    ['another version', { v: 2 }],
    ['a missing instanceId', { instanceId: undefined }],
    ['a missing title', { title: undefined }],
    ['an empty intentId', { intentId: '' }],
    ['a negative revision', { revision: -1 }],
    ['a fractional revision', { revision: 1.5 }],
    ['an unknown status', { status: 'paused' }],
    ['a state that is no state value', { state: { wizard: 3 } }],
    ['a state without a name', { state: { wizard: '' } }],
    ['props that are a list', { props: [] }],
    ['a context that is null', { context: null }],
    ['an unknown display mode', { displayMode: 'popup' }],
    ['an unknown collapseOn', { collapseOn: 'always' }],
    ['an about without an id', { about: { record: 'order' } }],
    ['an about with an empty id', { about: { record: 'order', id: '' } }],
    ['a date that is not ISO', { updatedAt: 'yesterday' }],
  ])('refuses %s', (_name, change) => {
    expect(flowSnapshotSchema.safeParse({ ...snapshot, ...change }).success).toBe(false)
  })
})

describe('flowErrorPayloadSchema', () => {
  test('accepts an error, and keeps a code and fields it does not know', () => {
    const newer = { ...errorPayload, code: 'QUOTA_EXCEEDED', traceId: 'trace-1' }
    expect(flowErrorPayloadSchema.parse(newer)).toEqual(newer)
  })

  test.each([
    ['an empty code', { code: '' }],
    ['an unknown category', { category: 'weather' }],
    ['a missing message', { message: undefined }],
    ['a missing recoverable', { recoverable: undefined }],
    ['an unknown recovery', { recovery: [{ type: 'pray', label: 'Pray' }] }],
  ])('refuses %s', (_name, change) => {
    expect(flowErrorPayloadSchema.safeParse({ ...errorPayload, ...change }).success).toBe(false)
  })
})

describe('clarifyPayloadSchema', () => {
  test('accepts a question, and keeps fields it does not know', () => {
    const newer = { ...clarify, multiple: true }
    expect(clarifyPayloadSchema.parse(newer)).toEqual(newer)
    expect(clarifyPayloadSchema.parse({ message: 'What?' })).toEqual({ message: 'What?' })
  })

  test('refuses an option without a label or with a wrong `replaces`, and a missing message', () => {
    const options = [{}, { label: 'Tea', replaces: 1 }, { label: 'Tea', replaces: '' }]
    for (const option of options) {
      expect(clarifyPayloadSchema.safeParse({ message: 'What?', options: [option] }).success).toBe(
        false,
      )
    }
    expect(clarifyPayloadSchema.safeParse({ options: [] }).success).toBe(false)
  })
})

describe('tool names', () => {
  test('replace every dot', () => {
    expect(toolName('order.place')).toBe('order_place')
    expect(toolName('shop.order.line_add')).toBe('shop_order_line_add')
  })

  test('are at most 64 characters', () => {
    expect(toolName(`a.${'b'.repeat(62)}`)).toHaveLength(64)
    expect(() => toolName(`a.${'b'.repeat(63)}`)).toThrow('1 to 64')
  })

  test('hold only the characters that models accept', () => {
    expect(() => toolName('order.plâce')).toThrow('letters')
    expect(() => toolName('')).toThrow('letters')
  })

  test('map back to the intentId', () => {
    const intentIds = createToolNameMap(['order.place', 'order.track'])
    expect(intentIds.get('order_track')).toBe('order.track')
    expect(intentIds.get('order.track')).toBeUndefined()
  })

  test('throw when two intentIds share one', () => {
    expect(() => createToolNameMap(['order.line_add', 'order_line.add'])).toThrow(
      'the tool name "order_line_add" is already used by "order.line_add"',
    )
  })
})
