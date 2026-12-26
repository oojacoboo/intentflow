/* oxlint-disable typescript/no-unnecessary-type-assertion -- it takes XState's `types: {} as {...}` for a no-op */
import { defineFlow, type FlowSnapshot } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import { createMachine, enqueueActions, raise } from 'xstate'
import * as z from 'zod'
import {
  createFlowServer,
  createRegistry,
  defineEventHandlers,
  defineIntent,
  hasConsequences,
  openingHasConsequences,
  type FlowRegistration,
} from './index.ts'
import {
  collect,
  createShopServer,
  customer,
  lastSnapshot,
  snapshotsIn,
  thread,
} from './testing/fixtures.ts'

const session = customer
const threadId = thread

type HandlerTypes = Record<string, () => void>

type States = NonNullable<Parameters<typeof createMachine>[0]['states']>

/** Opens a child, and another one when that has ended */
const askingAgain = (after: string): States => ({
  asking: {
    meta: { child: { intentId: 'child.run' } },
    on: { 'done.closed': after, 'done.dismissed': after },
  },
  waiting: { on: { NEXT: 'asking' } },
  deciding: { always: 'more' },
  more: {
    meta: { child: { intentId: 'child.run' } },
    on: { 'done.closed': 'waiting', 'done.dismissed': 'waiting' },
  },
})

const waitingFor = (intentId: string): States => ({
  asking: { meta: { child: { intentId } }, on: { 'done.*': 'idle' } },
  idle: {},
})

/** A Flow with no schema but its events, for machines whose shape is what counts */
function registration(
  intentId: string,
  states: States,
  events: string[],
  { handlers, readOnly }: { handlers?: HandlerTypes; readOnly?: boolean } = {},
): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: intentId, description: intentId },
    schema: z.object({}),
    events: Object.fromEntries(events.map((type) => [type, null])),
    machine: createMachine({ initial: Object.keys(states)[0]!, states }) as never,
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: [intentId] }),
    ...(handlers && {
      handlers: defineEventHandlers({ flow, readOnly, handlers: handlers as never }),
    }),
  } as FlowRegistration
}

const noop = () => {}
const isReadOnly = (intentId: string) => intentId === 'order.track'

/** `parent.run` opens `child.run`, which closes, moves on or stays as it is */
function family(parentOptions?: Parameters<typeof registration>[3], more: FlowRegistration[] = []) {
  const registry = createRegistry({
    name: 'family',
    version: '1.0.0',
    flows: [
      registration(
        'parent.run',
        {
          idle: { on: { OPEN: 'asking' } },
          asking: {
            meta: { child: { intentId: 'child.run' } },
            on: { 'done.closed': 'idle', 'done.dismissed': 'idle' },
          },
        },
        ['OPEN'],
        parentOptions,
      ),
      registration(
        'child.run',
        {
          first: { on: { NEXT: 'second', CLOSE: 'closed' } },
          second: { on: { CLOSE: 'closed' } },
          closed: { type: 'final' },
        },
        ['NEXT', 'CLOSE'],
      ),
      ...more,
    ],
  })
  const flows = createFlowServer({ registry, onError: noop })
  const start = async (intentId: string) =>
    lastSnapshot(await collect(flows.invoke({ intentId, session, threadId })), intentId)
  const openChild = async (): Promise<FlowSnapshot> => {
    const { instanceId } = await start('parent.run')
    const input = { instanceId, event: { type: 'OPEN' }, eventId: 'open', session, threadId }
    return lastSnapshot(await collect(flows.send(input)), 'child.run')
  }
  return { flows, start, openChild }
}

