import { FlowError, type FlowErrorOptions } from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import {
  confirmedOrder,
  orderFlow,
  orderSnapshot,
  processingOrder,
} from './order-flow.test.fixture.ts'
import { createFlowStore, type FlowStore } from './store.ts'

const received = (store: FlowStore, ...changes: Parameters<typeof orderSnapshot>) =>
  store.dispatch({ type: 'flowReceived', snapshot: orderSnapshot(...changes), run: 1 })

const failure = (options?: FlowErrorOptions) =>
  new FlowError('MUTATION_FAILED', 'Declined', options).toPayload()

function queued(store: FlowStore, eventId: string, predicted?: { type: string }) {
  store.dispatch({
    type: 'runQueued',
    isUserAct: true,
    action: { instanceId: 'order-1', eventId },
    predicted,
  })
}

const ended = (store: FlowStore, eventId: string, isUnanswered = false) =>
  store.dispatch({ type: 'runEnded', action: { instanceId: 'order-1', eventId }, isUnanswered })

const shown = (store: FlowStore) => store.getState().flows[0]

const predictingStore = () => createFlowStore(new Map([[orderFlow.intentId, orderFlow]]))

describe('snapshots', () => {
  test('keep arrival order when an instance changes', () => {
    const store = createFlowStore()
    received(store, { instanceId: 'a' })
    received(store, { instanceId: 'b' })
    received(store, { instanceId: 'a', revision: 2, state: 'processing' })
    expect(store.getState().flows.map(({ instanceId, state }) => [instanceId, state])).toEqual([
      ['a', 'processing'],
      ['b', 'review'],
    ])
  })

  test.each([1, 2])('with revision %i do not replace revision 2', (revision) => {
    const store = createFlowStore()
    received(store, { revision: 2, state: 'processing' })
    const before = store.getState()
    received(store, { revision, state: 'review' })
    expect(store.getState()).toBe(before)
  })

  test('that arrive dismissed remove the instance and all that belongs to it', () => {
    const store = createFlowStore()
    received(store)
    queued(store, 'e1')
    store.dispatch({ type: 'errorReceived', error: failure({ instanceId: 'order-1' }), run: 1 })
    received(store, { revision: 2, status: 'dismissed' })
    expect(store.getState()).toMatchObject({ flows: [], messages: [], errors: {}, pending: {} })
  })

  test('that are late do not bring a dismissed instance back', () => {
    const store = createFlowStore()
    received(store, { revision: 3, status: 'dismissed' })
    received(store, { revision: 2 })
    expect(store.getState().flows).toEqual([])
  })

  test('that are older do not dismiss a newer instance', () => {
    const store = createFlowStore()
    received(store, { revision: 3 })
    received(store, { revision: 2, status: 'dismissed' })
    expect(store.getState().flows).toHaveLength(1)
  })
})

describe('the transcript', () => {
  test('shows where each inline Flow first appeared', () => {
    const store = createFlowStore()
    store.dispatch({
      type: 'runQueued',
      isUserAct: true,
      prompt: { id: 'm1', text: 'A latte, please' },
    })
    store.dispatch({ type: 'promptStarted', id: 'm1' })
    store.dispatch({ type: 'messageReceived', id: 'm2', role: 'assistant', text: 'Here' })
    received(store)
    received(store, { instanceId: 'dialog-1', displayMode: 'modal' })
    store.dispatch({ type: 'messageReceived', id: 'm2', role: 'assistant', text: 'Here you go' })
    store.dispatch({ type: 'messageReceived', id: 'm3', role: 'assistant', text: 'Anything else?' })
    received(store, { revision: 2 })
    expect(store.getState().messages).toEqual([
      { id: 'm1', role: 'user', text: 'A latte, please' },
      { id: 'm2', role: 'assistant', text: 'Here you go' },
      { id: 'order-1', role: 'flow', instanceId: 'order-1' },
      { id: 'm3', role: 'assistant', text: 'Anything else?' },
    ])
  })

  test('leaves out a message without text', () => {
    const store = createFlowStore()
    store.dispatch({ type: 'messageReceived', id: 'm1', role: 'assistant', text: '' })
    expect(store.getState().messages).toEqual([])
  })
})

describe('errors', () => {
  test('of a live instance are kept until a snapshot of a later run', () => {
    const store = createFlowStore()
    received(store)
    const error = failure({ instanceId: 'order-1' })
    store.dispatch({ type: 'errorReceived', error, run: 2 })
    // The snapshot that puts the instance back can follow the error it explains
    store.dispatch({ type: 'flowReceived', snapshot: orderSnapshot({ revision: 2 }), run: 2 })
    expect(store.getState().errors).toEqual({ 'order-1': error })
    store.dispatch({ type: 'flowReceived', snapshot: orderSnapshot({ revision: 3 }), run: 3 })
    expect(store.getState().errors).toEqual({})
  })

  test.each([
    ['no instance', undefined],
    ['an instance that is not live', 'gone-1'],
  ])('of %s are kept under an empty key until the next action', (_, instanceId) => {
    const store = createFlowStore()
    const error = failure({ instanceId })
    store.dispatch({ type: 'errorReceived', error, run: 1 })
    expect(store.getState().errors).toEqual({ '': error })
    store.dispatch({ type: 'runQueued', isUserAct: false })
    expect(store.getState().errors).toEqual({})
  })

  test('of a whole run are kept under an empty key', () => {
    const store = createFlowStore()
    store.dispatch({ type: 'runQueued', isUserAct: true })
    store.dispatch({ type: 'runFailed', error: failure() })
    store.dispatch({ type: 'runEnded' })
    expect(store.getState()).toMatchObject({ errors: { '': failure() }, status: 'idle' })
  })
})

