import { assign, createMachine, enqueueActions, raise, setup } from 'xstate'
import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import {
  acceptedEvents,
  applyEvent,
  canAccept,
  defineFlow,
  FlowError,
  matchesState,
  restoreFromSnapshot,
  restoreMachine,
  startMachine,
  stateMeta,
  type FlowDefinition,
  type MachineState,
} from './index.ts'
import { latteOrder, orderFlow } from './place-order.test.fixture.ts'

const start = () => startMachine(orderFlow, latteOrder)

/** Applies events that must all be accepted */
function advance(
  flow: FlowDefinition,
  state: MachineState,
  ...events: ({ type: string } & Record<string, unknown>)[]
): MachineState {
  return events.reduce((current, event) => {
    const step = applyEvent(flow, current, event)
    expect(step.changed).toBe(true)
    return step.state
  }, state)
}

function flowOver(
  machine: FlowDefinition['machine'],
  events: FlowDefinition['events'] = {},
): FlowDefinition {
  return defineFlow({
    intentId: 'test.machine',
    meta: { title: 'Test', description: 'A test' },
    schema: z.object({}),
    events,
    machine,
  }) as FlowDefinition
}

function thrownBy(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('Nothing was thrown')
}

const wizardFlow = flowOver(
  createMachine({
    initial: 'wizard',
    context: {},
    on: { CANCEL: '.closed', HELP: { actions: assign({ helped: true }) } },
    states: {
      wizard: {
        initial: 'first',
        on: { SKIP: 'closed', BACK: '.first' },
        states: {
          first: { on: { NEXT: 'second' } },
          // HELP is forbidden here, although the root handles it
          second: { on: { NEXT: '#done', HELP: undefined } },
        },
      },
      closed: { id: 'done', type: 'final' },
    },
  }),
  { NEXT: null, BACK: null, SKIP: null, HELP: z.object({ topic: z.string() }), CANCEL: null },
)

const parallelFlow = flowOver(
  createMachine({
    type: 'parallel',
    states: {
      size: { initial: 'small', states: { small: { on: { GROW: 'large' } }, large: {} } },
      milk: { initial: 'none', states: { none: { on: { ADD_MILK: 'whole' } }, whole: {} } },
    },
  }),
  { GROW: null, ADD_MILK: null },
)

describe('startMachine', () => {
  test('gives the machine the props as its input', () => {
    expect(start()).toMatchObject({
      value: 'review',
      context: { paymentId: 'visa', lineCount: 1, orderId: null },
      status: 'active',
      tags: [],
    })
    expect(start()).not.toHaveProperty('output')
  })

  test.each([
    ['a date', { made: { at: new Date(0) } }, 'context.made.at'],
    ['a map', { tags: new Map([['a', 1]]) }, 'context.tags'],
    ['a set', { tags: new Set(['a']) }, 'context.tags'],
    ['NaN', { counts: [1, Number.NaN] }, 'context.counts.1'],
    ['infinity', { count: Infinity }, 'context.count'],
    ['a bigint', { count: 1n }, 'context.count'],
    ['a function', { run: () => {} }, 'context.run'],
    ['a hole in a list', { list: [undefined] }, 'context.list.0'],
    ['a class instance', { url: new URL('https://example.com') }, 'context.url'],
  ])('refuses %s in the context, which JSON would change', (_name, context, path) => {
    const flow = flowOver(createMachine({ context: context as Record<string, unknown> }))
    const error = thrownBy(() => startMachine(flow, {}))
    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      cause: { message: expect.stringContaining(`"test.machine": ${path} `) },
    })
  })

  test('refuses a context that contains itself', () => {
    const context: Record<string, unknown> = {}
    context.self = context
    expect(thrownBy(() => startMachine(flowOver(createMachine({ context })), {}))).toMatchObject({
      code: 'INTERNAL_ERROR',
      cause: { message: expect.stringContaining('context.self ') },
    })
  })

  test('refuses an output that JSON would change', () => {
    const flow = flowOver(
      createMachine({
        initial: 'made',
        states: { made: { type: 'final' } },
        output: { at: new Date(0) },
      }),
    )
    expect(thrownBy(() => startMachine(flow, {}))).toMatchObject({
      cause: { message: expect.stringContaining('output.at ') },
    })
  })

  test('takes the same value twice, and drops a field that is undefined', () => {
    const line = { id: 'latte' }
    const context = { first: line, second: line, note: undefined }
    expect(startMachine(flowOver(createMachine({ context })), {}).context).toEqual({
      first: line,
      second: line,
    })
  })

  test('refuses an actor that the context factory spawns', () => {
    const machine = setup({ actors: { kid: createMachine({}) } }).createMachine({
      context: ({ spawn }) => ({ ref: spawn('kid') }),
    })
    expect(thrownBy(() => startMachine(flowOver(machine), {}))).toMatchObject({
      code: 'INTERNAL_ERROR',
      cause: { message: expect.stringContaining('no timers or child actors') },
    })
  })

  test('throws what the context factory throws', () => {
    const flow = flowOver(
      createMachine({
        context: () => {
          throw new Error('no context')
        },
      }),
    )
    expect(() => startMachine(flow, {})).toThrow('no context')
  })
})

