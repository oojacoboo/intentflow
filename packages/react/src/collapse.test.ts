import { FlowError, type FlowErrorPayload, type FlowSnapshot } from '@intentflow/core'
import type { ChatMessage } from '@intentflow/core/runtime'
import { expect, test } from 'vitest'
import {
  createCollapseState,
  nextCollapse,
  toggleCollapse,
  type CollapseInput,
} from './collapse.ts'
import { confirmedOrder, orderSnapshot } from './order-flow.test.fixture.ts'

const order = (instanceId: string, changes: Partial<FlowSnapshot> = {}) =>
  orderSnapshot({ instanceId, ...changes })
const tracker = (instanceId: string, changes: Partial<FlowSnapshot> = {}) =>
  order(instanceId, { intentId: 'order.track', ...changes })

const failure = (message: string): FlowErrorPayload =>
  new FlowError('MUTATION_FAILED', message).toPayload()

const entriesOf = (flows: readonly FlowSnapshot[]): ChatMessage[] =>
  flows.map(({ instanceId }) => ({ id: instanceId, role: 'flow', instanceId }))

const converse = (...flows: FlowSnapshot[]) => resume({}, flows)

/** A conversation whose collapsing is worked out after each step, as a render does it */
function resume(initial: Readonly<Record<string, boolean>>, flows: FlowSnapshot[]) {
  let input: CollapseInput = { flows: [], messages: [], errors: {}, isRunning: false }
  let state = createCollapseState(initial)
  const change = (changes: Partial<CollapseInput>) => {
    input = { ...input, ...changes }
    if (changes.flows && !changes.messages) input.messages = entriesOf(changes.flows)
    state = nextCollapse(state, input)
    // Or a render that works it out again would never end
    expect(nextCollapse(state, input)).toBe(state)
  }
  change({ flows })
  return {
    change,
    open: (...opened: FlowSnapshot[]) => change({ flows: [...input.flows, ...opened] }),
    close: (instanceId: string) =>
      change({ flows: input.flows.filter((flow) => flow.instanceId !== instanceId) }),
    /** As words do it that change a Flow */
    move: (instanceId: string) => {
      const isMoved = (entry: { instanceId: string }) => entry.instanceId === instanceId
      const reordered = [
        ...input.flows.filter((flow) => !isMoved(flow)),
        ...input.flows.filter(isMoved),
      ]
      const messages = entriesOf(reordered).map((entry) =>
        entry.role === 'flow' && isMoved(entry) ? { ...entry, id: `${instanceId}#2` } : entry,
      )
      change({ flows: reordered, messages })
    },
    toggle: (instanceId: string) => {
      state = toggleCollapse(state, instanceId)
      change({})
    },
    collapsed: () => [...state.collapsed],
    withStrip: () => [...state.withStrip],
  }
}

test('a newer Flow of the same intent collapses the older one, and one of another intent does not', () => {
  const { open, collapsed } = converse(order('order-1'))
  open(tracker('track-1'))
  expect(collapsed()).toEqual([])
  open(order('order-2'))
  expect(collapsed()).toEqual(['order-1'])
  open(order('order-3', { collapseOn: 'never' }))
  expect(collapsed()).toEqual(['order-1', 'order-2'])
})

/** About an order that the API knows */
const about = (id: string, record = 'order') => ({ about: { record, id } })

test('a newer Flow about the same record collapses the older one, whatever its intent', () => {
  const { open, collapsed } = converse(order('order-1', { ...confirmedOrder, ...about('1001') }))
  open(tracker('track-1', { collapseOn: 'never', ...about('1001') }))
  expect(collapsed()).toEqual(['order-1'])
})

test('one about another record does not', () => {
  const { open, collapsed } = converse(order('order-1', about('1001')))
  open(tracker('track-1', about('1002')))
  open(order('invoice-1', { intentId: 'invoice.show', ...about('1001', 'invoice') }))
  open(order('menu-1', { intentId: 'menu.browse' }), order('note-1', { intentId: 'note.show' }))
  expect(collapsed()).toEqual([])
})

test('a Flow with never does not collapse for its record', () => {
  const { open, collapsed } = converse(
    tracker('track-1', { collapseOn: 'never', ...about('1001') }),
  )
  open(order('order-1', about('1001')))
  expect(collapsed()).toEqual([])
})