describe('hasConsequences', () => {
  test('an event with a handler has them, one that only moves the Flow has not', async () => {
    const { flows, open } = createShopServer()
    const snapshot = await open('order.place')
    const ask = (type: string, payload = {}) =>
      hasConsequences(flows, { snapshot, event: { type, ...payload }, session, threadId })
    expect(await ask('CONFIRM')).toBe(true)
    expect(await ask('SET_SIZE', { size: 'large' })).toBe(false)
    expect(await ask('CANCEL')).toBe(false)
  })

  test('handlers declared read-only do not count, and neither do those that the caller names', async () => {
    const { flows, open } = createShopServer()
    const snapshot = await open('order.track', { orderId: '7' })
    const input = { snapshot, event: { type: 'REFRESH' }, session, threadId }
    expect(await hasConsequences(flows, input)).toBe(true)
    expect(await hasConsequences(flows, { ...input, isReadOnly })).toBe(false)

    const declared = family(undefined, [
      registration('status.show', { viewing: { on: { REFRESH: 'viewing' } } }, ['REFRESH'], {
        readOnly: true,
        handlers: { REFRESH: noop },
      }),
    ])
    expect(
      await hasConsequences(declared.flows, {
        ...input,
        snapshot: await declared.start('status.show'),
      }),
    ).toBe(false)
  })

  test.each<[string, Parameters<typeof registration>[3], boolean]>([
    ['without handlers', undefined, false],
    ['with a handler for how the child ends', { handlers: { 'done.closed': noop } }, true],
    ['with a handler for any end', { handlers: { 'done.*': noop } }, true],
    ['with a read-only handler', { readOnly: true, handlers: { 'done.*': noop } }, false],
    ['with a handler for something else', { handlers: { OPEN: noop } }, false],
  ])('ending a child of a Flow %s', async (_, parent, expected) => {
    const { flows, openChild } = family(parent)
    const snapshot = await openChild()
    const ask = (type?: string) =>
      hasConsequences(flows, { snapshot, session, threadId, ...(type && { event: { type } }) })
    expect(await ask('CLOSE')).toBe(expected)
    expect(await ask()).toBe(expected)
    expect(await ask('NEXT')).toBe(false)
  })

  test('an event that opens a child counts when any Flow handles the end of one', async () => {
    const open = { event: { type: 'OPEN' }, session, threadId }
    const plain = family()
    expect(
      await hasConsequences(plain.flows, { ...open, snapshot: await plain.start('parent.run') }),
    ).toBe(false)
    const other = family(undefined, [
      registration('other.run', { idle: { on: { 'done.dismissed': 'idle' } } }, [], {
        handlers: { 'done.dismissed': noop },
      }),
    ])
    expect(
      await hasConsequences(other.flows, { ...open, snapshot: await other.start('parent.run') }),
    ).toBe(true)
  })

  test('a return to a state that the snapshot does not name counts as one that opens a child', async () => {
    const working = {
      initial: 'idle',
      on: { PAUSE: 'paused' },
      states: {
        idle: {},
        asking: { meta: { child: { intentId: 'child.run' } }, on: { 'done.closed': 'idle' } },
        last: { type: 'history' as const },
      },
    }
    const { flows, start } = family(undefined, [
      registration(
        'job.run',
        { working, paused: { on: { RESUME: 'working.last' } } },
        ['PAUSE', 'RESUME'],
        { handlers: { 'done.closed': noop } },
      ),
    ])
    const { instanceId } = await start('job.run')
    const input = { instanceId, event: { type: 'PAUSE' }, eventId: 'pause', session, threadId }
    const snapshot = lastSnapshot(await collect(flows.send(input)), 'job.run')
    expect(snapshot.state).toBe('paused')
    const event = { type: 'RESUME' }
    expect(await hasConsequences(flows, { snapshot, event, session, threadId })).toBe(true)
  })

  test('what cannot be known counts', async () => {
    const { flows, openChild } = family()
    const snapshot = await openChild()
    const event = { type: 'CLOSE' }
    const asked = { snapshot, event, session, threadId }
    expect(await hasConsequences(flows, asked)).toBe(false)
    // A Flow above that this user cannot read
    expect(await hasConsequences(flows, { ...asked, session: { userId: 'bob' } })).toBe(true)
    // A Flow that this process does not know
    expect(
      await hasConsequences(flows, { ...asked, snapshot: { ...snapshot, intentId: 'gone.run' } }),
    ).toBe(true)
    // A state that the machine does not have, below a parent with a handler
    const handled = family({ handlers: { 'done.closed': noop } })
    const child = { ...(await handled.openChild()), state: 'elsewhere' }
    expect(
      await hasConsequences(handled.flows, { ...asked, event: { type: 'NEXT' }, snapshot: child }),
    ).toBe(true)
  })

  test('ending a child counts when its parent may then open another one', async () => {
    const ask = async (after: string, more: FlowRegistration[], readOnly?: boolean) => {
      const { flows, start } = family(undefined, [
        registration(
          'wizard.run',
          askingAgain(after),
          ['NEXT'],
          readOnly ? { readOnly, handlers: { 'done.*': noop } } : {},
        ),
        ...more,
      ])
      const { instanceId } = await start('wizard.run')
      const all = snapshotsIn(await collect(flows.sync({ session, threadId })))
      const snapshot = all.find(({ parentInstanceId }) => parentInstanceId === instanceId)!
      const asked = { snapshot, session, threadId }
      const sending = await hasConsequences(flows, { ...asked, event: { type: 'CLOSE' } })
      expect(await hasConsequences(flows, asked)).toBe(sending)
      return sending
    }
    const acting = registration('other.run', { idle: { on: { 'done.dismissed': 'idle' } } }, [], {
      handlers: { 'done.dismissed': noop },
    })
    expect(await ask('more', [acting])).toBe(true)
    // By itself, without an event
    expect(await ask('deciding', [acting])).toBe(true)
    expect(await ask('waiting', [acting])).toBe(false)
    expect(await ask('waiting', [acting], true)).toBe(false)
    expect(await ask('more', [])).toBe(false)
  })

  test('a read-only handler counts for what it can lead to from where its Flow is', async () => {
    const acting = registration('other.run', { idle: { on: { 'done.dismissed': 'idle' } } }, [], {
      handlers: { 'done.dismissed': noop },
    })
    const ask = async (states: States) => {
      const { flows, start } = family(undefined, [
        acting,
        registration('status.show', states, ['REFRESH', 'OPEN'], {
          readOnly: true,
          handlers: { REFRESH: noop },
        }),
      ])
      const snapshot = await start('status.show')
      return hasConsequences(flows, { snapshot, event: { type: 'REFRESH' }, session, threadId })
    }
    const asking = {
      meta: { child: { intentId: 'child.run' } },
      on: { 'done.closed': 'viewing', 'done.dismissed': 'viewing' },
    }
    // Only the user's own OPEN leads to the child
    expect(await ask({ viewing: { on: { REFRESH: 'viewing', OPEN: 'asking' } }, asking })).toBe(
      false,
    )
    // The handler may raise it
    expect(
      await ask({
        viewing: { on: { REFRESH: 'viewing', OPEN: 'asking', FOUND: 'asking' } },
        asking,
      }),
    ).toBe(true)
    // So may an action, which the shape of the machine does not show
    for (const entry of [
      raise({ type: 'OPEN' }),
      enqueueActions(({ enqueue }) => enqueue.raise({ type: 'OPEN' })),
    ]) {
      const found = { entry: entry as never, on: { OPEN: 'asking' } }
      const viewing = { on: { REFRESH: 'viewing', OPEN: 'asking', FOUND: 'found' } }
      // oxlint-disable-next-line no-await-in-loop
      expect(await ask({ viewing, found, asking })).toBe(true)
    }
  })
})