describe('applyEvent', () => {
  test('applies events with and without a payload', () => {
    const paid = advance(orderFlow, start(), { type: 'SELECT_PAYMENT', id: 'cash' })
    expect(paid).toMatchObject({ value: 'review', context: { paymentId: 'cash' } })
    expect(advance(orderFlow, paid, { type: 'CONFIRM' })).toMatchObject({
      value: 'processing',
      tags: ['busy'],
    })
  })

  test('finishes with the output', () => {
    const done = advance(
      orderFlow,
      start(),
      { type: 'CONFIRM' },
      { type: 'SUCCESS', orderId: 'order-1' },
    )
    expect(done).toMatchObject({
      value: 'confirmed',
      status: 'done',
      output: { orderId: 'order-1' },
    })
  })

  test('obeys guards', () => {
    const state = start()
    expect(applyEvent(orderFlow, state, { type: 'REMOVE_LINE', index: 7 })).toEqual({
      state,
      changed: false,
    })
    expect(advance(orderFlow, state, { type: 'REMOVE_LINE', index: 0 }).context.lineCount).toBe(0)

    const unpaid = startMachine(orderFlow, { ...latteOrder, paymentMethods: [] })
    expect(applyEvent(orderFlow, unpaid, { type: 'CONFIRM' }).changed).toBe(false)
  })

  test('returns the same state for an event it does not take', () => {
    const state = start()
    const step = applyEvent(orderFlow, state, { type: 'RETRY' })
    expect(step.changed).toBe(false)
    expect(step.state).toBe(state)
  })

  test('leaves the state it was given alone', () => {
    const state = start()
    const before = structuredClone(state)
    advance(orderFlow, state, { type: 'SELECT_PAYMENT', id: 'cash' })
    expect(state).toEqual(before)
  })

  test('moves through nested and parallel states', () => {
    const second = advance(wizardFlow, startMachine(wizardFlow, {}), { type: 'NEXT' })
    expect(second.value).toEqual({ wizard: 'second' })
    expect(advance(wizardFlow, second, { type: 'BACK' }).value).toEqual({ wizard: 'first' })
    expect(advance(wizardFlow, second, { type: 'NEXT' })).toMatchObject({
      value: 'closed',
      status: 'done',
    })
    expect(
      advance(parallelFlow, startMachine(parallelFlow, {}), { type: 'ADD_MILK' }).value,
    ).toEqual({ size: 'small', milk: 'whole' })
  })

  test('takes nothing once done, not even what the root state handles', () => {
    const done = advance(wizardFlow, startMachine(wizardFlow, {}), { type: 'SKIP' })
    expect(done.status).toBe('done')
    expect(applyEvent(wizardFlow, done, { type: 'HELP' }).changed).toBe(false)
    expect(canAccept(wizardFlow, done, { type: 'HELP' })).toBe(false)
  })

  test("refuses XState's own events and wildcards", () => {
    const flow = flowOver(createMachine({ context: {}, on: { '*': { actions: assign({}) } } }))
    const state = startMachine(flow, {})
    expect(canAccept(flow, state, { type: 'ANYTHING' })).toBe(true)
    for (const type of ['xstate.init', 'xstate.done.actor.pay', 'xstate.after.1.a', '*', '']) {
      expect(canAccept(flow, state, { type })).toBe(false)
      expect(applyEvent(flow, state, { type }).changed).toBe(false)
    }
  })

  test('refuses an actor spawned inside assign', () => {
    const machine = setup({ actors: { kid: createMachine({}) } }).createMachine({
      on: {
        KEEP: { actions: assign({ ref: ({ spawn }) => spawn('kid') }) },
        FORGET: {
          actions: assign(({ spawn }) => {
            spawn('kid')
            return {}
          }),
        },
      },
    })
    const flow = flowOver(machine)
    const state = startMachine(flow, {})
    for (const type of ['KEEP', 'FORGET']) {
      expect(thrownBy(() => applyEvent(flow, state, { type }))).toMatchObject({
        code: 'INTERNAL_ERROR',
        cause: { message: expect.stringContaining('no timers or child actors') },
      })
    }
  })

  test('keeps data that looks like an actor reference', () => {
    const flow = flowOver(
      createMachine({
        context: { note: null },
        on: { NOTE: { actions: assign({ note: ({ event }) => event.note }) } },
      }),
      { NOTE: z.object({ note: z.record(z.string(), z.unknown()) }) },
    )
    for (const note of [
      { xstate$$type: 1, id: 'q' },
      { sessionId: 'a', send: 'b', ref: 'c', id: 'd' },
    ]) {
      const state = advance(flow, startMachine(flow, {}), { type: 'NOTE', note })
      const before = structuredClone(state)
      expect(acceptedEvents(flow, state)).toEqual(['NOTE'])
      expect(state).toEqual(before)
      expect(state.context).toEqual({ note })
      expect(restoreMachine(flow, state.persisted).context).toEqual({ note })
    }
  })

  test('refuses a delayed raise, which would never fire', () => {
    const flow = flowOver(
      createMachine({
        on: {
          DIRECT: { actions: raise({ type: 'LATER' }, { delay: 10 }) },
          HIDDEN: {
            actions: enqueueActions(({ enqueue }) =>
              enqueue.raise({ type: 'LATER' }, { delay: 10 }),
            ),
          },
          NOW: { actions: raise({ type: 'LATER' }) },
          SPAWN: {
            actions: enqueueActions(({ enqueue }) =>
              enqueue.spawnChild(createMachine({}), { id: 'child' }),
            ),
          },
        },
      }),
    )
    const state = startMachine(flow, {})
    for (const type of ['DIRECT', 'HIDDEN', 'SPAWN']) {
      expect(thrownBy(() => applyEvent(flow, state, { type }))).toMatchObject({
        code: 'INTERNAL_ERROR',
        cause: { message: expect.stringContaining('no timers or child actors') },
      })
    }
    expect(applyEvent(flow, state, { type: 'NOW' }).changed).toBe(true)
  })
})