test('a record that is known later counts from then on', () => {
  const placing = order('order-1', about('1001'))
  const { open, change, collapsed } = converse(placing, tracker('track-1'))
  expect(collapsed()).toEqual([])
  change({ flows: [placing, tracker('track-1', { revision: 2, ...about('1001') })] })
  expect(collapsed()).toEqual(['order-1'])
  open(order('cancel-1', { intentId: 'order.cancel', ...about('1001') }))
  expect(collapsed()).toEqual(['order-1', 'track-1'])
})

test('what was opened by hand stays open when the record changes, and collapses for a newer Flow about it', () => {
  const receipt = order('order-1', { ...confirmedOrder, ...about('1001') })
  const track = tracker('track-1', { collapseOn: 'never', ...about('1001') })
  const { open, toggle, change, collapsed } = converse(receipt, track)
  toggle('order-1')
  expect(collapsed()).toEqual([])
  change({
    flows: [
      { ...receipt, revision: 7 },
      { ...track, revision: 2 },
    ],
  })
  expect(collapsed()).toEqual([])
  open(order('cancel-1', { intentId: 'order.cancel', ...about('1001') }))
  expect(collapsed()).toEqual(['order-1'])
})

test('an overlay or a child about the record collapses nothing', () => {
  const { open, collapsed } = converse(order('order-1', about('1001')))
  open(order('dialog', { intentId: 'order.cancel', displayMode: 'modal', ...about('1001') }))
  open(order('child', { intentId: 'order.cancel', parentInstanceId: 'x', ...about('1001') }))
  expect(collapsed()).toEqual([])
})

test('a newer view of the same thing takes the place of the older one, and the rest collapses', () => {
  const receipt = order('order-1', about('1001'))
  const { change, collapsed } = converse(receipt, tracker('track-1', about('1001')))
  // What the client leaves when both trackers have one instanceKey
  change({ flows: [receipt, tracker('track-2', about('1001'))] })
  expect(collapsed()).toEqual(['order-1'])
})

test('an entry of the feed is about a record too, and the own snapshot counts before an older entry', () => {
  const receipt = order('order-1', about('1001'))
  const { change, collapsed } = converse(receipt)
  const elsewhere = { instanceId: 'track-9', intentId: 'order.track' }
  change({ feed: [receipt, elsewhere] })
  expect(collapsed()).toEqual([])
  change({ feed: [receipt, { ...elsewhere, ...about('1001') }] })
  expect(collapsed()).toEqual(['order-1'])

  // The list was made before this one was about anything
  const own = tracker('track-1', about('1001'))
  change({
    flows: [receipt, own],
    feed: [receipt, { instanceId: 'track-1', intentId: 'order.track' }],
  })
  expect(collapsed()).toEqual(['order-1'])
})

test('with any-flow, any newer Flow collapses it', () => {
  const { open, collapsed } = converse(
    tracker('track-1'),
    order('order-1', { collapseOn: 'any-flow' }),
  )
  expect(collapsed()).toEqual([])
  open(tracker('track-2', { collapseOn: 'never' }))
  expect(collapsed()).toEqual(['track-1', 'order-1'])
})

test('with never, nothing does', () => {
  const { open, collapsed, withStrip } = converse(order('order-1', { collapseOn: 'never' }))
  open(order('order-2', { collapseOn: 'never' }), tracker('track-1', { collapseOn: 'any-flow' }))
  expect(collapsed()).toEqual([])
  expect(withStrip()).toEqual([])
})

test('overlays and child Flows collapse nothing and have no strip', () => {
  const others = [
    order('sheet', { displayMode: 'sheet' }),
    order('child', { parentInstanceId: 'order-1' }),
  ]
  const { open, change, toggle, collapsed, withStrip } = converse(
    order('order-1', { collapseOn: 'any-flow' }),
    ...others,
  )
  expect(collapsed()).toEqual([])
  // Neither does one that a list of the conversation names by mistake
  change({ feed: [{ instanceId: 'order-1', intentId: 'order.place' }, ...others] })
  expect(collapsed()).toEqual([])

  open(order('order-2'))
  expect(collapsed()).toEqual(['order-1'])
  for (const instanceId of ['sheet', 'child', 'unknown']) toggle(instanceId)
  expect(collapsed()).toEqual(['order-1'])
  expect(withStrip()).toEqual(['order-1'])
})