test('ending a child counts when a handler that fails would open it again, with one of its own', async () => {
  const { flows, start } = family(undefined, [
    registration('top.run', waitingFor('middle.run'), [], {
      readOnly: true,
      handlers: { 'done.*': noop },
    }),
    registration('middle.run', waitingFor('child.run'), []),
    registration('other.run', { idle: { on: { 'done.dismissed': 'idle' } } }, [], {
      handlers: { 'done.dismissed': noop },
    }),
  ])
  await start('top.run')
  const all = await collect(flows.sync({ session, threadId }))
  const snapshot = lastSnapshot(all, 'middle.run')
  expect(await hasConsequences(flows, { snapshot, session, threadId })).toBe(true)
})

/** Whether closing `child.run` counts below a Flow with these states, whose own end a handler acts on */
async function closingBelow(states: States, options?: Parameters<typeof registration>[3]) {
  const { flows, start } = family(undefined, [
    registration('top.run', waitingFor('middle.run'), [], { handlers: { 'done.*': noop } }),
    registration('middle.run', states, [], options),
  ])
  await start('top.run')
  const all = await collect(flows.sync({ session, threadId }))
  const snapshot = lastSnapshot(all, 'child.run')
  return hasConsequences(flows, { snapshot, session, threadId })
}

const askingThen = (target: string) => ({
  meta: { child: { intentId: 'child.run' } },
  on: { 'done.*': target },
})

const never = () => false