describe('acceptedEvents', () => {
  test('lists what the current state takes, in declared order', () => {
    const state = start()
    expect(acceptedEvents(orderFlow, state)).toEqual([
      'SELECT_PAYMENT',
      'REMOVE_LINE',
      'ADD_LINE',
      'CONFIRM',
      'CANCEL',
    ])
    const unpaid = startMachine(orderFlow, { ...latteOrder, paymentMethods: [] })
    expect(acceptedEvents(orderFlow, unpaid)).not.toContain('CONFIRM')
  })

  test('decides an event that has a title and no payload as exactly as one without either', () => {
    const title = 'Place this order'
    for (const CONFIRM of [z.object({}).meta({ title }), z.strictObject({}).meta({ title })]) {
      const flow = { ...orderFlow, events: { ...orderFlow.events, CONFIRM } }
      expect(acceptedEvents(flow, start())).toContain('CONFIRM')
      const unpaid = startMachine(orderFlow, { ...latteOrder, paymentMethods: [] })
      expect(acceptedEvents(flow, unpaid)).not.toContain('CONFIRM')
    }
  })

  test('leaves out internal events, which the machine itself would take', () => {
    const processing = advance(orderFlow, start(), { type: 'CONFIRM' })
    expect(canAccept(orderFlow, processing, { type: 'SUCCESS', orderId: 'forged' })).toBe(true)
    expect(acceptedEvents(orderFlow, processing)).toEqual([])
  })

  test('follows nested and parallel states, and forbidden transitions', () => {
    const first = startMachine(wizardFlow, {})
    expect(acceptedEvents(wizardFlow, first)).toEqual(['NEXT', 'BACK', 'SKIP', 'HELP', 'CANCEL'])
    const second = advance(wizardFlow, first, { type: 'NEXT' })
    expect(acceptedEvents(wizardFlow, second)).toEqual(['NEXT', 'BACK', 'SKIP', 'CANCEL'])

    const large = advance(parallelFlow, startMachine(parallelFlow, {}), { type: 'GROW' })
    expect(acceptedEvents(parallelFlow, large)).toEqual(['ADD_MILK'])
  })

  test('lets an exact transition win over a wildcard', () => {
    const payload = z.object({ id: z.string() })
    const flow = flowOver(
      createMachine({
        initial: 'open',
        context: {},
        states: {
          open: { on: { edit: undefined, 'edit.*': { actions: assign({}) } } },
        },
      }),
      { edit: payload, 'edit.title': payload },
    )
    const state = startMachine(flow, {})
    expect(acceptedEvents(flow, state)).toEqual(['edit.title'])
    expect(canAccept(flow, state, { type: 'edit' })).toBe(false)
  })

  test('is empty for a finished machine', () => {
    const done = advance(orderFlow, start(), { type: 'CANCEL' })
    expect(acceptedEvents(orderFlow, done)).toEqual([])
    const skipped = advance(wizardFlow, startMachine(wizardFlow, {}), { type: 'SKIP' })
    expect(acceptedEvents(wizardFlow, skipped)).toEqual([])
  })
})

