import { toToolInputSchema } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import { errorsIn, lastSnapshot, openCoffeeShop, snapshots } from '../../../server/testing.ts'
import { browseMenuFlow } from './definition.ts'

async function openMenu() {
  const shop = openCoffeeShop()
  const { instanceId } = lastSnapshot(await shop.invoke('menu.browse'))
  return { ...shop, instanceId }
}

async function openItem(itemId = 'cappuccino') {
  const menu = await openMenu()
  await menu.send(menu.instanceId, { type: 'SELECT_ITEM', itemId })
  return menu
}

test('the menu opens on the category that was asked for, for anyone', async () => {
  const { invoke } = openCoffeeShop()
  const menu = lastSnapshot(await invoke('menu.browse', { category: 'tea' }, {}))
  expect(menu).toMatchObject({
    state: 'browsing',
    displayMode: 'inline',
    context: { category: 'tea', choice: null },
    props: { isForOrder: false, ordered: [] },
    events: ['SELECT_CATEGORY', 'SELECT_ITEM'],
  })
  expect(menu.props['items']).toHaveLength(11)
})

describe('one item of the menu', () => {
  test('is shown in the usual size, and changes size and quantity', async () => {
    const { instanceId, send } = await openMenu()
    const shown = await send(instanceId, { type: 'SELECT_ITEM', itemId: 'cappuccino' })
    expect(lastSnapshot(shown)).toMatchObject({
      state: 'configuring',
      context: { choice: { itemId: 'cappuccino', size: 'medium', quantity: 1 } },
      events: [
        'SELECT_CATEGORY',
        'SELECT_ITEM',
        'CHANGE_SIZE',
        'CHANGE_QUANTITY',
        'BACK_TO_MENU',
        'CONFIRM',
      ],
    })
    await send(instanceId, { type: 'CHANGE_SIZE', size: 'large' })
    const changed = await send(instanceId, { type: 'CHANGE_QUANTITY', quantity: 10 })
    expect(lastSnapshot(changed).context['choice']).toEqual({
      itemId: 'cappuccino',
      size: 'large',
      quantity: 10,
    })
  })

  test('can be named with its size and quantity, from another item too', async () => {
    const { instanceId, send } = await openItem()
    const event = { type: 'SELECT_ITEM', itemId: 'chai', size: 'small', quantity: 3 }
    expect(lastSnapshot(await send(instanceId, event))).toMatchObject({
      state: 'configuring',
      context: { category: 'tea', choice: { itemId: 'chai', size: 'small', quantity: 3 } },
    })
  })

  test('is left for the list it is in, or for another part of the menu', async () => {
    const { instanceId, send } = await openItem('muffin')
    expect(lastSnapshot(await send(instanceId, 'BACK_TO_MENU'))).toMatchObject({
      state: 'browsing',
      context: { category: 'pastries', choice: null },
    })
    await send(instanceId, { type: 'SELECT_ITEM', itemId: 'muffin' })
    const tea = await send(instanceId, { type: 'SELECT_CATEGORY', category: 'tea' })
    expect(lastSnapshot(tea)).toMatchObject({
      state: 'browsing',
      context: { category: 'tea', choice: null },
    })
  })

  test('taken from a menu by itself, it is offered as an order', async () => {
    const { instanceId, send } = await openItem()
    await send(instanceId, { type: 'CHANGE_SIZE', size: 'large' })
    expect(lastSnapshot(await send(instanceId, 'CONFIRM'))).toMatchObject({
      state: 'selected',
      status: 'done',
      output: { itemId: 'cappuccino', size: 'large', quantity: 1 },
      followUp: {
        intentId: 'order.place',
        label: 'Order This',
        entities: { lines: [{ item: 'cappuccino', size: 'large', quantity: 1 }] },
      },
    })
  })

  test('the one size of a pastry is not asked for in the order', async () => {
    const { instanceId, send } = await openItem('muffin')
    const { output, followUp } = lastSnapshot(await send(instanceId, 'CONFIRM'))
    expect(output).toEqual({ itemId: 'muffin', size: 'regular', quantity: 1 })
    expect(followUp?.entities).toEqual({ lines: [{ item: 'muffin', quantity: 1 }] })
  })
})

