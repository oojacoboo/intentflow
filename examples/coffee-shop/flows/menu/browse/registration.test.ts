import { toToolInputSchema } from '@intentflow/core'
import type { FlowClientEvent } from '@intentflow/core/runtime'
import { describe, expect, test } from 'vitest'
import { openCoffeeShop } from '../../../server/testing.ts'
import { browseMenuFlow } from './definition.ts'

async function openMenu() {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('menu.browse')
  const send = (event: Parameters<typeof shop.send>[1]) => shop.send(instanceId, event)
  return { ...shop, instanceId, send }
}

async function openItem(itemId = 'cappuccino') {
  const menu = await openMenu()
  await menu.send({ type: 'SELECT_ITEM', itemId })
  return menu
}

test('the menu opens on the category that was asked for, and asks nobody', async () => {
  const { open, requests } = openCoffeeShop()
  const menu = await open('menu.browse', { category: 'tea' })
  expect(menu).toMatchObject({
    state: 'browsing',
    displayMode: 'inline',
    context: { category: 'tea', choice: null },
    props: { isForOrder: false, ordered: [] },
    events: ['SELECT_CATEGORY', 'SELECT_ITEM'],
  })
  expect(menu.props['items']).toHaveLength(11)
  expect(requests).toEqual([])
})

describe('one item of the menu', () => {
  test('is shown in the usual size, and changes size and quantity', async () => {
    const { send } = await openMenu()
    expect(await send({ type: 'SELECT_ITEM', itemId: 'cappuccino' })).toMatchObject({
      state: 'configuring',
      context: {
        choice: { itemId: 'cappuccino', size: 'medium', quantity: 1, extras: [] },
      },
      events: [
        'SELECT_CATEGORY',
        'SELECT_ITEM',
        'CHANGE_SIZE',
        'CHANGE_QUANTITY',
        'ADD_EXTRA',
        'REMOVE_EXTRA',
        'BACK_TO_MENU',
        'CONFIRM',
      ],
    })
    await send({ type: 'CHANGE_SIZE', size: 'large' })
    const { context } = await send({ type: 'CHANGE_QUANTITY', quantity: 10 })
    expect(context['choice']).toEqual({
      itemId: 'cappuccino',
      size: 'large',
      quantity: 10,
      extras: [],
    })
  })

  test('can be named with its size, quantity and extras, from another item too', async () => {
    const { send } = await openItem()
    const extras = ['oat-milk', 'honey']
    const event = { type: 'SELECT_ITEM', itemId: 'chai', size: 'small', quantity: 3, extras }
    expect(await send(event)).toMatchObject({
      state: 'configuring',
      context: {
        category: 'tea',
        choice: { itemId: 'chai', size: 'small', quantity: 3, extras: ['honey', 'oat-milk'] },
      },
    })
  })

  test('takes each extra once, and gives it back', async () => {
    const { send } = await openItem()
    await send({ type: 'ADD_EXTRA', extra: 'extra-shot' })
    await send({ type: 'ADD_EXTRA', extra: 'honey' })
    const twice = await send({ type: 'ADD_EXTRA', extra: 'honey' })
    expect(twice.context['choice']).toMatchObject({ extras: ['honey', 'extra-shot'] })
    const without = await send({ type: 'REMOVE_EXTRA', extra: 'honey' })
    expect(without.context['choice']).toMatchObject({ extras: ['extra-shot'] })
  })

  test('is left for the list it is in, or for another part of the menu', async () => {
    const { send } = await openItem('muffin')
    expect(await send('BACK_TO_MENU')).toMatchObject({
      state: 'browsing',
      context: { category: 'pastries', choice: null },
    })
    await send({ type: 'SELECT_ITEM', itemId: 'muffin' })
    expect(await send({ type: 'SELECT_CATEGORY', category: 'tea' })).toMatchObject({
      state: 'browsing',
      context: { category: 'tea', choice: null },
    })
  })

  test('taken from a menu by itself, it is offered as an order', async () => {
    const { send } = await openItem()
    await send({ type: 'CHANGE_SIZE', size: 'large' })
    await send({ type: 'ADD_EXTRA', extra: 'honey' })
    expect(await send('CONFIRM')).toMatchObject({
      state: 'selected',
      status: 'done',
      output: { itemId: 'cappuccino', size: 'large', quantity: 1, extras: ['honey'] },
      followUp: {
        intentId: 'order.place',
        label: 'Order This',
        entities: {
          lines: [{ item: 'cappuccino', size: 'large', quantity: 1, extras: ['honey'] }],
        },
      },
    })
  })

  test('the one size of a pastry is not asked for in the order', async () => {
    const { send } = await openItem('muffin')
    const { output, followUp } = await send('CONFIRM')
    expect(output).toEqual({ itemId: 'muffin', size: 'regular', quantity: 1, extras: [] })
    expect(followUp?.entities).toEqual({ lines: [{ item: 'muffin', quantity: 1 }] })
  })
})