test('a clarification stays until the user acts, not until a sync', () => {
  const store = createFlowStore()
  const clarify = { message: 'Which size?' }
  store.dispatch({ type: 'clarifyReceived', clarify })
  store.dispatch({ type: 'runQueued', isUserAct: false })
  expect(store.getState().clarification).toEqual(clarify)
  store.dispatch({ type: 'runQueued', isUserAct: true })
  expect(store.getState().clarification).toBeUndefined()
})

test('the client is running until every run has ended', () => {
  const store = createFlowStore()
  received(store)
  queued(store, 'e1')
  queued(store, 'e2')
  expect(store.getState().pending).toEqual({ 'order-1': ['e1', 'e2'] })
  ended(store, 'e1')
  expect(store.getState()).toMatchObject({ status: 'running', pending: { 'order-1': ['e2'] } })
  ended(store, 'e2')
  expect(store.getState()).toMatchObject({ status: 'idle', pending: {} })
})

test('an instance the server lost is removed until the server has it again', () => {
  const store = createFlowStore()
  received(store, { revision: 2 })
  store.dispatch({ type: 'flowLost', instanceId: 'order-1' })
  store.dispatch({ type: 'flowLost', instanceId: 'order-1' })
  received(store)
  expect(store.getState().flows).toEqual([])
  received(store, { revision: 2 })
  expect(store.getState().flows).toHaveLength(1)
})

describe('listeners', () => {
  test('are called once for each change, and not when nothing changed', () => {
    const store = createFlowStore()
    const listener = vi.fn<() => void>()
    const unsubscribe = store.subscribe(listener)
    received(store)
    expect(listener).toHaveBeenCalledTimes(1)
    const state = store.getState()
    received(store)
    expect(store.getState()).toBe(state)
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    received(store, { revision: 2 })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('that throw are reported after the others were called', () => {
    vi.stubGlobal('reportError', undefined)
    const rethrown = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {})
    const store = createFlowStore()
    const second = vi.fn<() => void>()
    store.subscribe(() => {
      throw new Error('Quota exceeded')
    })
    store.subscribe(second)
    received(store)
    vi.unstubAllGlobals()
    expect(second).toHaveBeenCalledOnce()
    expect(rethrown.mock.calls[0]?.[0]).toThrow('Quota exceeded')
  })

  test('may unsubscribe while they are called', () => {
    const store = createFlowStore()
    const second = vi.fn<() => void>()
    const unsubscribe = store.subscribe(() => unsubscribe())
    store.subscribe(second)
    received(store)
    expect(second).toHaveBeenCalledTimes(1)
  })
})

describe('prediction', () => {
  test('applies the pending events to the server state', () => {
    const store = predictingStore()
    received(store)
    queued(store, 'e1', { type: 'CONFIRM' })
    expect(shown(store)).toMatchObject({ ...processingOrder, revision: 1, status: 'active' })
  })

  test('drops acknowledged events and applies the rest again', () => {
    const store = predictingStore()
    received(store)
    queued(store, 'e1', { type: 'SELECT_PAYMENT', id: 'cash' } as { type: string })
    queued(store, 'e2', { type: 'CONFIRM' })
    received(store, {
      revision: 2,
      ackEventIds: ['e1'],
      context: { ...orderSnapshot().context, paymentId: 'cash', quantity: 3 },
    })
    expect(shown(store)).toMatchObject({
      ...processingOrder,
      revision: 2,
      context: { paymentId: 'cash', quantity: 3 },
    })
    received(store, { ...confirmedOrder, revision: 3, ackEventIds: ['e1', 'e2'] })
    expect(shown(store)).toMatchObject(confirmedOrder)
  })

  test('takes the acknowledgement of a snapshot that brings nothing new', () => {
    const store = predictingStore()
    received(store)
    queued(store, 'e1', { type: 'CONFIRM' })
    received(store, { ackEventIds: ['e1'] })
    expect(shown(store)).toMatchObject({ state: 'review' })
  })

  test('is undone by an error, together with the events that built on it', () => {
    const store = predictingStore()
    received(store)
    queued(store, 'e1', { type: 'SELECT_PAYMENT', id: 'cash' } as { type: string })
    queued(store, 'e2', { type: 'CONFIRM' })
    const error = failure({ instanceId: 'order-1', eventId: 'e1' })
    store.dispatch({ type: 'errorReceived', error, run: 1 })
    expect(shown(store)).toEqual(orderSnapshot())
    expect(store.isDropped({ instanceId: 'order-1', eventId: 'e2' })).toBe(true)
  })

  test('is not undone by an error that answers something else', () => {
    const store = predictingStore()
    received(store)
    queued(store, 'e1', { type: 'CONFIRM' })
    const error = failure({ instanceId: 'order-1', eventId: 'other' })
    store.dispatch({ type: 'errorReceived', error, run: 1 })
    expect(shown(store)).toMatchObject(processingOrder)
  })

  test('is undone when the run ends without an answer', () => {
    const store = predictingStore()
    received(store)
    queued(store, 'e1', { type: 'CONFIRM' })
    ended(store, 'e1', true)
    expect(shown(store)).toEqual(orderSnapshot())
  })

  test('offers only the events that the predicted machine accepts', () => {
    const store = predictingStore()
    received(store, { state: 'failed', events: ['RETRY', 'CANCEL'] })
    queued(store, 'e1', { type: 'CANCEL' })
    expect(shown(store)).toMatchObject({ state: 'cancelled', status: 'done', events: [] })
  })

  test('shows the server state when this definition cannot hold it', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = predictingStore()
    received(store, { state: 'added_later' })
    queued(store, 'e1', { type: 'CONFIRM' })
    expect(shown(store)).toMatchObject({ state: 'added_later' })
    expect(warn).toHaveBeenCalledOnce()
  })
})
