import { createMachine, setup } from 'xstate'
import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import * as mini from 'zod/mini'
import { aboutRecords, optionalPayloads, plainMachines, withoutEvents } from './flow.test-d.ts'
import {
  checkPermissions,
  defineFlow,
  FlowDefinitionError,
  parseClientEvent,
  parseHandlerResult,
  type FlowDefinition,
} from './index.ts'
import { orderFlow } from './place-order.test.fixture.ts'

const machine = createMachine({
  initial: 'open',
  states: {
    open: { on: { CLOSE: 'closed', RENAME: 'open', SAVED: 'closed', 'done.*': 'open' } },
    closed: { type: 'final' },
  },
})

/** A valid definition with some parts replaced, untyped so that a test can break it */
function define(changes: Record<string, unknown> = {}): FlowDefinition {
  const config = {
    intentId: 'note.edit',
    meta: { title: 'Edit Note', description: 'Edits a note' },
    schema: z.object({ id: z.string() }),
    machine,
    ...changes,
  }
  return defineFlow(config as never)
}

function definitionError(changes: Record<string, unknown>): FlowDefinitionError {
  try {
    define(changes)
  } catch (error) {
    if (error instanceof FlowDefinitionError) return error
    throw error
  }
  throw new Error('defineFlow accepted the definition')
}

const idOf = (): string => '1001'

const machineWithInnerState = (state: object) =>
  createMachine({
    initial: 'outer',
    states: { outer: { initial: 'inner', states: { inner: state } } },
  })