test('adds no more than the order has room for, and what the button says is what the order grows by', async () => {
  const { open, send, flow, get, errorOf } = openCoffeeShop()
  const lines = [
    { item: 'latte', size: 'large', quantity: 5 },
    { item: 'latte', size: 'small', quantity: 10 },
  ]
  const { instanceId } = await open('order.place', { lines })
  await send(instanceId, 'ADD_ITEM')
  const menu = flow('menu.browse')
  const event = { type: 'SELECT_ITEM', itemId: 'latte', quantity: 10 }
  expect((await send(menu.instanceId, event)).context).toMatchObject({
    choice: { size: 'medium', quantity: 10 },
  })

  const small = await send(menu.instanceId, { type: 'CHANGE_SIZE', size: 'small' })
  expect(small.context).toMatchObject({ choice: { size: 'small', quantity: 1 } })
  // Nobody is offered to take what the order has no room for
  expect(small.events).not.toContain('CONFIRM')
  expect((await send(menu.instanceId, 'CONFIRM')).state).toBe('configuring')
  expect(errorOf(menu.instanceId)).toBeUndefined()

  // With honey it is another line, which has room again
  await send(menu.instanceId, { type: 'ADD_EXTRA', extra: 'honey' })
  const ten = await send(menu.instanceId, { type: 'CHANGE_QUANTITY', quantity: 10 })
  expect(ten.context).toMatchObject({ choice: { size: 'small', quantity: 10 } })
  expect(ten.events).toContain('CONFIRM')
  const without = await send(menu.instanceId, { type: 'REMOVE_EXTRA', extra: 'honey' })
  expect(without.context).toMatchObject({ choice: { size: 'small', quantity: 1 } })

  await send(menu.instanceId, { type: 'CHANGE_SIZE', size: 'large' })
  const changed = await send(menu.instanceId, { type: 'CHANGE_QUANTITY', quantity: 9 })
  expect(changed.context).toMatchObject({ choice: { size: 'large', quantity: 5 } })
  await send(menu.instanceId, 'CONFIRM')
  expect(get(instanceId)?.context).toMatchObject({
    lines: [{ quantity: 10 }, { quantity: 10 }],
    notice: null,
  })
})

test('knows the extras of the lines that the order has already', async () => {
  const { client, open, send, flow, get } = openCoffeeShop()
  const lines = [{ item: 'latte', quantity: 10, extras: ['honey'] }]
  const { instanceId } = await open('order.place', { lines })
  await send(instanceId, 'ADD_ITEM')
  const menu = flow('menu.browse')
  expect(menu.props['ordered']).toEqual([
    { itemId: 'latte', size: 'medium', quantity: 10, extras: ['honey'] },
  ])
  const event = { type: 'SELECT_ITEM', itemId: 'latte', quantity: 3 }
  expect((await send(menu.instanceId, event)).context).toMatchObject({ choice: { quantity: 3 } })
  await send(menu.instanceId, { type: 'ADD_EXTRA', extra: 'honey' })
  expect(get(menu.instanceId)?.context).toMatchObject({ choice: { quantity: 1 } })
  expect(await client.send(menu.instanceId, 'CONFIRM')).toBe(false)
})

test('a muffin with honey is refused with the reason', async () => {
  const { client, instanceId, errorOf } = await openMenu()
  await client.send(instanceId, { type: 'SELECT_ITEM', itemId: 'muffin', extras: ['honey'] })
  expect(errorOf(instanceId)?.details).toMatchObject({
    issues: [
      {
        path: 'extras',
        message: 'Extras go into drinks, so a Blueberry Muffin comes without honey.',
      },
    ],
  })
})

test.each<[FlowClientEvent, string?]>([
  [{ type: 'SELECT_ITEM', itemId: 'gold' }, 'INVALID_PAYLOAD'],
  [{ type: 'SELECT_ITEM', itemId: 'mocha', quantity: 11 }, 'INVALID_PAYLOAD'],
  [{ type: 'SELECT_ITEM', itemId: 'mocha', extras: ['honey', 'honey'] }, 'INVALID_PAYLOAD'],
  [{ type: 'SELECT_ITEM', itemId: 'muffin', extras: ['honey'] }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_QUANTITY', quantity: 0 }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_QUANTITY', quantity: 11 }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_SIZE', size: 'huge' }, 'INVALID_PAYLOAD'],
  [{ type: 'CHANGE_SIZE', size: 'large' }],
  [{ type: 'ADD_EXTRA', extra: 'cinnamon' }, 'INVALID_PAYLOAD'],
  // A muffin is shown
  [{ type: 'ADD_EXTRA', extra: 'honey' }],
  [{ type: 'REMOVE_EXTRA', extra: 'honey' }],
])('%o is refused, and changes nothing', async (event, code) => {
  const { client, instanceId, get, errorOf } = await openItem('muffin')
  expect(await client.send(instanceId, event)).toBe(false)
  // What the Flow does not take now needs no words, since it shows what is possible
  expect(errorOf(instanceId)?.code).toBe(code)
  expect(get(instanceId)?.context['choice']).toEqual({
    itemId: 'muffin',
    size: 'regular',
    quantity: 1,
    extras: [],
  })
})

test.each([
  'CONFIRM',
  'BACK_TO_MENU',
  { type: 'CHANGE_QUANTITY', quantity: 2 },
  { type: 'ADD_EXTRA', extra: 'honey' },
])('%o is refused while no item is chosen', async (event) => {
  const { client, instanceId, get } = await openMenu()
  expect(await client.send(instanceId, event)).toBe(false)
  expect(get(instanceId)?.state).toBe('browsing')
})

test.each(Object.entries(browseMenuFlow.events))('a model reads what %s does', (_type, payload) => {
  expect(toToolInputSchema(payload)).toMatchObject({ description: expect.any(String) })
})

test('the menu is there once, and the one an order opened is another matter', async () => {
  const { client, open, send, get } = openCoffeeShop()
  const first = await open('menu.browse')
  const order = await open('order.place')
  await send(order.instanceId, 'ADD_ITEM')
  await open('menu.browse', { category: 'tea' })
  expect(get(first.instanceId)).toBeUndefined()
  expect(
    client.getState().flows.filter(({ intentId }) => intentId === 'menu.browse'),
  ).toMatchObject([
    { parentInstanceId: order.instanceId },
    { status: 'active', context: { category: 'tea' } },
  ])
  expect(get(order.instanceId)?.state).toBe('choosingItem')
})
