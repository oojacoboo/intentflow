import { describe, expect, test } from 'vitest'
import type { ConsequentialEvents } from '../runtime.ts'
import { createShopEngine, openAnswer, settled } from './testing/engine.ts'
import { customer } from './testing/registry.ts'
import { machineFlow, picking, waitsFor } from './testing/machines.ts'
import { createConsent, listPermitted, revisionsOf, sortFlows } from './seen.ts'

const seat = [
  machineFlow(
    'seat.hold',
    { asking: waitsFor('seat.pick', 'idle'), idle: {} },
    {
      onChildEnd: () => {},
    },
  ),
  machineFlow('seat.pick', picking, { displayMode: 'modal' }),
]

/** A shop, and what the words of a user who sees it as it is now are a yes to */
function createSeen(extraFlows = seat) {
  const shop = createShopEngine({ extraFlows })
  const { engine, registry } = shop
  const look = (consequentialEvents: ConsequentialEvents = 'shown') =>
    createConsent({
      registry,
      consequentialEvents,
      getFlows: () => engine.getSnapshots(),
      seen: revisionsOf(engine.getSnapshots()),
    })
  return { ...shop, look }
}

test('sorts the Flows by what can be done with them, the last one in the feed first', async () => {
  const { engine, open } = createSeen()
  await open('order.track', { orderId: '7' })
  await open('seat.hold')
  const done = await open('order.place')
  await engine.send({ instanceId: done.instanceId, event: { type: 'CONFIRM' } })
  await open('order.track', { orderId: '8' })
  const { active, waiting, finished } = sortFlows(engine.getSnapshots())
  expect(active.map(({ intentId, props }) => props['orderId'] ?? intentId)).toEqual([
    '8',
    'seat.pick',
    '7',
  ])
  expect(waiting).toMatchObject([{ intentId: 'seat.hold' }])
  expect(finished).toMatchObject([{ instanceId: done.instanceId }])
})

test('leaves out a child that has ended, and its parent waits for nothing any more', async () => {
  const answer = openAnswer()
  const { engine, registry, open } = createSeen([
    machineFlow(
      'seat.hold',
      { asking: waitsFor('seat.pick', 'idle'), idle: {} },
      { onChildEnd: () => answer.promise as never },
    ),
    machineFlow('seat.pick', picking),
  ])
  const { instanceId } = await open('seat.hold')
  const child = engine.getSnapshots().find(({ intentId }) => intentId === 'seat.pick')!
  const picked = engine.send({ instanceId: child.instanceId, event: { type: 'PICK' } })
  await settled()
  expect(engine.getSnapshots()).toHaveLength(2)
  expect(listPermitted({ registry, engine, session: customer })).toMatchObject({
    active: [{ instanceId }],
    waiting: [],
    finished: [],
  })
  answer.answer(undefined)
  await picked
})

describe('an event with consequences', () => {
  const confirm = { type: 'CONFIRM' }

  test('is held back once anything changed its Flow since, and until the user looks again', async () => {
    const { open, look, engine } = createSeen()
    const before = look()
    const { instanceId } = await open('order.place')
    const opened = engine.getSnapshots()[0]!
    // It was not there when they wrote
    expect(before.findHeldBack(opened, confirm)).toBe(opened)
    const seen = look()
    expect(seen.findHeldBack(opened, confirm)).toBeUndefined()
    expect(seen.isOnlyForUser(opened, 'CONFIRM')).toBe(false)

    await engine.send({ instanceId, event: { type: 'SET_SIZE', size: 'large' } })
    const changed = engine.getSnapshots()[0]!
    expect(seen.findHeldBack(changed, confirm)).toBe(changed)
    expect(seen.isOnlyForUser(changed, 'CONFIRM')).toBe(true)
    // What has no consequences is not held back
    expect(seen.findHeldBack(changed, { type: 'SET_SIZE', size: 'small' })).toBeUndefined()
    expect(seen.isOnlyForUser(changed, 'SET_SIZE')).toBe(false)
    expect(look().findHeldBack(changed, confirm)).toBeUndefined()
  })

  test.each<[ConsequentialEvents, boolean, boolean]>([
    ['never', true, true],
    ['shown', true, false],
    ['always', false, false],
  ])('with "%s"', async (rule, unseen, seen) => {
    const { open, look, engine } = createSeen()
    const before = look(rule)
    await open('order.place')
    const [order] = engine.getSnapshots()
    expect(before.findHeldBack(order!, confirm) !== undefined).toBe(unseen)
    expect(look(rule).findHeldBack(order!, confirm) !== undefined).toBe(seen)
  })
})

describe('opening', () => {
  test('is held back by a child that it would close, when that sets something off', async () => {
    const { open, look, engine } = createSeen()
    const before = look()
    await open('seat.hold')
    const child = engine.getSnapshots().find(({ intentId }) => intentId === 'seat.pick')!
    expect(before.findHeldBackByOpening('modal')).toBe(child)
    // An inline one, or one in another place, closes nothing
    expect(before.findHeldBackByOpening('inline')).toBeUndefined()
    expect(before.findHeldBackByOpening('sheet')).toBeUndefined()
    // But it does when it says so
    expect(before.findHeldBackByOpening('inline', child.instanceId)).toBe(child)
    expect(look().findHeldBackByOpening('modal', child.instanceId)).toBeUndefined()
  })

  test('is not held back by a Flow of its own, or a finished one', async () => {
    const { open, look, engine } = createSeen()
    const before = look()
    const { instanceId } = await open('order.place')
    expect(before.findHeldBackByOpening('modal', instanceId)).toBeUndefined()
    await engine.send({ instanceId, event: { type: 'CONFIRM' } })
    expect(before.findHeldBackByOpening('modal', instanceId)).toBeUndefined()
  })
})