describe('the end of a child reaches the Flow above its parent', () => {
  const closed = { type: 'final' as const }

  test('only when the parent may end', async () => {
    expect(await closingBelow({ asking: askingThen('idle'), idle: {}, closed })).toBe(false)
    expect(await closingBelow({ asking: askingThen('closed'), closed })).toBe(true)
    // The parent has work of its own, and then goes on
    const own = { readOnly: true, handlers: { 'done.*': noop } }
    expect(await closingBelow({ asking: askingThen('idle'), idle: {}, closed }, own)).toBe(false)
  })

  test.each<[string, States, boolean]>([
    ['a wildcard', { asking: { ...askingThen('idle'), on: { '*': 'closed' } }, closed }, true],
    [
      'the last states of all regions',
      {
        asking: askingThen('work'),
        work: {
          type: 'parallel',
          states: { a: { initial: 'ready', states: { ready: closed } } },
          onDone: 'closed',
        },
        closed: {},
      },
      true,
    ],
    [
      'the last state of a group, after which the Flow goes on',
      {
        asking: askingThen('work'),
        work: { initial: 'ready', states: { ready: closed } },
        closed,
      },
      false,
    ],
    [
      'a state around the one that it goes to',
      {
        asking: askingThen('work.second'),
        work: {
          initial: 'first',
          always: { target: 'closed', guard: never },
          states: { first: {}, second: {} },
        },
        closed,
      },
      true,
    ],
  ])('through %s', async (_, states, expected) => {
    expect(await closingBelow(states)).toBe(expected)
  })

  test('through what a read-only handler may raise, before and after the parent has gone on', async () => {
    const own = { readOnly: true, handlers: { 'done.*': noop } }
    const after = { asking: askingThen('idle'), idle: { on: { FOUND: 'closed' } }, closed }
    const { on, meta } = askingThen('idle')
    const before = { asking: { meta, on: { ...on, FOUND: 'closed' } }, idle: {}, closed }
    for (const states of [after, before]) {
      // oxlint-disable-next-line no-await-in-loop
      expect([await closingBelow(states), await closingBelow(states, own)]).toEqual([false, true])
    }
  })
})

/** Whether REFRESH counts when its read-only handler may raise an event that leads to this state */
async function refreshRaises(found: string): Promise<boolean> {
  const { flows, start } = family(undefined, [
    registration('top.run', waitingFor('status.show'), [], { handlers: { 'done.*': noop } }),
    registration(
      'status.show',
      { viewing: { on: { REFRESH: 'viewing', FOUND: found } }, closed: { type: 'final' } },
      ['REFRESH'],
      { readOnly: true, handlers: { REFRESH: noop } },
    ),
  ])
  await start('top.run')
  const all = await collect(flows.sync({ session, threadId }))
  const snapshot = lastSnapshot(all, 'status.show')
  return hasConsequences(flows, { snapshot, event: { type: 'REFRESH' }, session, threadId })
}

test('an event counts when what its read-only handler raises may end the Flow below one that acts', async () => {
  expect(await refreshRaises('viewing')).toBe(false)
  expect(await refreshRaises('closed')).toBe(true)
})

describe('openingHasConsequences', () => {
  const child = { meta: { child: { intentId: 'child.run' } } }
  const acting = registration('other.run', { idle: { on: { 'done.dismissed': 'idle' } } }, [], {
    handlers: { 'done.dismissed': noop },
  })
  const ask = (states: States, more = [acting], readOnly?: string) =>
    openingHasConsequences(
      family(undefined, [registration('new.run', states, []), ...more]).flows.registry,
      { intentId: 'new.run', isReadOnly: (intentId) => intentId === readOnly },
    )

  test('counts a first state that opens a child, when any Flow handles the end of one', () => {
    const idle = { on: { OPEN: 'asking' } }
    expect(ask({ asking: child, idle })).toBe(true)
    expect(ask({ asking: child, idle }, [])).toBe(false)
    expect(ask({ asking: child, idle }, [acting], 'other.run')).toBe(false)
    expect(ask({ idle, asking: child })).toBe(false)
  })

  test('counts every state that the machine may reach by itself', () => {
    const idle = { on: { OPEN: 'asking' } }
    expect(ask({ idle: { always: 'asking' }, asking: child })).toBe(true)
    expect(ask({ all: { type: 'parallel', states: { a: {}, b: child } } })).toBe(true)
    expect(
      ask({ outer: { initial: 'inner', states: { inner: child, idle: {} } }, other: {} }),
    ).toBe(true)
    expect(ask({ idle: { ...idle, entry: raise({ type: 'OPEN' }) as never }, asking: child })).toBe(
      true,
    )
    expect(
      ask({
        work: {
          initial: 'ready',
          states: { ready: { type: 'final' } },
          onDone: 'asking',
        },
        asking: child,
      }),
    ).toBe(true)
  })

  test('counts a Flow that this process does not know', () => {
    expect(openingHasConsequences(family().flows.registry, { intentId: 'gone.run' })).toBe(true)
  })
})
