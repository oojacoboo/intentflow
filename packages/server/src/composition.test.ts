import { defineFlow, type FlowSnapshot } from '@intentflow/core'
import { assign, createMachine, setup, type AnyStateMachine } from 'xstate'
import * as z from 'zod'
import { describe, expect, test } from 'vitest'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowOutput,
  type FlowRegistration,
  type HydrateInput,
} from './index.ts'
import {
  collect,
  createShopServer,
  customer,
  errorsIn,
  lastSnapshot,
  snapshotsIn,
  thread,
} from './testing/fixtures.ts'

const session = customer
const threadId = thread

const steps = (outputs: FlowOutput[]) =>
  snapshotsIn(outputs).map(({ intentId, state, status }) => [intentId, state, status])

const dismiss = (
  { flows }: ReturnType<typeof createShopServer>,
  instanceId: string,
  eventId = 'close-1',
) => collect(flows.dismiss({ instanceId, eventId, session, threadId }))

/** An order waiting for a drink from the menu */
async function openMenu(server = createShopServer()) {
  const parent = await server.open('order.place')
  const outputs = await server.send(parent.instanceId, 'ADD_ITEM', 'add-1')
  return {
    server,
    parentId: parent.instanceId,
    child: lastSnapshot(outputs, 'menu.browse'),
    outputs,
  }
}