test('a finished Flow counts like any other', () => {
  const { open, collapsed } = converse(order('order-1', confirmedOrder))
  open(order('order-2', confirmedOrder))
  expect(collapsed()).toEqual(['order-1'])
})

test('the older one opens again when the newer one is gone and nothing is running', () => {
  const { change, close, collapsed } = converse(
    order('order-1'),
    order('order-2'),
    order('order-3'),
  )
  change({ isRunning: true })
  close('order-3')
  expect(collapsed()).toEqual(['order-1', 'order-2'])
  change({ isRunning: false })
  expect(collapsed()).toEqual(['order-1'])
  close('order-2')
  expect(collapsed()).toEqual([])
})

test('opened by hand, it stays open until a still newer one of its kind', () => {
  const { open, toggle, change, collapsed } = converse(order('order-1'), order('order-2'))
  toggle('order-1')
  expect(collapsed()).toEqual([])
  open(tracker('track-1'))
  change({ isRunning: true })
  change({ isRunning: false })
  expect(collapsed()).toEqual([])
  open(order('order-3'))
  expect(collapsed()).toEqual(['order-1', 'order-2'])
})

test('collapsed by hand, it stays collapsed when the newer one goes', () => {
  const { close, toggle, collapsed } = converse(order('order-1'), order('order-2'))
  toggle('order-1')
  toggle('order-1')
  expect(collapsed()).toEqual(['order-1'])
  close('order-2')
  expect(collapsed()).toEqual(['order-1'])
  toggle('order-1')
  expect(collapsed()).toEqual([])
})

test('a newer Flow that opens ends what the user did by hand before', () => {
  const { open, close, toggle, collapsed } = converse(order('order-1'))
  toggle('order-1')
  expect(collapsed()).toEqual(['order-1'])
  open(order('order-2'))
  close('order-2')
  expect(collapsed()).toEqual([])
})

test('an error opens it, and it stays open when the error is gone', () => {
  const { open, change, toggle, collapsed } = converse(order('order-1'), order('order-2'))
  // Also one that the user collapsed by hand
  toggle('order-1')
  toggle('order-1')
  const errors = { 'order-1': failure('Declined') }
  change({ errors })
  expect(collapsed()).toEqual([])
  open(order('order-3'))
  expect(collapsed()).toEqual(['order-2'])
  change({ errors: {} })
  expect(collapsed()).toEqual(['order-2'])
  open(order('order-4'))
  expect(collapsed()).toEqual(['order-1', 'order-2', 'order-3'])
})

test('a Flow with an error can be collapsed by hand, until the next error', () => {
  const { change, toggle, collapsed } = converse(order('order-1'), order('order-2'))
  change({ errors: { 'order-1': failure('Declined') } })
  toggle('order-1')
  expect(collapsed()).toEqual(['order-1'])
  change({ errors: { 'order-1': failure('Declined') } })
  expect(collapsed()).toEqual([])
})

test('an error of another Flow opens nothing', () => {
  const { change, collapsed } = converse(order('order-1'), order('order-2'))
  change({ errors: { '': failure('No connection'), 'order-2': failure('Declined') } })
  expect(collapsed()).toEqual(['order-1'])
})

test('after a reload the order of the feed decides', () => {
  // All at once and without a past, as after a reload; the time of the last change says nothing
  const { collapsed } = converse(
    order('order-1', { updatedAt: '2026-01-01T03:00:00.000Z' }),
    order('order-2', { updatedAt: '2026-01-01T02:00:00.000Z' }),
    tracker('track-1'),
    order('order-3', { updatedAt: '2026-01-01T01:00:00.000Z' }),
  )
  expect(collapsed()).toEqual(['order-1', 'order-2'])
})

test('a Flow that this client gets later counts as the newest, however old it is', () => {
  const { open, collapsed } = converse(order('order-2'))
  open(order('order-1', { updatedAt: '2025-12-31T00:00:00.000Z' }))
  expect(collapsed()).toEqual(['order-2'])
})