describe('restoreMachine', () => {
  test.each([
    ['active', [{ type: 'CONFIRM' }]],
    ['done', [{ type: 'CONFIRM' }, { type: 'SUCCESS', orderId: 'order-1' }]],
  ])('reads back an %s machine from JSON', (_status, events) => {
    const state = advance(orderFlow, start(), ...events)
    const restored = restoreMachine(orderFlow, JSON.parse(JSON.stringify(state.persisted)))
    expect(restored).toEqual(state)
  })

  test('keeps nested values and history', () => {
    const flow = flowOver(
      createMachine({
        initial: 'form',
        states: {
          form: {
            initial: 'name',
            on: { PAUSE: 'paused' },
            states: { name: { on: { NEXT: 'email' } }, email: {}, last: { type: 'history' } },
          },
          paused: { on: { RESUME: 'form.last' } },
        },
      }),
    )
    const paused = advance(flow, startMachine(flow, {}), { type: 'NEXT' }, { type: 'PAUSE' })
    const restored = restoreMachine(flow, JSON.parse(JSON.stringify(paused.persisted)))
    expect(advance(flow, restored, { type: 'RESUME' }).value).toEqual({ form: 'email' })
  })

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['text', 'garbage'],
    ['an empty object', {}],
    ['an unknown state', { status: 'active', value: 'gone', context: {}, children: {} }],
    ['a missing value', { status: 'active', context: {}, children: {} }],
    ['a missing context', { status: 'active', value: 'review', children: {} }],
    ['a failed machine', { status: 'error', value: 'review', context: {}, children: {} }],
  ])('throws STATE_CONFLICT for %s', (_name, persisted) => {
    const error = thrownBy(() => restoreMachine(orderFlow, persisted))
    expect(error).toBeInstanceOf(FlowError)
    expect(error).toMatchObject({ code: 'STATE_CONFLICT', details: { intentId: 'order.place' } })
  })
})

const damagedValues: [string, unknown][] = [
  ['a number', 5],
  ['a list', []],
  ['an empty object', {}],
  ['an inherited name', 'toString'],
  ['an empty name', ''],
  ['two states at once', { review: {}, processing: {} }],
  ['a state id', { '#order': 'review' }],
]