describe('a child Flow', () => {
  test('starts when its parent enters the state', async () => {
    const { outputs, child, parentId } = await openMenu()
    expect(outputs.map(({ type }) => type)).toEqual(['flow', 'step', 'step', 'flow'])
    expect(steps(outputs)).toEqual([
      ['order.place', 'adding', 'active'],
      ['menu.browse', 'browsing', 'active'],
    ])
    expect(child).toMatchObject({ parentInstanceId: parentId, displayMode: 'modal', revision: 1 })
    expect(child.ackEventIds).toBeUndefined()
  })

  test('hands its output to the parent and closes', async () => {
    const { server, child, parentId } = await openMenu()
    const outputs = await server.send(child.instanceId, { type: 'SELECT', drinkId: 'espresso' })
    expect(steps(outputs)).toEqual([
      ['menu.browse', 'selected', 'done'],
      ['menu.browse', 'selected', 'dismissed'],
      ['order.place', 'review', 'active'],
      ['order.place', 'review', 'active'],
    ])
    expect(snapshotsIn(outputs)[1]).toMatchObject({ dismissReason: 'completed' })
    expect(errorsIn(outputs)).toEqual([])
    const parent = await server.flows.get({ instanceId: parentId, session })
    expect(parent.props.drinks).toMatchObject([{ id: 'latte' }, { id: 'espresso' }])
    // The event belonged to the child
    expect(parent.ackEventIds).toEqual(['add-1'])
    expect(await collect(server.flows.sync({ session, threadId }))).toHaveLength(1)
  })

  test('tells the parent when it is dismissed', async () => {
    const { server, child } = await openMenu()
    const outputs = await dismiss(server, child.instanceId)
    expect(steps(outputs)).toEqual([
      ['menu.browse', 'browsing', 'dismissed'],
      ['order.place', 'review', 'active'],
    ])
    expect(snapshotsIn(outputs)[0]).toMatchObject({ dismissReason: 'cancelled' })
  })

  test('is dismissed with its parent', async () => {
    const { server, parentId } = await openMenu()
    const outputs = await dismiss(server, parentId)
    expect(steps(outputs)).toEqual([
      ['menu.browse', 'browsing', 'dismissed'],
      ['order.place', 'adding', 'dismissed'],
    ])
  })

  test('closes when the parent leaves the state another way', async () => {
    const { server, parentId } = await openMenu()
    const outputs = await server.send(parentId, 'CANCEL')
    expect(steps(outputs)).toEqual([
      ['order.place', 'cancelled', 'done'],
      ['menu.browse', 'browsing', 'dismissed'],
    ])
  })

  test('tells the parent when another overlay replaces it', async () => {
    const { server, child } = await openMenu()
    const outputs = await collect(
      server.flows.invoke({
        intentId: 'order.track',
        entities: { orderId: 'a' },
        displayMode: 'modal',
        session,
        threadId,
      }),
    )
    expect(steps(outputs)).toEqual([
      ['menu.browse', 'browsing', 'dismissed'],
      ['order.track', 'viewing', 'active'],
      ['order.place', 'review', 'active'],
    ])
    expect(snapshotsIn(outputs)[0]).toMatchObject({
      instanceId: child.instanceId,
      dismissReason: 'replaced',
    })
  })

  test('sends the parent back when it cannot start', async () => {
    const server = createShopServer()
    server.shop.readMenu = () => {
      throw new Error('no menu')
    }
    const { instanceId } = await server.open('order.place')
    const outputs = await server.send(instanceId, 'ADD_ITEM', 'add-1')
    expect(steps(outputs)).toEqual([
      ['order.place', 'adding', 'active'],
      ['order.place', 'review', 'active'],
    ])
    expect(errorsIn(outputs)).toMatchObject([
      { code: 'HYDRATION_FAILED', instanceId, eventId: 'add-1' },
    ])
  })

  test('opens again when the parent could not take its result', async () => {
    const { server, child, parentId } = await openMenu()
    server.shop.addDrink = () => {
      throw new Error('basket is full')
    }
    const outputs = await server.send(
      child.instanceId,
      { type: 'SELECT', drinkId: 'latte' },
      'pick-1',
    )
    expect(steps(outputs)).toEqual([
      ['menu.browse', 'selected', 'done'],
      ['menu.browse', 'selected', 'dismissed'],
      ['order.place', 'review', 'active'],
      ['order.place', 'adding', 'active'],
      ['menu.browse', 'browsing', 'active'],
    ])
    expect(errorsIn(outputs)).toMatchObject([
      { code: 'MUTATION_FAILED', instanceId: parentId, eventId: 'pick-1' },
    ])
    server.shop.addDrink = undefined
    const reopened = lastSnapshot(outputs, 'menu.browse')
    expect(reopened.instanceId).not.toBe(child.instanceId)
    const retried = await server.send(reopened.instanceId, { type: 'SELECT', drinkId: 'latte' })
    expect(lastSnapshot(retried, 'order.place')).toMatchObject({ state: 'review' })
  })

  test('is not told to a parent whose Flow the session may no longer use', async () => {
    const { server, child, parentId } = await openMenu()
    const outputs = await collect(
      server.flows.dismiss({
        instanceId: child.instanceId,
        eventId: 'close-1',
        session: { userId: 'ada' },
        threadId,
      }),
    )
    expect(errorsIn(outputs)).toMatchObject([{ code: 'PERMISSION_DENIED', instanceId: parentId }])
  })

  test('keeps its parent from expiring', async () => {
    const chatty = registration(
      'step.long',
      createMachine({
        initial: 'open',
        states: { open: { on: { TICK: { actions: assign({}) } } } },
      }),
      { events: { TICK: null } },
    )
    const parent = registration(
      'long.parent',
      createMachine({
        initial: 'waiting',
        states: { waiting: { meta: { child: { intentId: 'step.long' } } } },
      }),
    )
    const { flows, send, clock } = createShopServer({ extraFlows: [parent, chatty] })
    const opened = await collect(flows.invoke({ intentId: 'long.parent', session, threadId }))
    const childId = lastSnapshot(opened, 'step.long').instanceId
    clock.time += 20 * 60_000
    await send(childId, 'TICK')
    clock.time += 20 * 60_000
    await send(childId, 'TICK')
    const live = snapshotsIn(await collect(flows.sync({ session, threadId })))
    expect(live.map(({ intentId, revision }) => [intentId, revision])).toEqual([
      ['long.parent', 1],
      ['step.long', 3],
    ])
  })

  test('is kept from expiring by an event in its parent', async () => {
    const parent = registration(
      'long.parent',
      createMachine({
        initial: 'waiting',
        states: {
          waiting: {
            meta: { child: { intentId: 'step.one' } },
            on: { TICK: { actions: assign({}) }, 'done.*': 'over' },
          },
          over: { type: 'final' },
        },
      }),
      { events: { TICK: null } },
    )
    const { flows, send, clock } = createShopServer({ extraFlows: [parent, child('step.one')] })
    const opened = await collect(flows.invoke({ intentId: 'long.parent', session, threadId }))
    const parentId = lastSnapshot(opened, 'long.parent').instanceId
    clock.time += 20 * 60_000
    await send(parentId, 'TICK')
    clock.time += 15 * 60_000
    const live = snapshotsIn(await collect(flows.sync({ session, threadId })))
    expect(live.map(({ intentId, revision }) => [intentId, revision])).toEqual([
      ['long.parent', 2],
      ['step.one', 1],
    ])
    const finished = await send(live[1]!.instanceId, 'NEXT')
    expect(lastSnapshot(finished, 'long.parent').state).toBe('over')
  })

  test('two events at once, in the parent and in the child, do not wait for each other for ever', async () => {
    const { server, child, parentId } = await openMenu()
    await Promise.all([
      server.send(child.instanceId, { type: 'SELECT', drinkId: 'espresso' }),
      dismiss(server, parentId),
      server.open('order.place'),
    ])
    const live = snapshotsIn(await collect(server.flows.sync({ session, threadId })))
    expect(live).toMatchObject([{ intentId: 'order.place', state: 'review' }])
  })

  test('can be started by the application for a parent that does not wait for it', async () => {
    const server = createShopServer()
    const parent = await server.open('order.place')
    const invoked = await collect(
      server.flows.invoke({
        intentId: 'menu.browse',
        parentInstanceId: parent.instanceId,
        session,
        threadId,
      }),
    )
    const child = lastSnapshot(invoked, 'menu.browse')
    expect(child.parentInstanceId).toBe(parent.instanceId)
    const outputs = await server.send(child.instanceId, { type: 'SELECT', drinkId: 'latte' })
    // The order handles no "done." event in review, which is no fault here
    expect(errorsIn(outputs)).toEqual([])
    const refused = await collect(
      server.flows.invoke({
        intentId: 'menu.browse',
        parentInstanceId: 'unknown',
        session,
        threadId,
      }),
    )
    expect(errorsIn(refused)[0]?.code).toBe('INSTANCE_NOT_FOUND')
  })
})