test('a Flow that moved is the newest, and what was chosen by hand is forgotten', () => {
  const { move, open, toggle, collapsed, withStrip } = converse(
    order('order-1'),
    order('order-2'),
    tracker('track-1'),
  )
  toggle('order-1')
  toggle('order-1')
  expect(collapsed()).toEqual(['order-1'])
  move('order-1')
  expect(collapsed()).toEqual(['order-2'])
  expect(withStrip()).toEqual(['order-2', 'order-1'])
  open(order('order-3'))
  expect(collapsed()).toEqual(['order-2', 'order-1'])
})

test('one that was opened by hand and moved collapses like any other after that', () => {
  const { move, toggle, close, collapsed } = converse(order('order-1'), order('order-2'))
  // Collapsed by hand as the only one of its kind, so only the move can open it
  close('order-2')
  toggle('order-1')
  expect(collapsed()).toEqual(['order-1'])
  move('order-1')
  expect(collapsed()).toEqual([])
})

test('a Flow with an error that moves stays open', () => {
  const { move, change, collapsed } = converse(order('order-1'), order('order-2'))
  change({ errors: { 'order-1': failure('Declined') } })
  move('order-1')
  expect(collapsed()).toEqual(['order-2'])
})

test('what the user chose before is read once', () => {
  const { open, close, collapsed, withStrip } = resume({ 'order-1': false, 'track-1': true }, [
    order('order-1'),
    order('order-2'),
    order('order-3'),
  ])
  expect(collapsed()).toEqual(['order-2'])
  // Opened by hand, it still has the strip that it was opened with
  expect(withStrip()).toEqual(['order-1', 'order-2'])
  // A slow storage brings a Flow back later
  open(tracker('track-1'))
  expect(collapsed()).toEqual(['order-2', 'track-1'])
  // From here on it is as if it had been chosen now
  open(order('order-4'))
  expect(collapsed()).toEqual(['order-1', 'order-2', 'order-3', 'track-1'])
  close('track-1')
  open(tracker('track-1'))
  expect(collapsed()).toEqual(['order-1', 'order-2', 'order-3'])
})

test('the strip stays from the first time a Flow collapses', () => {
  const { open, close, toggle, withStrip } = converse(order('order-1'))
  expect(withStrip()).toEqual([])
  open(order('order-2'))
  expect(withStrip()).toEqual(['order-1'])
  close('order-2')
  toggle('order-1')
  toggle('order-1')
  expect(withStrip()).toEqual(['order-1'])
  // One that comes back has a new life
  close('order-1')
  open(order('order-1'))
  expect(withStrip()).toEqual([])
})

const listed = (...flows: FlowSnapshot[]) =>
  flows.map(({ instanceId, intentId }) => ({ instanceId, intentId }))

test('with a feed, Flows that this client does not hold count, and its own that are missing come last', () => {
  const { change, open, collapsed, withStrip } = converse(order('order-2'))
  change({ feed: listed(order('order-1'), order('order-2'), tracker('track-1')) })
  expect(collapsed()).toEqual([])
  change({ feed: listed(order('order-1'), order('order-2'), tracker('track-1'), order('order-3')) })
  expect(collapsed()).toEqual(['order-2'])
  open(order('order-4'), order('order-5'))
  expect(collapsed()).toEqual(['order-2', 'order-4'])
  // Nothing is said about those that this client does not hold
  expect(withStrip()).toEqual(['order-2', 'order-4'])
})

test('with a feed, the list decides the order of the Flows that it names', () => {
  const { change, collapsed } = converse(order('order-1'), order('order-2'))
  change({ feed: listed(order('order-2'), order('order-1')) })
  expect(collapsed()).toEqual(['order-2'])
})

test('with a feed, a Flow that this client removed no longer counts', () => {
  const both = [order('order-1'), order('order-2')]
  const { change, close, open, collapsed } = converse(...both)
  change({ feed: listed(...both) })
  expect(collapsed()).toEqual(['order-1'])
  close('order-2')
  expect(collapsed()).toEqual([])
  open(order('order-2'))
  expect(collapsed()).toEqual(['order-1'])
})
