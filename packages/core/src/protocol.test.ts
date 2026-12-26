import { describe, expect, test } from 'vitest'
import {
  clarifyPayloadSchema,
  clientMessageSchema,
  createToolNameMap,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
  pendingEventIdsSchema,
  shownRevisionsSchema,
  toolName,
  type ClarifyPayload,
  type ClientMessage,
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
  ackEventIds: ['event-1'],
}

const errorPayload: FlowErrorPayload = {
  code: 'MUTATION_FAILED',
  category: 'external',
  message: 'The card was declined',
  instanceId: 'flow-1',
  eventId: 'event-1',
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
  ],
}

describe('flowSnapshotSchema', () => {
  test.each([
    ['the smallest snapshot', snapshot],
    ['a full snapshot', fullSnapshot],
  ])('accepts %s', (_name, value) => {
    expect(flowSnapshotSchema.parse(value)).toEqual(value)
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
    ['a date that is not ISO', { updatedAt: 'yesterday' }],
  ])('refuses %s', (_name, change) => {
    expect(flowSnapshotSchema.safeParse({ ...snapshot, ...change }).success).toBe(false)
  })
})

describe('clientMessageSchema', () => {
  const messages: ClientMessage[] = [
    {
      type: 'event',
      eventId: 'event-1',
      instanceId: 'flow-1',
      event: { type: 'SELECT_PAYMENT', id: 'visa' },
    },
    {
      type: 'event',
      eventId: 'event-1',
      instanceId: 'flow-1',
      event: { type: 'CONFIRM' },
      expectedRevision: 3,
    },
    {
      type: 'event',
      eventId: 'event-3',
      instanceId: 'flow-1',
      event: { type: 'CONFIRM' },
      expectedRevision: 3,
      pendingEventIds: ['event-1', 'event-2'],
    },
    { type: 'dismiss', eventId: 'event-1', instanceId: 'flow-1' },
    {
      type: 'dismiss',
      eventId: 'event-2',
      instanceId: 'flow-1',
      expectedRevision: 3,
      pendingEventIds: ['event-1'],
    },
    { type: 'dismiss', eventId: 'event-1', instanceId: 'flow-1', reason: 'navigation' },
    { type: 'invoke', eventId: 'event-1', intentId: 'order.place' },
    {
      type: 'invoke',
      eventId: 'event-1',
      intentId: 'order.place',
      entities: { size: 'large' },
      displayMode: 'sheet',
    },
    { type: 'sync' },
  ]

  test.each(messages)('accepts $type, and keeps fields it does not know', (message) => {
    expect(clientMessageSchema.parse(message)).toEqual(message)
    expect(clientMessageSchema.parse({ ...message, added: true })).toEqual({
      ...message,
      added: true,
    })
  })

  test.each([
    ['nothing', undefined],
    ['text', 'sync'],
    ['an unknown type', { type: 'patch' }],
    ['an event without an eventId', { type: 'event', instanceId: 'a', event: { type: 'A' } }],
    ['an event given by name', { type: 'event', eventId: 'e', instanceId: 'a', event: 'A' }],
    ['an event without a type', { type: 'event', eventId: 'e', instanceId: 'a', event: {} }],
    [
      'a revision that is no whole number',
      { type: 'event', eventId: 'e', instanceId: 'a', event: { type: 'A' }, expectedRevision: 1.5 },
    ],
    [
      'pending events that are no ids',
      { type: 'dismiss', eventId: 'e', instanceId: 'a', pendingEventIds: [1] },
    ],
    ['an unknown reason', { type: 'dismiss', eventId: 'e', instanceId: 'a', reason: 'bored' }],
    ['an invoke without an intentId', { type: 'invoke', eventId: 'e' }],
    ['entities that are a list', { type: 'invoke', eventId: 'e', intentId: 'a.b', entities: [] }],
  ])('refuses %s', (_name, message) => {
    expect(clientMessageSchema.safeParse(message).success).toBe(false)
  })
})

test('shownRevisionsSchema takes a revision for each instance', () => {
  expect(shownRevisionsSchema.parse({ 'flow-1': 3, 'flow-2': 0 })).toEqual({
    'flow-1': 3,
    'flow-2': 0,
  })
  for (const wrong of [undefined, [3], { 'flow-1': '3' }, { 'flow-1': -1 }]) {
    expect(shownRevisionsSchema.safeParse(wrong).success).toBe(false)
  }
})

test('pendingEventIdsSchema takes the ids of events', () => {
  expect(pendingEventIdsSchema.parse(['event-1', 'event-2'])).toEqual(['event-1', 'event-2'])
  for (const wrong of [undefined, 'event-1', [1], ['']]) {
    expect(pendingEventIdsSchema.safeParse(wrong).success).toBe(false)
  }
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

  test('refuses an option without a label, and a missing message', () => {
    expect(clarifyPayloadSchema.safeParse({ message: 'What?', options: [{}] }).success).toBe(false)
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
