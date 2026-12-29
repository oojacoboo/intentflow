import { assign, createMachine, setup, type AnyStateMachine } from 'xstate'
import * as z from 'zod'
import { describe, expect, test } from 'vitest'
import { defineFlow, FlowError, type FlowSnapshot } from '../index.ts'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  type FlowRegistration,
  type HydrateInput,
} from '../runtime.ts'
import {
  createShopEngine,
  idsOf,
  lastOf,
  openAnswer,
  refusalOf,
  settled,
  type Outcome,
  type ShopEngineOptions,
} from './testing/engine.ts'
import { machineFlow, picking as pickingStates, waitsFor } from './testing/machines.ts'

const steps = ({ changes }: Pick<Outcome, 'changes'>) =>
  changes.map(({ intentId, state, status }) => [intentId, state, status])

/** An order that waits for a drink from the menu */
async function openMenu(made = createShopEngine()) {
  const parent = await made.open('order.place')
  const outcome = await made.followSend(parent.instanceId, 'ADD_ITEM')
  return { made, parentId: parent.instanceId, child: lastOf(outcome, 'menu.browse'), outcome }
}

const select = (drinkId: string) => ({ type: 'SELECT', drinkId })

describe('a child Flow', () => {
  test('starts when its parent enters the state', async () => {
    const { outcome, child, parentId } = await openMenu()
    expect(steps(outcome)).toEqual([
      ['order.place', 'adding', 'active'],
      ['menu.browse', 'browsing', 'active'],
    ])
    expect(child).toMatchObject({ parentInstanceId: parentId, displayMode: 'modal', revision: 1 })
  })

  test('hands its output to the parent and closes', async () => {
    const { made, child, parentId } = await openMenu()
    const outcome = await made.followSend(child.instanceId, select('espresso'))
    expect(steps(outcome)).toEqual([
      ['menu.browse', 'selected', 'done'],
      ['order.place', 'review', 'active'],
      ['order.place', 'review', 'active'],
      ['menu.browse', 'selected', 'dismissed'],
    ])
    expect(outcome.changes[3]).toMatchObject({ dismissReason: 'completed' })
    expect(outcome).toEqual({ changes: outcome.changes, failures: [] })
    expect(made.engine.get(parentId)?.props.drinks).toMatchObject([
      { id: 'latte' },
      { id: 'espresso' },
    ])
    expect(made.engine.getSnapshots()).toHaveLength(1)
  })

  test('is answered with how it closed, when its event ends it', async () => {
    const { made, child } = await openMenu()
    expect(await made.send(child.instanceId, select('latte'))).toMatchObject({
      instanceId: child.instanceId,
      status: 'dismissed',
      dismissReason: 'completed',
    })
  })

  test('tells the parent when it is dismissed', async () => {
    const { made, child } = await openMenu()
    const outcome = await made.followDismiss(child.instanceId)
    expect(steps(outcome)).toEqual([
      ['menu.browse', 'browsing', 'dismissed'],
      ['order.place', 'review', 'active'],
    ])
    expect(outcome.changes[0]).toMatchObject({ dismissReason: 'cancelled' })
  })

  test('is dismissed with its parent', async () => {
    const { made, parentId } = await openMenu()
    const outcome = await made.followDismiss(parentId)
    expect(steps(outcome)).toEqual([
      ['menu.browse', 'browsing', 'dismissed'],
      ['order.place', 'adding', 'dismissed'],
    ])
  })

  test('closes when the parent leaves the state another way', async () => {
    const { made, parentId } = await openMenu()
    const outcome = await made.followSend(parentId, 'CANCEL')
    expect(steps(outcome)).toEqual([
      ['order.place', 'cancelled', 'done'],
      ['menu.browse', 'browsing', 'dismissed'],
    ])
  })

  test('tells the parent when another overlay replaces it', async () => {
    const { made, child } = await openMenu()
    const outcome = await made.followOpen('order.track', {
      entities: { orderId: 'a' },
      displayMode: 'modal',
    })
    expect(steps(outcome)).toEqual([
      ['order.track', 'viewing', 'active'],
      ['menu.browse', 'browsing', 'dismissed'],
      ['order.place', 'review', 'active'],
    ])
    expect(outcome.changes[1]).toMatchObject({
      instanceId: child.instanceId,
      dismissReason: 'replaced',
    })
  })

  test('sends the parent back when it cannot start', async () => {
    const made = createShopEngine()
    made.shop.readMenu = () => {
      throw new Error('no menu')
    }
    const { instanceId } = await made.open('order.place')
    const outcome = await made.followSend(instanceId, 'ADD_ITEM')
    expect(steps(outcome)).toEqual([
      ['order.place', 'adding', 'active'],
      ['order.place', 'review', 'active'],
    ])
    // The parent took the event, so the request itself did not fail
    expect(outcome.error).toBeUndefined()
    expect(outcome.failures).toEqual([{ code: 'HYDRATION_FAILED', instanceId }])
    expect(made.errors).toMatchObject([
      { error: { cause: { message: 'no menu' } }, info: { operation: 'send', instanceId } },
    ])
  })

  test('opens again when the parent could not take its result', async () => {
    const { made, child, parentId } = await openMenu()
    made.shop.addDrink = () => {
      throw new Error('basket is full')
    }
    const outcome = await made.followSend(child.instanceId, select('latte'))
    expect(steps(outcome)).toEqual([
      ['menu.browse', 'selected', 'done'],
      ['order.place', 'review', 'active'],
      ['order.place', 'adding', 'active'],
      ['menu.browse', 'selected', 'dismissed'],
      ['menu.browse', 'browsing', 'active'],
    ])
    expect(outcome.error).toBeUndefined()
    expect(outcome.failures).toEqual([{ code: 'MUTATION_FAILED', instanceId: parentId }])
    made.shop.addDrink = undefined
    const reopened = lastOf(outcome, 'menu.browse')
    expect(reopened.instanceId).not.toBe(child.instanceId)
    const retried = await made.followSend(reopened.instanceId, select('latte'))
    expect(lastOf(retried, 'order.place')).toMatchObject({ state: 'review' })
  })

  test('stays the child of a parent that the user changes while it opens', async () => {
    const made = createShopEngine()
    const menu = openAnswer()
    const parent = await made.open('order.place', {}, { displayMode: 'modal' })
    made.shop.readMenu = () => menu.promise
    const adding = made.send(parent.instanceId, 'ADD_ITEM')
    const event = { type: 'CANCEL' }
    const cancelling = made.engine.send({ instanceId: parent.instanceId, event })
    menu.answer({ drinks: made.shop.drinks })
    await adding
    await cancelling
    expect(made.feed()).toEqual([['order.place', 'cancelled']])
  })

  test('two events at once, in the parent and in the child, do not wait for each other for ever', async () => {
    const { made, child, parentId } = await openMenu()
    await Promise.all([
      made.send(child.instanceId, select('espresso')),
      made.followDismiss(parentId),
      made.open('order.place'),
    ])
    expect(made.feed()).toEqual([['order.place', 'review']])
  })
})