/** Registers a Flow around a machine, with one example */
function registration(
  intentId: string,
  machine: AnyStateMachine,
  more: { events?: Record<string, null>; hydrate?: (input: HydrateInput) => object } = {},
): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: intentId, description: intentId },
    entities: z.object({ from: z.string().optional() }),
    schema: z.object({ from: z.string().optional() }),
    events: more.events,
    machine,
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: [intentId] }),
    ...(more.hydrate && { hydrator: defineHydrator({ flow, hydrate: more.hydrate as never }) }),
  }
}

/** A Flow that finishes on NEXT and says which one it was */
const child = (intentId: string) =>
  registration(
    intentId,
    setup({ types: {} as { output: { from: string } } }).createMachine({
      initial: 'open',
      output: { from: intentId },
      states: { open: { on: { NEXT: 'finished' } }, finished: { type: 'final' } },
    }),
    { events: { NEXT: null } },
  )

describe('chains of child Flows', () => {
  test('a parent that reaches another child state goes on to the next child', async () => {
    const parents: (FlowSnapshot | undefined)[] = []
    const wizard = registration(
      'wizard.run',
      setup({
        types: {} as {
          context: { log: string[] }
          events: { type: 'done.finished'; output: { from: string } } | { type: 'done.dismissed' }
        },
        actions: {
          remember: assign({
            log: ({ context, event }) =>
              'output' in event ? [...context.log, event.output.from] : context.log,
          }),
        },
      }).createMachine({
        context: { log: [] },
        initial: 'first',
        states: {
          first: {
            meta: { child: { intentId: 'step.one' } },
            on: { 'done.finished': { target: 'second', actions: 'remember' } },
          },
          second: {
            meta: {
              child: {
                intentId: 'step.two',
                displayMode: 'sheet',
                entities: ({ context }: { context: { log: string[] } }) => ({
                  from: context.log[0],
                }),
              },
            },
            on: { 'done.finished': { target: 'third', actions: 'remember' } },
          },
          third: {
            meta: { child: { intentId: 'step.one' } },
            on: { 'done.*': { target: 'complete', actions: 'remember' } },
          },
          complete: { type: 'final' },
        },
      }),
    )
    const stepTwo = child('step.two')
    const { flows, send } = createShopServer({
      extraFlows: [
        wizard,
        child('step.one'),
        {
          ...stepTwo,
          hydrator: defineHydrator({
            flow: stepTwo.flow,
            hydrate({ entities, parent }) {
              parents.push(parent)
              return entities
            },
          }),
        },
      ],
    })
    const opened = await collect(flows.invoke({ intentId: 'wizard.run', session, threadId }))
    const wizardId = lastSnapshot(opened, 'wizard.run').instanceId
    const first = lastSnapshot(opened, 'step.one')

    const second = lastSnapshot(await send(first.instanceId, 'NEXT'), 'step.two')
    expect(second).toMatchObject({
      props: { from: 'step.one' },
      displayMode: 'sheet',
      parentInstanceId: wizardId,
    })
    expect(parents).toMatchObject([{ instanceId: wizardId, state: 'second' }])

    const third = lastSnapshot(await send(second.instanceId, 'NEXT'), 'step.one')
    expect(third.instanceId).not.toBe(first.instanceId)
    const last = await send(third.instanceId, 'NEXT')
    expect(lastSnapshot(last, 'wizard.run')).toMatchObject({
      status: 'done',
      state: 'complete',
      context: { log: ['step.one', 'step.two', 'step.one'] },
    })
  })

  test('a parent that does not handle the end of its child is a fault, not a loop', async () => {
    const parent = registration(
      'deaf.parent',
      createMachine({
        initial: 'waiting',
        states: {
          waiting: { meta: { child: { intentId: 'step.one' } }, on: { STOP: 'over' } },
          over: { type: 'final' },
        },
      }),
      { events: { STOP: null } },
    )
    const server = createShopServer({ extraFlows: [parent, child('step.one')] })
    const opened = await collect(
      server.flows.invoke({ intentId: 'deaf.parent', session, threadId }),
    )
    const outputs = await dismiss(server, lastSnapshot(opened, 'step.one').instanceId)
    expect(errorsIn(outputs)).toMatchObject([{ code: 'INTERNAL_ERROR' }])
    expect(server.errors[0]?.error.cause).toMatchObject({
      message: expect.stringContaining('does not handle "done.dismissed"'),
    })
  })

  test('a child that is not registered is reported by name', async () => {
    const parent = registration(
      'lost.parent',
      createMachine({
        initial: 'waiting',
        states: {
          waiting: { meta: { child: { intentId: 'no.such' } }, on: { 'done.*': 'over' } },
          over: { type: 'final' },
        },
      }),
    )
    const extraFlows = [parent, child('no.such')]
    // createRegistry refuses this, but a registry can be something else than what it made
    const { registry } = createShopServer({ extraFlows })
    const { flows, errors } = createShopServer({
      registry: {
        ...registry,
        getRegistration: (intentId) =>
          intentId === 'no.such' ? undefined : registry.getRegistration(intentId),
      },
    })
    const outputs = await collect(flows.invoke({ intentId: 'lost.parent', session, threadId }))
    expect(lastSnapshot(outputs, 'lost.parent').status).toBe('done')
    expect(errors[0]?.error.cause).toMatchObject({
      message: expect.stringContaining('child "no.such" is not registered'),
    })
  })

  test.each([
    [
      'a Flow that is its own child',
      createMachine({
        initial: 'waiting',
        states: {
          waiting: { meta: { child: { intentId: 'loop.run' } }, on: { 'done.*': 'over' } },
          over: { type: 'final' },
        },
      }),
    ],
    [
      'a Flow that starts a finished child again and again',
      createMachine({
        initial: 'one',
        states: {
          one: { meta: { child: { intentId: 'step.none' } }, on: { 'done.*': 'two' } },
          two: { meta: { child: { intentId: 'step.none' } }, on: { 'done.*': 'one' } },
        },
      }),
    ],
  ])('%s ends with an error', async (_, machine) => {
    const finished = registration(
      'step.none',
      createMachine({ initial: 'over', states: { over: { type: 'final' } } }),
    )
    const { flows, errors } = createShopServer({
      extraFlows: [registration('loop.run', machine), finished],
    })
    const outputs = await collect(flows.invoke({ intentId: 'loop.run', session, threadId }))
    expect(errorsIn(outputs)).toMatchObject([{ code: 'INTERNAL_ERROR' }])
    expect(errors[0]?.error.cause).toMatchObject({
      message: expect.stringContaining('more than 10 child Flows'),
    })
    expect(await collect(flows.sync({ session, threadId }))).toEqual([])
    expect(lastSnapshot(outputs, 'loop.run')).toMatchObject({ dismissReason: 'error' })
  })

  test('a handler for the end of a child can raise an event too', async () => {
    const machine = setup({
      types: {} as {
        events: { type: 'done.finished' } | { type: 'done.dismissed' } | { type: 'CHECKED' }
      },
    }).createMachine({
      initial: 'waiting',
      states: {
        waiting: { meta: { child: { intentId: 'step.one' } }, on: { 'done.finished': 'checking' } },
        checking: { on: { CHECKED: 'over' } },
        over: { type: 'final' },
      },
    })
    const parent = registration('check.run', machine)
    const { flows, send } = createShopServer({
      extraFlows: [
        {
          ...parent,
          handlers: defineEventHandlers({
            flow: parent.flow,
            handlers: { 'done.finished': () => ({ event: 'CHECKED' }) },
          }),
        },
        child('step.one'),
      ],
    })
    const opened = await collect(flows.invoke({ intentId: 'check.run', session, threadId }))
    const outputs = await send(lastSnapshot(opened, 'step.one').instanceId, 'NEXT')
    expect(steps(outputs).slice(2)).toEqual([
      ['check.run', 'checking', 'active'],
      ['check.run', 'over', 'done'],
    ])
  })

  test("a 'done.*' handler runs for every end that has no handler of its own", async () => {
    const received: unknown[] = []
    const parent = registration(
      'pick.run',
      createMachine({
        initial: 'choosing',
        states: {
          choosing: { meta: { child: { intentId: 'step.one' } }, on: { 'done.*': 'choosing' } },
        },
      }),
    )
    const handlers = defineEventHandlers({
      flow: parent.flow,
      handlers: {
        'done.*': ({ event }: { event: unknown }) => void received.push(event),
        'done.dismissed': () => void received.push('dismissed'),
      },
    })
    const server = createShopServer({ extraFlows: [{ ...parent, handlers }, child('step.one')] })
    const opened = await collect(server.flows.invoke({ intentId: 'pick.run', session, threadId }))
    const again = await server.send(lastSnapshot(opened, 'step.one').instanceId, 'NEXT')
    await dismiss(server, lastSnapshot(again, 'step.one').instanceId)
    expect(received).toEqual([{ type: 'done.finished', output: { from: 'step.one' } }, 'dismissed'])
  })

  test('closing a child always works, also when the handler for it fails', async () => {
    const parent = registration(
      'pick.run',
      createMachine({
        initial: 'choosing',
        states: {
          choosing: { meta: { child: { intentId: 'step.one' } }, on: { 'done.*': 'chosen' } },
          chosen: {},
        },
      }),
    )
    const handlers = defineEventHandlers({
      flow: parent.flow,
      handlers: {
        'done.dismissed': () => {
          throw new Error('down')
        },
      },
    })
    const server = createShopServer({ extraFlows: [{ ...parent, handlers }, child('step.one')] })
    const opened = await collect(server.flows.invoke({ intentId: 'pick.run', session, threadId }))
    const outputs = await dismiss(server, lastSnapshot(opened, 'step.one').instanceId)
    expect(errorsIn(outputs)).toMatchObject([{ code: 'MUTATION_FAILED' }])
    expect(lastSnapshot(outputs, 'pick.run').state).toBe('chosen')
    const live = snapshotsIn(await collect(server.flows.sync({ session, threadId })))
    expect(live).toMatchObject([{ intentId: 'pick.run', state: 'chosen' }])
  })
})