test('adds no more than the order has room for, and what the button says is what the order grows by', async () => {
  const { invoke, send, flows, alex: session, threadId } = openCoffeeShop()
  const lines = [
    { item: 'latte', size: 'large', quantity: 5 },
    { item: 'latte', size: 'small', quantity: 10 },
  ]
  const { instanceId } = lastSnapshot(await invoke('order.place', { lines }))
  const menu = lastSnapshot(await send(instanceId, 'ADD_ITEM'), 'menu.browse')
  const event = { type: 'SELECT_ITEM', itemId: 'latte', quantity: 10 }
  expect(lastSnapshot(await send(menu.instanceId, event)).context).toMatchObject({
    choice: { size: 'medium', quantity: 10 },
  })

  const small = await send(menu.instanceId, { type: 'CHANGE_SIZE', size: 'small' })
  expect(lastSnapshot(small).context).toMatchObject({ choice: { size: 'small', quantity: 1 } })
  expect(errorsIn(await send(menu.instanceId, 'CONFIRM'))).toMatchObject([
    { code: 'INVALID_TRANSITION' },
  ])

  await send(menu.instanceId, { type: 'CHANGE_SIZE', size: 'large' })
  const changed = await send(menu.instanceId, { type: 'CHANGE_QUANTITY', quantity: 9 })
  expect(lastSnapshot(changed).context).toMatchObject({ choice: { size: 'large', quantity: 5 } })
  await send(menu.instanceId, 'CONFIRM')
  const { context } = await flows.get({ instanceId, session, threadId })
  expect(context).toMatchObject({ lines: [{ quantity: 10 }, { quantity: 10 }], notice: null })
})

test.each([
  [{ type: 'SELECT_ITEM', itemId: 'gold' }, 'INVALID_PAYLOAD'],
  [{ type: 'SELECT_ITEM', itemId: 'mocha', quantity: 11 }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_QUANTITY', quantity: 0 }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_QUANTITY', quantity: 11 }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_SIZE', size: 'huge' }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_SIZE', size: 'large' }, 'INVALID_TRANSITION'],
])('%o is refused, and changes nothing', async (event, code) => {
  const { instanceId, send, flows, alex: session, threadId } = await openItem('muffin')
  expect(errorsIn(await send(instanceId, event))).toMatchObject([{ code }])
  const { context } = await flows.get({ instanceId, session, threadId })
  expect(context['choice']).toEqual({ itemId: 'muffin', size: 'regular', quantity: 1 })
})

test.each(['CONFIRM', 'BACK_TO_MENU', { type: 'CHANGE_QUANTITY', quantity: 2 }])(
  '%o is refused while no item is chosen',
  async (event) => {
    const { instanceId, send } = await openMenu()
    expect(errorsIn(await send(instanceId, event))).toMatchObject([{ code: 'INVALID_TRANSITION' }])
  },
)

test.each(Object.entries(browseMenuFlow.events))('a model reads what %s does', (_type, payload) => {
  expect(toToolInputSchema(payload)).toMatchObject({ description: expect.any(String) })
})

test('the menu is there once, and the one an order opened is another matter', async () => {
  const { invoke, send, flows, alex: session, threadId } = openCoffeeShop()
  const first = lastSnapshot(await invoke('menu.browse'))
  const order = lastSnapshot(await invoke('order.place'))
  await send(order.instanceId, 'ADD_ITEM')
  const again = await invoke('menu.browse', { category: 'tea' })
  expect(snapshots(again)).toMatchObject([
    { instanceId: first.instanceId, status: 'dismissed', dismissReason: 'replaced' },
    { status: 'active', context: { category: 'tea' } },
  ])
  const { state } = await flows.get({ instanceId: order.instanceId, session, threadId })
  expect(state).toBe('choosingItem')
})