test('a child that its parent leaves before it has ended is cancelled', async () => {
  const { made, parentId } = await openMenu()
  const outcome = await made.followSend(parentId, 'CANCEL')
  expect(lastOf(outcome, 'menu.browse')).toMatchObject({
    status: 'dismissed',
    dismissReason: 'cancelled',
  })
})

/** What listeners are told of each time: the Flows by state and status, and the events that are at work */
function listen({ engine }: ReturnType<typeof createShopEngine>) {
  const told: { flows: unknown[]; pending: string[] }[] = []
  engine.subscribe(() =>
    told.push({
      flows: steps({ changes: engine.getSnapshots() }),
      pending: Object.values(engine.getPending()).flat(),
    }),
  )
  return told
}

/** An order whose menu has ended, while the handler for the choice is at work until the shop answers */
async function chooseSlowly(options?: ShopEngineOptions) {
  const { made, parentId, child: menu } = await openMenu(createShopEngine(options))
  const answer = openAnswer()
  made.shop.addDrink = () => answer.promise
  const told = listen(made)
  const chosen = made.followSend(menu.instanceId, select('latte'))
  await settled()
  return { made, parentId, menuId: menu.instanceId, answer, told, chosen }
}

/** An order whose handler for the choice has failed, as the shop answers for the menu that opens anew */
async function failToAdd(thrown: Error) {
  const opened = await openMenu()
  const { shop } = opened.made
  const menuAnswer = openAnswer()
  shop.addDrink = () => Promise.reject(thrown)
  shop.readMenu = () => menuAnswer.promise
  const chosen = opened.made.followSend(opened.child.instanceId, select('latte'))
  await settled()
  const keep = () =>
    opened.made.engine
      .getKept()
      .map(({ intentId, status, unfinished }) => [intentId, status, unfinished])
  return { ...opened, menuAnswer, chosen, keep }
}