describe('defineFlow', () => {
  test('fills in the defaults', () => {
    const flow = define()
    expect(flow.meta).toEqual({
      title: 'Edit Note',
      description: 'Edits a note',
      displayMode: 'inline',
      dismissable: true,
      collapseOn: 'same-flow',
    })
    expect(Object.keys(flow.events)).toEqual([])
    expect(z.safeParse(flow.entities, {}).success).toBe(true)
    expect(flow).not.toHaveProperty('version')
  })

  test('keeps what it was given', () => {
    const permissions = { auth: 'authenticated' }
    const flow = define({
      version: '2.0.0',
      permissions,
      meta: { title: 'T', description: 'D', displayMode: 'sheet', dismissable: false },
    })
    expect(flow).toMatchObject({
      version: '2.0.0',
      permissions,
      meta: { displayMode: 'sheet', dismissable: false },
    })
    expect(Object.keys(orderFlow.internalEvents)).toEqual(['SUCCESS', 'FAILURE'])
  })

  test('looks up no inherited name among its events', () => {
    expect(orderFlow.events['toString' as never]).toBeUndefined()
    expect(orderFlow.events['constructor' as never]).toBeUndefined()
  })

  test('is immutable', () => {
    const flow = define()
    expect(() => Object.assign(flow, { intentId: 'other.id' })).toThrow(TypeError)
    expect(() => Object.assign(flow.events, { HACK: null })).toThrow(TypeError)
  })

  test('keeps its permissions when the object it was given changes', () => {
    const permissions = { roles: ['admin'], scopes: ['write'] }
    const flow = define({ permissions })
    permissions.roles.pop()
    permissions.scopes = []
    expect(flow.permissions).toEqual({ roles: ['admin'], scopes: ['write'] })
    expect(checkPermissions(flow.permissions, {})).toMatchObject({ allowed: false })
    expect(() => flow.permissions?.roles?.pop()).toThrow(TypeError)
    expect(() => Object.assign(flow.permissions!, { roles: [] })).toThrow(TypeError)
  })

  test.each(['roles', 'scopes', 'features'])(
    'refuses permissions.%s that is not a list',
    (rule) => {
      expect(definitionError({ permissions: { [rule]: 'admin' } }).path).toBe(`permissions.${rule}`)
      expect(definitionError({ permissions: { [rule]: [1] } }).path).toBe(`permissions.${rule}`)
    },
  )

  test.each(['authentication', 'Authenticated', '', null, true])(
    'refuses permissions.auth %j, which would let anyone in',
    (auth) => {
      expect(definitionError({ permissions: { auth } })).toMatchObject({
        intentId: 'note.edit',
        path: 'permissions.auth',
      })
    },
  )

  test('refuses permissions with a rule that does not exist', () => {
    expect(definitionError({ permissions: { role: ['admin'] } }).path).toBe('permissions.role')
    expect(definitionError({ permissions: 'authenticated' }).path).toBe('permissions')
  })

  test('refuses a display mode that no client knows', () => {
    const meta = { title: 'T', description: 'D', displayMode: 'dialog' }
    expect(definitionError({ meta })).toMatchObject({
      path: 'meta.displayMode',
      message: expect.stringContaining('inline, modal, fullscreen, sheet'),
    })
  })

  test('a Flow that says nothing collapses on a newer one of the same Flow', () => {
    expect(define().meta.collapseOn).toBe('same-flow')
    const meta = { title: 'T', description: 'D', collapseOn: 'never' }
    expect(define({ meta }).meta.collapseOn).toBe('never')
  })

  test('refuses a collapseOn it does not know', () => {
    const meta = { title: 'T', description: 'D', collapseOn: 'same_flow' }
    expect(definitionError({ meta })).toMatchObject({
      path: 'meta.collapseOn',
      message: expect.stringContaining('must be one of same-flow, any-flow, never'),
    })
  })

  test('keeps what a Flow is about', () => {
    const about = { record: 'id', id: idOf, event: () => 'SAVED' }
    const flow = define({ about })
    expect(flow.about).toEqual(about)
    expect(Object.isFrozen(flow.about)).toBe(true)
    expect(define()).not.toHaveProperty('about')
  })

  test.each([
    [
      'a record that is no prop',
      { record: 'ordr', id: idOf },
      'about.record: "ordr" is no prop of the schema',
    ],
    ['an id that is no function', { record: 'id', id: '1' }, 'about.id: must be a function'],
    [
      'an event that is no function',
      { record: 'id', id: idOf, event: 'SAVED' },
      'about.event: must be a function',
    ],
  ])('refuses %s', (_what, about, message) => {
    expect(definitionError({ about }).message).toBe(`Flow "note.edit": ${message}`)
  })

  test('accepts the definitions of the type tests', () => {
    expect(() => [
      optionalPayloads(),
      plainMachines(),
      withoutEvents(),
      aboutRecords(),
    ]).not.toThrow()
  })

  test('accepts mini schemas', () => {
    expect(() =>
      define({
        schema: mini.object({ id: mini.string() }),
        events: { RENAME: mini.object({ title: mini.string() }) },
      }),
    ).not.toThrow()
  })

  test.each([
    'order',
    'Order.place',
    'order.',
    '.place',
    'order..place',
    '1order.place',
    'a.b-c',
    '',
  ])('refuses the intentId %j', (intentId) => {
    expect(definitionError({ intentId })).toMatchObject({ intentId, path: 'intentId' })
  })

  test.each([
    ['meta.title', { description: 'D' }],
    ['meta.title', { title: ' ', description: 'D' }],
    ['meta.description', { title: 'T' }],
    ['meta.title', undefined],
  ])('requires %s', (path, meta) => {
    expect(definitionError({ meta }).path).toBe(path)
  })

  test.each([
    ['a date', z.date()],
    ['a coerced date', z.coerce.date()],
    ['a transform', z.string().transform(Number)],
    ['a preprocess', z.preprocess(String, z.string())],
    ['a map', z.map(z.string(), z.string())],
    ['a set', z.set(z.string())],
    ['a bigint', z.bigint()],
    ['a custom type', z.custom()],
    ['a file', z.file()],
  ])('refuses %s in every schema', (_name, value) => {
    const unsafe = z.object({ list: z.array(z.object({ value })) })
    const nested = 'properties/list/items/properties/value'
    expect(definitionError({ schema: unsafe }).path).toBe(`schema/${nested}`)
    expect(definitionError({ entities: unsafe }).path).toBe(`entities/${nested}`)
    expect(definitionError({ events: { RENAME: unsafe } }).path).toBe(`events.RENAME/${nested}`)
    expect(definitionError({ internalEvents: { SAVED: unsafe } }).path).toBe(
      `internalEvents.SAVED/${nested}`,
    )
  })

  test.each([
    ['a string', z.string()],
    ['a union', z.union([z.object({ a: z.string() }), z.object({ b: z.string() })])],
    ['something that is not a Zod 4 schema', { parse: () => ({}) }],
    ['nothing', undefined],
  ])('refuses %s as the props schema', (_name, schema) => {
    expect(definitionError({ schema }).message).toBe(
      'Flow "note.edit": schema: must be a Zod 4 z.object(...)',
    )
  })

  test('refuses a payload that is not an object, or that declares "type"', () => {
    expect(definitionError({ events: { RENAME: z.string() } }).path).toBe('events.RENAME')
    expect(definitionError({ events: { RENAME: z.object({ type: z.string() }) } }).path).toBe(
      'events.RENAME/properties/type',
    )
    expect(
      definitionError({ internalEvents: { SAVED: z.object({ type: z.string() }) } }).path,
    ).toBe('internalEvents.SAVED/properties/type')
  })

  test('refuses a machine that invokes or waits, at any depth', () => {
    expect(
      definitionError({ machine: machineWithInnerState({ invoke: { src: 'load' } }) }).path,
    ).toBe('machine.states.outer.states.inner.invoke')
    expect(
      definitionError({ machine: machineWithInnerState({ after: { 1000: 'inner' } }) }).path,
    ).toBe('machine.states.outer.states.inner.after')
    expect(definitionError({ machine: createMachine({ invoke: { src: 'load' } }) }).path).toBe(
      'machine.invoke',
    )
  })

  test('refuses something that is not a machine', () => {
    expect(definitionError({ machine: {} }).path).toBe('machine')
    expect(definitionError({ machine: undefined }).path).toBe('machine')
  })

  test('refuses an event in both maps', () => {
    const error = definitionError({ events: { CLOSE: null }, internalEvents: { CLOSE: null } })
    expect(error.path).toBe('events.CLOSE')
    expect(error.message).toContain('also in internalEvents')
  })

  test('reserves the xstate. and done. prefixes, and wildcards', () => {
    expect(definitionError({ events: { 'xstate.init': null } }).message).toContain('reserved')
    expect(definitionError({ internalEvents: { 'xstate.stop': null } }).message).toContain(
      'reserved',
    )
    expect(definitionError({ events: { 'done.selected': null } }).message).toContain('reserved')
    // XState matches a bare "done" to "done.*"
    expect(definitionError({ events: { done: null } }).message).toContain('reserved')
    expect(definitionError({ internalEvents: { 'done.*': null } }).path).toBe(
      'internalEvents.done.*',
    )
  })

  test('lets a parent declare the completion events of its children', () => {
    const output = z.object({ output: z.object({ id: z.string() }) })
    expect(() => define({ internalEvents: { 'done.selected': output } })).not.toThrow()
  })

  test('refuses an event that no state handles', () => {
    expect(definitionError({ events: { ZAP: null } }).path).toBe('events.ZAP')
    expect(definitionError({ internalEvents: { ZAP: null } }).path).toBe('internalEvents.ZAP')
    // Forbidden everywhere is the same as not handled
    const forbidding = setup({}).createMachine({ on: { ZAP: undefined } })
    expect(definitionError({ machine: forbidding, events: { ZAP: null } }).path).toBe('events.ZAP')
  })

  test.each([
    ['nothing', {}],
    ['only reenter', { reenter: true }],
  ])('explains why a transition with %s does not handle the event', (_name, transition) => {
    const refreshing = createMachine({ on: { REFRESH: transition } })
    expect(definitionError({ machine: refreshing, events: { REFRESH: null } }).message).toContain(
      'needs a target or an action',
    )
  })

  test('refuses a final state whose output the root would lose', () => {
    const states = { picked: { type: 'final', output: { id: 1 } } } as const
    expect(definitionError({ machine: createMachine({ initial: 'picked', states }) }).path).toBe(
      'machine.states.picked.output',
    )
    const passedOn = createMachine({
      initial: 'picked',
      states,
      output: ({ event }) => event.output,
    })
    expect(() => define({ machine: passedOn })).not.toThrow()
  })

  test('takes a wildcard transition as handling every event', () => {
    const catchAll = createMachine({ on: { '*': { actions: () => {} } } })
    expect(() => define({ machine: catchAll, events: { ZAP: null } })).not.toThrow()
  })
})