describe('a damaged state value', () => {
  test.each(damagedValues)('%s does not restart the Flow', (_name, value) => {
    const { context, persisted } = start()
    const conflict = { code: 'STATE_CONFLICT', details: { intentId: 'order.place' } }
    expect(
      thrownBy(() => restoreMachine(orderFlow, { ...(persisted as object), value })),
    ).toMatchObject(conflict)
    expect(
      thrownBy(() => restoreFromSnapshot(orderFlow, { state: value as string, context })),
    ).toMatchObject(conflict)
  })

  test('is not the same as one from an older version of the machine', () => {
    const { persisted } = startMachine(wizardFlow, {})
    const restore = (flow: FlowDefinition, value: unknown) =>
      restoreMachine(flow, { ...(persisted as object), value }).value
    expect(restore(wizardFlow, 'wizard')).toEqual({ wizard: 'first' })
    expect(restore(parallelFlow, { size: 'large' })).toEqual({ size: 'large', milk: 'none' })
    expect(restore(parallelFlow, { size: 'large', milk: {} })).toEqual({
      size: 'large',
      milk: 'none',
    })
  })

  test('leaves a machine without states alone', () => {
    const flow = flowOver(createMachine({ context: { count: 1 } }))
    const state = startMachine(flow, {})
    expect(state.value).toEqual({})
    expect(restoreMachine(flow, state.persisted)).toEqual(state)
    expect(restoreFromSnapshot(flow, { state: {}, context: { count: 1 } })).toEqual(state)
  })
})

describe('restoreFromSnapshot', () => {
  test('rebuilds a machine that a client can predict with', () => {
    const { value, context } = start()
    const state = restoreFromSnapshot(orderFlow, { state: value, context })
    expect(state).toEqual(start())
    expect(advance(orderFlow, state, { type: 'CONFIRM' }).value).toBe('processing')
  })

  test('recognises a finished machine', () => {
    const output = { orderId: 'order-1' }
    const context = { ...start().context, ...output }
    expect(restoreFromSnapshot(orderFlow, { state: 'confirmed', context, output })).toMatchObject({
      status: 'done',
      output,
    })
  })

  test('throws STATE_CONFLICT for a state the machine does not have', () => {
    expect(
      thrownBy(() => restoreFromSnapshot(orderFlow, { state: 'gone', context: {} })),
    ).toMatchObject({ code: 'STATE_CONFLICT' })
  })
})

describe('stateMeta', () => {
  test('resolves a child from the context and props', () => {
    const adding = advance(orderFlow, start(), { type: 'ADD_LINE' })
    expect(stateMeta(orderFlow, adding, latteOrder)).toEqual({
      child: {
        intentId: 'menu.browse',
        displayMode: 'modal',
        entities: { lineCount: 1, firstLine: 'latte' },
      },
    })
  })

  test('resolves a follow-up from the context and props', () => {
    const confirmed = advance(
      orderFlow,
      start(),
      { type: 'CONFIRM' },
      { type: 'SUCCESS', orderId: 'order-1' },
    )
    expect(stateMeta(orderFlow, confirmed, latteOrder)).toEqual({
      followUp: {
        intentId: 'order.track',
        label: 'Track Order',
        entities: { orderId: 'order-1', lines: 1 },
      },
    })
  })

  test('takes a follow-up given as a bare intentId', () => {
    const cancelled = advance(orderFlow, start(), { type: 'CANCEL' })
    expect(stateMeta(orderFlow, cancelled, latteOrder)).toEqual({
      followUp: { intentId: 'menu.browse' },
    })
  })

  test('is empty for a state without meta', () => {
    expect(stateMeta(orderFlow, start(), latteOrder)).toEqual({})
  })

  test('lets the innermost state decide', () => {
    const flow = flowOver(
      createMachine({
        initial: 'outer',
        states: {
          outer: {
            meta: { child: { intentId: 'outer.child' } },
            initial: 'inner',
            states: { inner: { meta: { child: { intentId: 'inner.child' } } } },
          },
        },
      }),
    )
    expect(stateMeta(flow, startMachine(flow, {}), {})).toEqual({
      child: { intentId: 'inner.child' },
    })
  })
})

test('matchesState compares state values without a machine', () => {
  expect(matchesState('wizard', { wizard: 'second' })).toBe(true)
  expect(matchesState({ wizard: 'second' }, { wizard: 'second' })).toBe(true)
  expect(matchesState({ wizard: 'first' }, { wizard: 'second' })).toBe(false)
  expect(matchesState('review', 'processing')).toBe(false)
})