const waiting = {
  flows: [
    ['order.place', 'review', 'active'],
    ['menu.browse', 'selected', 'done'],
  ],
  pending: ['done.selected'],
}

describe('a child that has ended', () => {
  test('stays while the handler of its parent takes the end, and closes with the answer', async () => {
    const { made, menuId, answer, told, chosen } = await chooseSlowly()
    expect(told).toEqual([waiting])
    answer.answer({ props: { drinks: made.shop.drinks.slice(1) } })
    const { changes } = await chosen
    expect(told).toEqual([waiting, { flows: [['order.place', 'review', 'active']], pending: [] }])
    expect(changes.at(-1)).toMatchObject({
      instanceId: menuId,
      status: 'dismissed',
      dismissReason: 'completed',
    })
    expect(made.engine.getSnapshots()).toMatchObject([
      { props: { drinks: made.shop.drinks.slice(1) } },
    ])
  })

  test('closes in the same change as its parent goes on, when there is no handler', async () => {
    const parent = machineFlow('wizard.run', { first: waitsFor('step.one', 'over'), over: {} })
    const made = createShopEngine({ extraFlows: [parent, machineFlow('step.one', pickingStates)] })
    const opened = await made.followOpen('wizard.run')
    const told = listen(made)
    const { instanceId } = lastOf(opened, 'step.one')
    const outcome = await made.followSend(instanceId, 'PICK')
    expect(told).toEqual([{ flows: [['wizard.run', 'over', 'active']], pending: [] }])
    expect(lastOf(outcome, 'step.one')).toMatchObject({ dismissReason: 'completed' })
  })

  test.each([
    ['fails', undefined, 'MUTATION_FAILED'],
    ['runs out of time', 20, 'TIMEOUT'],
  ])('closes as its parent goes back, when the handler %s', async (_, handlerTimeoutMs, code) => {
    const { parentId, menuId, answer, told, chosen } = await chooseSlowly({
      ...(handlerTimeoutMs && { handlerTimeoutMs }),
    })
    if (!handlerTimeoutMs) answer.fail(new Error('basket is full'))
    const { failures, changes } = await chosen
    expect(failures).toEqual([{ code, instanceId: parentId }])
    expect(changes.find(({ status }) => status === 'dismissed')).toMatchObject({
      instanceId: menuId,
      dismissReason: 'completed',
    })
    // The menu that opens anew has a hydrator to wait for
    expect(told).toEqual([
      waiting,
      { flows: [['order.place', 'adding', 'active']], pending: [] },
      {
        flows: [
          ['order.place', 'adding', 'active'],
          ['menu.browse', 'browsing', 'active'],
        ],
        pending: [],
      },
    ])
  })

  test('closes, when its parent does not handle the end', async () => {
    const deaf = machineFlow('deaf.parent', {
      waiting: { meta: { child: { intentId: 'step.one' } } },
    })
    const made = createShopEngine({ extraFlows: [deaf, machineFlow('step.one', pickingStates)] })
    const opened = await made.followOpen('deaf.parent')
    const outcome = await made.followSend(lastOf(opened, 'step.one').instanceId, 'PICK')
    expect(outcome.failures).toMatchObject([{ code: 'INTERNAL_ERROR' }])
    expect(lastOf(outcome, 'step.one')).toMatchObject({ dismissReason: 'completed' })
    expect(made.feed()).toEqual([['deaf.parent', 'waiting']])
  })

  test('does not wait when it was dismissed', async () => {
    const answer = openAnswer()
    const made = createShopEngine({
      extraFlows: [
        machineFlow(
          'seat.hold',
          { asking: waitsFor('seat.pick', 'idle'), idle: {} },
          { onChildEnd: () => answer.promise as never },
        ),
        machineFlow('seat.pick', pickingStates),
      ],
    })
    const opened = await made.followOpen('seat.hold')
    const told = listen(made)
    const dismissed = made.followDismiss(lastOf(opened, 'seat.pick').instanceId)
    await settled()
    expect(told).toEqual([
      { flows: [['seat.hold', 'idle', 'active']], pending: ['done.dismissed'] },
    ])
    answer.answer(undefined)
    await dismissed
    expect(made.feed()).toEqual([['seat.hold', 'idle']])
  })

  test('takes no event, and a request to dismiss it tells its parent nothing', async () => {
    const { made, parentId, menuId, answer, chosen } = await chooseSlowly()
    expect(await refusalOf(made.send(menuId, select('espresso')))).toMatchObject({
      code: 'INVALID_TRANSITION',
    })
    const dismissing = made.followDismiss(menuId)
    await settled()
    expect(made.feed()).toEqual([
      ['order.place', 'review'],
      ['menu.browse', 'selected'],
    ])
    answer.answer(undefined)
    await chosen
    expect(await dismissing).toEqual({ changes: [], failures: [] })
    expect(made.calls.filter((call) => call.startsWith('order.place done'))).toHaveLength(1)
    expect(made.engine.get(parentId)).toMatchObject({ state: 'review', status: 'active' })
    expect(made.errors).toEqual([])
  })

  test('is none that an agent or a matcher can use, unlike a Flow whose own handler is at work', async () => {
    const { made, parentId, menuId, answer, chosen } = await chooseSlowly()
    expect(made.engine.get(menuId)).toBeUndefined()
    expect(made.engine.getPresent()).toMatchObject([{ instanceId: parentId }])
    answer.answer(undefined)
    await chosen

    const order = await made.open('order.place', {}, { displayMode: 'inline' })
    const payment = openAnswer()
    made.shop.confirm = () => payment.promise
    const confirmed = made.send(order.instanceId, 'CONFIRM')
    await settled()
    expect(made.engine.getPresent()).toHaveLength(2)
    payment.answer({ event: { type: 'SUCCESS', orderId: '1' } })
    await confirmed
  })

  test.each([
    ['dismissed', undefined],
    ['replaced', 'order.track'],
  ])('closes with a parent that is %s meanwhile, after the answer', async (_, replacedBy) => {
    const { made, parentId, answer, told, chosen } = await chooseSlowly()
    const closing = replacedBy
      ? made.open(replacedBy, { orderId: 'a' }, { replaces: parentId })
      : made.followDismiss(parentId)
    await settled()
    expect(told.at(-1)).toEqual(waiting)
    answer.answer(undefined)
    const { changes } = await chosen
    expect(changes.at(-1)).toMatchObject({ dismissReason: 'completed' })
    await closing
    expect(made.feed()).toEqual(replacedBy ? [[replacedBy, 'viewing']] : [])
    expect(made.errors).toEqual([])
  })

  test('is gone with the others when the engine ends, and the answer changes nothing', async () => {
    const { made, answer, chosen } = await chooseSlowly()
    made.engine.end()
    expect(made.engine.getSnapshots()).toEqual([])
    answer.answer(undefined)
    await chosen
    expect(made.engine.getSnapshots()).toEqual([])
    expect(made.errors).toEqual([])
  })

  test('waits for its parent alone: the child of a child stays no longer than that', async () => {
    const [inner, outer] = [openAnswer(), openAnswer()]
    const made = createShopEngine({
      extraFlows: [
        machineFlow(
          'outer.run',
          { waiting: waitsFor('inner.run', 'over'), over: {} },
          { onChildEnd: () => outer.promise as never },
        ),
        machineFlow(
          'inner.run',
          { waiting: waitsFor('step.one', 'over'), over: { type: 'final' } },
          { onChildEnd: () => inner.promise as never },
        ),
        machineFlow('step.one', pickingStates),
      ],
    })
    const opened = await made.followOpen('outer.run')
    const told = listen(made)
    const picked = made.followSend(lastOf(opened, 'step.one').instanceId, 'PICK')
    await settled()
    inner.answer(undefined)
    await settled()
    outer.answer(undefined)
    const { changes } = await picked
    expect(told).toEqual([
      {
        flows: [
          ['outer.run', 'waiting', 'active'],
          ['inner.run', 'over', 'done'],
          ['step.one', 'picked', 'done'],
        ],
        pending: ['done.picked'],
      },
      {
        flows: [
          ['outer.run', 'over', 'active'],
          ['inner.run', 'over', 'done'],
        ],
        pending: ['done.over'],
      },
      { flows: [['outer.run', 'over', 'active']], pending: [] },
    ])
    expect(
      changes
        .filter(({ status }) => status === 'dismissed')
        .map(({ dismissReason }) => dismissReason),
    ).toEqual(['completed', 'completed'])
  })

  test('keeps its place from nobody: an overlay opens at once, also for the handler of its parent', async () => {
    let opensOther: (() => Promise<unknown>) | undefined
    const answer = openAnswer()
    const made = createShopEngine({
      handlerTimeoutMs: 200,
      extraFlows: [
        machineFlow(
          'seat.hold',
          { asking: waitsFor('seat.pick', 'idle'), idle: {} },
          { onChildEnd: () => (opensOther ? opensOther() : answer.promise) as never },
        ),
        machineFlow('seat.pick', pickingStates, { displayMode: 'modal' }),
        machineFlow('ticket.show', { shown: {} }, { displayMode: 'modal' }),
      ],
    })
    const pick = async () => {
      const opened = await made.followOpen('seat.hold')
      const { instanceId } = lastOf(opened, 'seat.pick')
      return { picking: made.followSend(instanceId, 'PICK') }
    }
    const first = await pick()
    const ticket = await made.open('ticket.show')
    expect(made.feed()).toEqual([
      ['seat.hold', 'idle'],
      ['seat.pick', 'picked'],
      ['ticket.show', 'shown'],
    ])
    answer.answer(undefined)
    await first.picking
    expect(made.feed()).toEqual([
      ['seat.hold', 'idle'],
      ['ticket.show', 'shown'],
    ])

    await made.engine.dismiss(ticket.instanceId, 'cancelled')
    opensOther = () => made.open('ticket.show').then(() => undefined)
    const second = await pick()
    expect(await second.picking).toMatchObject({ failures: [] })
    expect(made.feed()).toEqual([
      ['seat.hold', 'idle'],
      ['seat.hold', 'idle'],
      ['ticket.show', 'shown'],
    ])
  })

  test('cannot be named as the Flow whose place words ask for', async () => {
    const { made, menuId, answer, chosen } = await chooseSlowly()
    const reading = { unmatched: [], confidence: 1 }
    const replacing = made.open('order.track', { orderId: 'a' }, { replaces: menuId, reading })
    expect(await refusalOf(replacing)).toMatchObject({ code: 'INSTANCE_NOT_FOUND' })
    answer.answer(undefined)
    await chosen
  })

  test('is taken again from records that were read meanwhile, with the same key', async () => {
    const { made, parentId, menuId, answer, chosen } = await chooseSlowly()
    const records = made.engine.getRecords()
    expect(records).toMatchObject([
      { instanceId: parentId, childInstanceId: menuId, machine: { value: 'adding' } },
      { instanceId: menuId, status: 'done' },
    ])
    expect(records[0]).toMatchObject({ unfinished: 'done.selected' })
    answer.answer(undefined)
    await chosen

    const later = createShopEngine({ records })
    // From the start, so that nobody sees the parent wait for something else than the answer
    expect(later.engine.getPending()).toEqual({ [parentId]: ['done.selected'] })
    await later.engine.loaded
    expect(later.shop.added).toEqual(made.shop.added)
    expect(later.engine.getSnapshots()).toMatchObject([
      { instanceId: parentId, state: 'review', props: { drinks: [{}, {}] } },
    ])
    expect(later.errors).toEqual([])
  })

  const unanswered = new Error('the connection was lost')
  const stillToTake = [
    ['order.place', 'active', 'done.selected'],
    ['menu.browse', 'done', undefined],
  ]

  test('is kept for a later start after a failure, until the child is open anew', async () => {
    const { made, parentId, child, menuAnswer, chosen, keep } = await failToAdd(unanswered)
    expect(made.feed()).toEqual([['order.place', 'adding']])
    expect(keep()).toEqual(stillToTake)
    const later = createShopEngine({ records: made.engine.getKept() })
    await later.engine.loaded
    expect(later.shop.added).toEqual([`${parentId}:done.selected:0`])
    expect(later.engine.getSnapshots()).toMatchObject([
      { instanceId: parentId, state: 'review', props: { drinks: [{}, {}] } },
    ])

    menuAnswer.answer({ drinks: made.shop.drinks })
    await chosen
    expect(keep()).toEqual([
      ['order.place', 'active', undefined],
      ['menu.browse', 'active', undefined],
    ])
    expect(idsOf(made.engine)).not.toContain(child.instanceId)
  })

  test('is kept when the child cannot open anew, until something else becomes of the parent', async () => {
    const { made, parentId, menuAnswer, chosen, keep } = await failToAdd(unanswered)
    menuAnswer.fail(unanswered)
    await chosen
    expect(made.feed()).toEqual([['order.place', 'review']])
    expect(keep()).toEqual(stillToTake)
    // Those of an engine alone say how the Flows are
    expect(made.engine.getRecords()).toMatchObject([{ machine: { value: 'review' } }])
    expect(made.engine.getRecords()[0]).not.toHaveProperty('unfinished')
    await made.send(parentId, { type: 'SET_SIZE', size: 'large' })
    expect(keep()).toEqual([['order.place', 'active', undefined]])
  })

  test('is not kept once its parent was told clearly that nothing was done', async () => {
    const { made, menuAnswer, chosen, keep } = await failToAdd(
      new FlowError('STATE_CONFLICT', 'The latte is sold out.'),
    )
    expect(keep()).toEqual([['order.place', 'active', undefined]])
    menuAnswer.answer({ drinks: made.shop.drinks })
    await chosen
  })

  test('opens anew when the end cannot be taken from records either', async () => {
    const { made, answer, chosen } = await chooseSlowly()
    const records = made.engine.getRecords()
    answer.answer(undefined)
    await chosen
    const failing = {
      handle: () => Promise.reject(new Error('offline')),
      hydrate: () => Promise.resolve({ props: { drinks: made.shop.drinks } }),
      handles: () => true,
      isReadOnly: () => false,
    }
    const later = createShopEngine({ records, runner: failing })
    await later.engine.loaded
    expect(later.feed()).toEqual([
      ['order.place', 'adding'],
      ['menu.browse', 'browsing'],
    ])
    expect(later.errors).toMatchObject([
      { error: { code: 'MUTATION_FAILED' }, info: { operation: 'load' } },
    ])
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

/** A Flow that waits for `step.one`, with these handlers for how it ends */
const picking = (after: string, handlers: Record<string, (input: { event: unknown }) => void>) => {
  const parent = registration(
    'pick.run',
    createMachine({
      initial: 'choosing',
      states: {
        choosing: { meta: { child: { intentId: 'step.one' } }, on: { 'done.*': after } },
        chosen: {},
      },
    }),
  )
  return createShopEngine({
    extraFlows: [
      {
        ...parent,
        handlers: defineEventHandlers({ flow: parent.flow, handlers: handlers as never }),
      },
      child('step.one'),
    ],
  })
}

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
    const made = createShopEngine({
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
    const opened = await made.followOpen('wizard.run')
    const wizardId = lastOf(opened, 'wizard.run').instanceId
    const first = lastOf(opened, 'step.one')

    const second = lastOf(await made.followSend(first.instanceId, 'NEXT'), 'step.two')
    expect(second).toMatchObject({
      props: { from: 'step.one' },
      displayMode: 'sheet',
      parentInstanceId: wizardId,
    })
    expect(parents).toMatchObject([{ instanceId: wizardId, state: 'second' }])

    const third = lastOf(await made.followSend(second.instanceId, 'NEXT'), 'step.one')
    expect(third.instanceId).not.toBe(first.instanceId)
    const last = await made.followSend(third.instanceId, 'NEXT')
    expect(lastOf(last, 'wizard.run')).toMatchObject({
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
    const made = createShopEngine({ extraFlows: [parent, child('step.one')] })
    const opened = await made.followOpen('deaf.parent')
    const { failures } = await made.followDismiss(lastOf(opened, 'step.one').instanceId)
    expect(failures).toMatchObject([{ code: 'INTERNAL_ERROR' }])
    expect(made.errors[0]?.error.cause).toMatchObject({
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
    // createRegistry refuses this, but a registry can be something else than what it made
    const { registry } = createShopEngine({ extraFlows: [parent, child('no.such')] })
    const made = createShopEngine({
      registry: {
        ...registry,
        getFlow: (intentId) => (intentId === 'no.such' ? undefined : registry.getFlow(intentId)),
      },
    })
    const outcome = await made.followOpen('lost.parent')
    expect(lastOf(outcome, 'lost.parent').status).toBe('done')
    expect(made.errors[0]?.error.cause).toMatchObject({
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
    const made = createShopEngine({ extraFlows: [registration('loop.run', machine), finished] })
    const outcome = await made.followOpen('loop.run')
    expect(outcome).toMatchObject({ error: { code: 'INTERNAL_ERROR' }, failures: [] })
    expect(made.errors).toMatchObject([
      { error: { cause: { message: expect.stringContaining('more than 10 child Flows') } } },
    ])
    expect(made.engine.getSnapshots()).toEqual([])
    expect(lastOf(outcome, 'loop.run')).toMatchObject({ dismissReason: 'error' })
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
    const made = createShopEngine({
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
    const opened = await made.followOpen('check.run')
    const outcome = await made.followSend(lastOf(opened, 'step.one').instanceId, 'NEXT')
    expect(steps(outcome).slice(1)).toEqual([
      ['check.run', 'checking', 'active'],
      ['check.run', 'over', 'done'],
      ['step.one', 'finished', 'dismissed'],
    ])
  })

  test("a 'done.*' handler runs for every end that has no handler of its own", async () => {
    const received: unknown[] = []
    const made = picking('choosing', {
      'done.*': ({ event }) => void received.push(event),
      'done.dismissed': () => void received.push('dismissed'),
    })
    const opened = await made.followOpen('pick.run')
    const again = await made.followSend(lastOf(opened, 'step.one').instanceId, 'NEXT')
    await made.followDismiss(lastOf(again, 'step.one').instanceId)
    expect(received).toEqual([{ type: 'done.finished', output: { from: 'step.one' } }, 'dismissed'])
  })

  test('closing a child always works, also when the handler for it fails', async () => {
    const made = picking('chosen', {
      'done.dismissed': () => {
        throw new Error('down')
      },
    })
    const opened = await made.followOpen('pick.run')
    const outcome = await made.followDismiss(lastOf(opened, 'step.one').instanceId)
    expect(outcome.error).toBeUndefined()
    expect(outcome.failures).toMatchObject([{ code: 'MUTATION_FAILED' }])
    expect(made.feed()).toEqual([['pick.run', 'chosen']])
  })
})

test('children that replace each other do not wait for each other for ever', async () => {
  const made = createShopEngine()
  const parents = [
    await made.open('order.place', {}, { displayMode: 'inline' }),
    await made.open('order.place', {}, { displayMode: 'inline' }),
  ]
  await Promise.all(parents.map(({ instanceId }) => made.send(instanceId, 'ADD_ITEM')))
  const feed = made.feed()
  expect(feed.filter(([intentId]) => intentId === 'menu.browse')).toHaveLength(1)
  expect(feed.map(([, state]) => state)).toEqual(
    expect.arrayContaining(['adding', 'browsing', 'review']),
  )
  expect(feed).toHaveLength(3)
})

describe('a record that waits for a child that is not there', () => {
  test('opens the child again', async () => {
    const { made, parentId, child: menu } = await openMenu()
    const [parent] = made.engine.getRecords()
    const later = createShopEngine({
      // As it was written down once while it took the end of a child that had closed before that
      records: [{ ...parent!, unfinished: 'done.selected' }],
      generateId: () => 'reopened',
    })
    await later.engine.loaded
    expect(later.feed()).toEqual([
      ['order.place', 'adding'],
      ['menu.browse', 'browsing'],
    ])
    expect(idsOf(later.engine)).toEqual([parentId, 'reopened'])
    expect(menu.instanceId).not.toBe('reopened')
    await later.send('reopened', select('espresso'))
    expect(later.engine.get(parentId)).toMatchObject({
      state: 'review',
      props: { drinks: [{ id: 'latte' }, { id: 'espresso' }] },
    })
  })

  test('goes back when the child cannot open', async () => {
    const { made, parentId } = await openMenu()
    const later = createShopEngine({
      records: made.engine.getRecords().slice(0, 1),
      generateId: () => 'reopened',
      runner: {
        hydrate: () => Promise.reject(new Error('offline')),
        handles: () => false,
        handle: () => Promise.resolve(),
        isReadOnly: () => false,
      },
    })
    await later.engine.loaded
    expect(later.feed()).toEqual([['order.place', 'review']])
    expect(later.errors).toMatchObject([
      { error: { code: 'HYDRATION_FAILED' }, info: { operation: 'load', instanceId: parentId } },
    ])
  })

  test('is left as it is when the child is there', async () => {
    const { made } = await openMenu()
    const records = made.engine.getRecords()
    const later = createShopEngine({ records })
    await later.engine.loaded
    expect(later.engine.getRecords()).toEqual(records)
    expect(later.calls).toEqual([])
  })
})