describe('parseClientEvent', () => {
  const flow = define({
    events: {
      CLOSE: null,
      RENAME: z.strictObject({ title: z.string(), draft: z.boolean().default(true) }),
    },
    internalEvents: { SAVED: null },
  })

  test('drops what a client adds to an event without a payload', () => {
    expect(parseClientEvent(flow, { type: 'CLOSE', admin: true })).toEqual({
      ok: true,
      event: { type: 'CLOSE' },
    })
  })

  test('parses the payload and fills in its defaults', () => {
    expect(parseClientEvent(flow, { type: 'RENAME', title: 'New' })).toEqual({
      ok: true,
      event: { type: 'RENAME', title: 'New', draft: true },
    })
  })

  test('reports a payload that does not fit', () => {
    expect(parseClientEvent(flow, { type: 'RENAME', title: 1 })).toEqual({
      ok: false,
      code: 'INVALID_PAYLOAD',
      issues: [{ path: 'title', code: 'invalid_type', message: expect.any(String) }],
    })
  })

  test.each(['SAVED', 'NOPE', 'done.selected', 'toString', '__proto__'])(
    'refuses %s, which is not a client event',
    (type) => {
      expect(parseClientEvent(flow, { type })).toEqual({
        ok: false,
        code: 'INVALID_EVENT',
        issues: [],
      })
    },
  )
})

describe('parseHandlerResult', () => {
  const flow = define({
    events: { CLOSE: null },
    internalEvents: {
      SAVED: null,
      RENAMED: z.object({ title: z.string(), draft: z.boolean().default(true) }),
    },
    machine: createMachine({
      on: Object.fromEntries(
        ['CLOSE', 'SAVED', 'RENAMED'].map((type) => [type, { actions: () => {} }]),
      ),
    }),
  })

  test.each<[string, unknown, object]>([
    ['nothing', undefined, {}],
    ['null', null, {}],
    ['an empty object', {}, {}],
    ['keys without a value', { event: undefined, props: undefined }, {}],
    ['props', { props: { title: 'New' } }, { props: { title: 'New' } }],
    ['an event by name', { event: 'SAVED' }, { event: { type: 'SAVED' } }],
    [
      'fields of an event that has no payload',
      { event: { type: 'SAVED', by: 'ada' } },
      { event: { type: 'SAVED' } },
    ],
    [
      'an event with a payload, and props',
      { event: { type: 'RENAMED', title: 'New', by: 'ada' }, props: {} },
      { event: { type: 'RENAMED', title: 'New', draft: true }, props: {} },
    ],
    [
      'an event the Flow does not declare, which the machine decides on',
      { event: { type: 'done.selected', output: 1 } },
      { event: { type: 'done.selected', output: 1 } },
    ],
  ])('reads %s', (_, returned, expected) => {
    expect(parseHandlerResult(flow, returned)).toEqual({ ok: true, ...expected })
  })

  test.each<[string, unknown, string]>([
    ['no object', 'SAVED', 'returned a string instead of { event, props }'],
    ['a misspelt key', { evnt: 'SAVED' }, 'returned "evnt"; only "event" and "props" are read'],
    ['props that are no object', { props: 'title' }, 'returned props that are not an object'],
    ['a list of props', { props: ['title'] }, 'returned props that are not an object'],
    ['an event without a type', { event: { title: 'New' } }, 'raised an event without a type'],
    ['null for an event', { event: null }, 'raised an event without a type'],
    ['a client event', { event: 'CLOSE' }, 'raised CLOSE, which is an event for clients'],
    [
      'a wrong payload',
      { event: { type: 'RENAMED', title: 1 } },
      'raised RENAMED with a wrong payload (title: ',
    ],
  ])('refuses %s', (_, returned, reason) => {
    expect(parseHandlerResult(flow, returned)).toEqual({
      ok: false,
      reason: expect.stringContaining(reason),
    })
  })
})
