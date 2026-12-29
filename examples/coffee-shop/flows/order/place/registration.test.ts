import { toToolInputSchema, type FlowSnapshot } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import { createFlowClient, type FlowRecord } from '@intentflow/core/runtime'
import { openCoffeeShop, openPage } from '../../../server/testing.ts'
import { createShopClient } from '../../../shop/client.ts'
import { draftLine } from '../../../shop/order.ts'
import { createShopFlows } from '../../registry.ts'
import { placeOrderFlow } from './definition.ts'

async function openOrder(
  entities: Record<string, unknown> = { lines: [{ item: 'latte', size: 'large' }] },
) {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('order.place', entities)
  const send = (event: Parameters<typeof shop.send>[1]) => shop.send(instanceId, event)
  /** The keys of the orders that were sent to the shop, oldest first */
  const keys = () =>
    shop.requests
      .filter(({ method, url }) => method === 'POST' && url.endsWith('/api/orders'))
      .map(({ headers }) => headers.get('idempotency-key'))
  return { ...shop, instanceId, send, keys }
}

const stoppedAtTen = 'We make at most 10 of one item at a time, so we stopped at 10.'
const tookTheFirst = 'We could not find that way to pay, so we chose your first one.'

describe('reviewing', () => {
  test('starts with what was asked for and the first payment method', async () => {
    const { open } = openCoffeeShop()
    const lines = [{ item: 'latte', size: 'large', quantity: 2, extras: ['oat-milk', 'honey'] }]
    expect(await open('order.place', { lines })).toMatchObject({
      state: 'reviewing',
      context: {
        lines: [
          {
            itemId: 'latte',
            name: 'Latte',
            size: 'large',
            quantity: 2,
            extras: [
              { id: 'honey', price: 0 },
              { id: 'oat-milk', price: 75 },
            ],
          },
        ],
        paymentMethodId: 'visa-4242',
        notice: null,
      },
      props: { pickupPlace: 'Friendly Face, 12 Market Street' },
    })
  })

  test.each(['gift-card', 'my gift card'])(
    'a way to pay that was given is the chosen one, by its id and in words: %s',
    async (paymentMethod) => {
      const { flow } = await openOrder({ paymentMethod })
      expect(flow().context).toMatchObject({ paymentMethodId: 'gift-card', notice: null })
    },
  )

  test('an unknown way to pay is not taken silently', async () => {
    const { flow, send } = await openOrder({
      lines: [{ item: 'latte', quantity: 11 }],
      paymentMethod: 'bitcoin',
    })
    expect(flow().context).toMatchObject({
      paymentMethodId: 'visa-4242',
      notice: `${stoppedAtTen} ${tookTheFirst}`,
    })
    const chosen = await send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    expect(chosen.context).toMatchObject({ paymentMethodId: 'gift-card', notice: stoppedAtTen })
    const alone = await openOrder({ paymentMethod: 'bitcoin' })
    expect(alone.flow().context['notice']).toBe(tookTheFirst)
  })

  test('what the customer should know stays until something settles it', async () => {
    const both = `${stoppedAtTen} ${tookTheFirst}`
    const { flow, send } = await openOrder({
      lines: [{ item: 'latte', quantity: 11 }],
      paymentMethod: 'bitcoin',
    })
    const noticeAfter = async (event: Parameters<typeof send>[0]) =>
      (await send(event)).context['notice']
    expect(await noticeAfter({ type: 'CHANGE_SIZE', size: 'large' })).toBe(both)
    expect(await noticeAfter({ type: 'ADD_EXTRA', extra: 'honey' })).toBe(both)
    expect(await noticeAfter({ type: 'REMOVE_EXTRA', extra: 'honey' })).toBe(both)
    // Another item is still not twelve lattes, and one more of too many says it once
    expect(await noticeAfter({ type: 'ADD_TO_ORDER', lines: [{ item: 'mocha' }] })).toBe(both)
    expect(await noticeAfter({ type: 'ADD_TO_ORDER', lines: [{ item: 'latte' }] })).toBe(both)
    expect(await noticeAfter({ type: 'REMOVE_ITEM', item: 'mocha' })).toBe(both)
    expect(await noticeAfter({ type: 'CHANGE_QUANTITY', quantity: 9 })).toBe(tookTheFirst)
    await send('CONFIRM')
    expect(flow()).toMatchObject({ state: 'confirmed', context: { notice: tookTheFirst } })
  })

  test('an empty order cannot be confirmed', async () => {
    const { client, instanceId, flow, keys } = await openOrder({})
    expect(flow().events).toContain('ADD_ITEM')
    expect(flow().events).not.toContain('CONFIRM')
    expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
    expect(keys()).toEqual([])
  })

  test('sizes and quantities change by line, and by default on the last one', async () => {
    const { send } = await openOrder()
    await send({ type: 'CHANGE_QUANTITY', index: 0, quantity: 3 })
    const { context } = await send({ type: 'CHANGE_SIZE', size: 'small' })
    expect(context['lines']).toMatchObject([{ size: 'small', quantity: 3 }])
  })

  test.each([
    [{ type: 'CHANGE_QUANTITY', index: 0, quantity: 11 }, 'INVALID_PAYLOAD'],
    [{ type: 'CHANGE_QUANTITY', index: 4, quantity: 1 }, undefined],
    [{ type: 'CHANGE_SIZE', index: 0, size: 'regular' }, undefined],
    // Another line has come to that position since
    [{ type: 'REMOVE_ITEM', index: 0, item: 'mocha' }, undefined],
    [{ type: 'CHANGE_SIZE', item: 'mocha', size: 'small' }, undefined],
    [{ type: 'ADD_TO_ORDER', lines: [] }, 'INVALID_PAYLOAD'],
    [{ type: 'SELECT_PAYMENT', id: 'visa' }, undefined],
    [{ type: 'ITEM_ADDED', line: {} }, undefined],
    [{ type: 'SUCCESS', orderId: '1' }, undefined],
  ])('%o is refused', async (event, code) => {
    const { client, instanceId, errorOf, flow } = await openOrder()
    const before = flow()
    expect(await client.send(instanceId, event)).toBe(false)
    expect(errorOf(instanceId)?.code).toBe(code)
    expect(flow()).toEqual(before)
  })

  test('opens for the customer who is signed in, with their own ways to pay', async () => {
    const { open } = openCoffeeShop({ customerId: 'sam' })
    expect((await open('order.place')).props['paymentMethods']).toEqual([
      { id: 'amex-1005', label: 'Amex ending 1005' },
    ])
  })

  test('needs a signed-in customer, which the menu does not', async () => {
    const client = createFlowClient({ registry: createShopFlows(createShopClient({ url: '' })) })
    await client.invoke('order.place', {})
    expect(client.getState()).toMatchObject({
      flows: [],
      errors: { '': { code: 'AUTH_REQUIRED' } },
    })
    await client.invoke('menu.browse', {})
    expect(client.getState().flows).toMatchObject([{ state: 'browsing' }])
  })

  test('does not open while the shop cannot be reached', async () => {
    const { client, network, errorOf } = openCoffeeShop()
    network.current = () => Promise.reject(new TypeError('Failed to fetch'))
    await client.invoke('order.place', {})
    expect(client.getState().flows).toEqual([])
    expect(errorOf()).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'The shop cannot be reached. Please try again.',
    })
  })
})

const extrasIn = ({ context }: Pick<FlowSnapshot, 'context'>) =>
  (context['lines'] as { extras: { id: string }[] }[]).map(({ extras }) =>
    extras.map(({ id }) => id),
  )

describe('extras', () => {
  const lines = [{ item: 'latte' }, { item: 'mocha' }, { item: 'croissant' }]
  test('go into the last drink, or into the one that is named', async () => {
    const { send } = await openOrder({ lines })
    expect(extrasIn(await send({ type: 'ADD_EXTRA', extra: 'honey' }))).toEqual([[], ['honey'], []])
    const latte = await send({ type: 'ADD_EXTRA', extra: 'extra-shot', item: 'latte' })
    expect(extrasIn(latte)).toEqual([['extra-shot'], ['honey'], []])
    const first = await send({ type: 'ADD_EXTRA', extra: 'sugar', index: 0 })
    expect(extrasIn(first)).toEqual([['sugar', 'extra-shot'], ['honey'], []])
    expect(first.context['lines']).toMatchObject([
      {
        extras: [
          { id: 'sugar', price: 0 },
          { id: 'extra-shot', price: 100 },
        ],
      },
      {},
      {},
    ])
  })

  test('are in a drink once, and come out again', async () => {
    const { send } = await openOrder({ lines })
    await send({ type: 'ADD_EXTRA', extra: 'honey' })
    expect(extrasIn(await send({ type: 'ADD_EXTRA', extra: 'honey' }))).toEqual([[], ['honey'], []])
    expect(extrasIn(await send({ type: 'REMOVE_EXTRA', extra: 'honey' }))).toEqual([[], [], []])
  })

  test.each([
    [lines, { type: 'ADD_EXTRA', extra: 'honey', index: 2 }],
    [lines, { type: 'REMOVE_EXTRA', extra: 'honey', index: 2 }],
    [lines, { type: 'ADD_EXTRA', extra: 'honey', item: 'chai' }],
    [[{ item: 'croissant' }], { type: 'ADD_EXTRA', extra: 'honey' }],
  ])('with %o, %o is refused by the state of the order', async (ordered, event) => {
    const { client, instanceId, errorOf, flow } = await openOrder({ lines: ordered })
    const before = flow()
    expect(await client.send(instanceId, event)).toBe(false)
    expect(errorOf(instanceId)).toBeUndefined()
    expect(flow()).toEqual(before)
  })

  const message = 'Extras go into drinks, so a Butter Croissant comes without honey.'

  test('a pastry that is named is refused by the schema, for a new line and for one there', async () => {
    const { client, instanceId, errorOf } = await openOrder({ lines })
    await client.send(instanceId, { type: 'ADD_EXTRA', extra: 'honey', item: 'croissant' })
    expect(errorOf(instanceId)).toMatchObject({
      code: 'INVALID_PAYLOAD',
      details: { issues: [{ path: 'extra', message }] },
    })
    const added = [{ item: 'croissant', extras: ['honey'] }]
    await client.send(instanceId, { type: 'ADD_TO_ORDER', lines: added })
    expect(errorOf(instanceId)?.details).toMatchObject({
      issues: [{ path: 'lines[0].extras', message }],
    })
  })

  test('an order with honey in a croissant does not open', async () => {
    const { client, errorOf } = openCoffeeShop()
    await client.invoke('order.place', { lines: [{ item: 'croissant', extras: ['honey'] }] })
    expect(client.getState().flows).toEqual([])
    expect(errorOf()?.details).toMatchObject({ issues: [{ path: 'lines[0].extras', message }] })
  })
})

describe('what a model reads', () => {
  test('is a JSON Schema, with the names that stand under a button', () => {
    const { properties } = toToolInputSchema(placeOrderFlow.entities)
    expect(properties['paymentMethod']).toMatchObject({
      type: 'string',
      description:
        'How to pay: one of the customer\'s saved payment methods, in their own words for it, such as "gift card" or "Visa", or by its id as an open order shows it. When they have none like it, the order says so. Leave it out unless they named one',
    })
    expect(properties).not.toHaveProperty('paymentMethodId')
    expect(properties['lines']).toMatchObject({
      items: {
        required: ['item'],
        properties: {
          quantity: { title: 'Quantity' },
          size: { title: 'Size' },
          item: { title: 'Item' },
          extras: {
            title: 'Extras',
            description:
              'What goes into a drink, each at most once. Honey, sugar, vanilla syrup and caramel syrup are free, oat milk is 75 cents more, an extra shot 100. Only what was asked for',
            items: {
              enum: ['honey', 'sugar', 'vanilla', 'caramel', 'oat-milk', 'extra-shot'],
            },
          },
        },
      },
    })
    const { ADD_EXTRA: add, REMOVE_EXTRA: remove } = placeOrderFlow.events
    expect(toToolInputSchema(add).description).toBe(
      'Puts an extra into a drink of the order, and into every cup of that line. Nothing changes if it is in already',
    )
    expect(toToolInputSchema(remove).description).toBe('Takes an extra out of a drink of the order')
  })
})

describe('adding an item', () => {
  test('one more of the same counts up, up to what the shop makes', async () => {
    const { send } = await openOrder()
    const add = async (quantity: number) =>
      (
        await send({
          type: 'ADD_TO_ORDER',
          lines: [{ item: 'latte', quantity }, { item: 'croissant' }],
        })
      ).context
    expect(await add(1)).toMatchObject({
      lines: [
        { itemId: 'latte', size: 'large', quantity: 2 },
        { itemId: 'croissant', quantity: 1 },
      ],
      notice: null,
    })
    expect(await add(9)).toMatchObject({
      lines: [{ quantity: 10 }, { quantity: 2 }],
      notice: stoppedAtTen,
    })
  })

  test('opens the menu as a sheet, and adds what was picked there', async () => {
    const shop = await openOrder()
    const { instanceId, get } = shop
    expect((await shop.send('ADD_ITEM')).state).toBe('choosingItem')
    const menu = shop.flow('menu.browse')
    expect(menu).toMatchObject({
      displayMode: 'sheet',
      parentInstanceId: instanceId,
      props: { isForOrder: true },
    })

    const sendToMenu = (event: Parameters<typeof shop.client.send>[1]) =>
      shop.client.send(menu.instanceId, event)
    await sendToMenu({ type: 'SELECT_ITEM', itemId: 'cappuccino' })
    await sendToMenu({ type: 'CHANGE_SIZE', size: 'large' })
    await sendToMenu({ type: 'CHANGE_QUANTITY', quantity: 2 })
    await sendToMenu({ type: 'ADD_EXTRA', extra: 'caramel' })
    await sendToMenu('CONFIRM')
    expect(get(menu.instanceId)).toBeUndefined()
    expect(get(instanceId)).toMatchObject({
      state: 'reviewing',
      context: {
        lines: [
          { itemId: 'latte' },
          {
            itemId: 'cappuccino',
            size: 'large',
            quantity: 2,
            extras: [{ id: 'caramel', price: 0 }],
          },
        ],
      },
    })
  })

  test('from the menu, the same item in the same size counts up its line, up to the limit', async () => {
    const shop = await openOrder()
    const add = async (size: string, quantity: number) => {
      await shop.send('ADD_ITEM')
      const menu = shop.flow('menu.browse')
      const event = { type: 'SELECT_ITEM', itemId: 'latte', size, quantity }
      await shop.client.send(menu.instanceId, event)
      await shop.client.send(menu.instanceId, 'CONFIRM')
      return shop.get(shop.instanceId)?.context
    }
    expect(await add('small', 1)).toMatchObject({
      lines: [
        { size: 'large', quantity: 1 },
        { size: 'small', quantity: 1 },
      ],
      notice: null,
    })
    // The menu offered nine and said why, so there is nothing left to tell
    expect(await add('large', 10)).toMatchObject({
      lines: [
        { size: 'large', quantity: 10 },
        { size: 'small', quantity: 1 },
      ],
      notice: null,
    })
  })

  test('closing the menu leaves the order as it was', async () => {
    const { client, instanceId, send, flow, get } = await openOrder()
    await send('ADD_ITEM')
    await client.dismiss(flow('menu.browse').instanceId)
    expect(get(instanceId)).toMatchObject({
      state: 'reviewing',
      context: { lines: [{ itemId: 'latte' }] },
    })
  })

  test('an item can be removed again', async () => {
    const { send } = await openOrder()
    const { context } = await send({ type: 'REMOVE_ITEM', item: 'latte', index: 0 })
    expect(context['lines']).toEqual([])
  })
})

/** The shop takes the order, and its answer never arrives */
async function placeWithoutAnswer(paymentMethod?: string) {
  const shop = await openOrder({ lines: [{ item: 'latte', size: 'large' }], paymentMethod })
  shop.network.current = async (request, answer) => {
    await answer()
    throw new TypeError('Failed to fetch')
  }
  const { state } = await shop.send('CONFIRM')
  expect(state).toBe('reviewing')
  expect(shop.errorOf(shop.instanceId)).toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'The shop cannot be reached. Please try again.',
  })
  shop.network.current = (_request, answer) => answer()
  return shop
}

describe('paying', () => {
  test('confirms with the order as the shop has it, and offers to track it', async () => {
    const shop = await openOrder({
      lines: [{ item: 'latte', size: 'large', extras: ['oat-milk'] }],
    })
    const states: unknown[] = []
    shop.client.subscribe(() => {
      const { state } = shop.flow()
      if (states.at(-1) !== state) states.push(state)
    })
    const placed = await shop.send('CONFIRM')
    expect(states).toEqual(['processing', 'confirmed'])
    expect(placed).toMatchObject({
      status: 'done',
      output: { orderId: '1001' },
      followUp: { intentId: 'order.track', label: 'Track Order', entities: { orderId: '1001' } },
    })
    expect(placed.context['receipt']).toEqual({
      orderId: '1001',
      customerFirstName: 'Alex',
      lines: [
        {
          itemId: 'latte',
          name: 'Latte',
          size: 'large',
          quantity: 1,
          extras: ['oat-milk'],
          amount: 600,
        },
      ],
      total: 600,
      paidWith: 'Visa ending 4242',
      readyAt: expect.any(String),
    })
  })

  test('is about the order from then on, and has it as the shop does, also when it is finished', async () => {
    const { client, open, send, flow } = await openOrder()
    expect(flow('order.place').about).toBeUndefined()
    const placed = await send('CONFIRM')
    expect(placed.about).toEqual({ record: 'order', id: '1001' })
    const order = () => flow('order.place').props.order
    await expect.poll(order).toMatchObject({ id: '1001', status: 'received' })

    const { instanceId } = await open('order.cancel')
    await client.send(instanceId, 'CONFIRM')
    await expect.poll(order).toMatchObject({ status: 'cancelled' })
    // What it did stays what it was
    expect(flow('order.place')).toMatchObject({ state: 'confirmed', context: placed.context })
  })

  test('a card that was declined on the first try stays the declined one, also when its answer was lost', async () => {
    const shop = await placeWithoutAnswer('mastercard-0002')
    await shop.send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    const refused = await shop.send('CONFIRM')
    expect(refused).toMatchObject({
      state: 'failed',
      context: { paymentMethodId: 'gift-card', failedPaymentMethodId: 'mastercard-0002' },
    })
    expect((await shop.send('RETRY')).context['receipt']).toMatchObject({ paidWith: 'Gift Card' })
  })

  test('a declined card is told, and another one can be tried', async () => {
    const { client, instanceId, send, shop, keys } = await openOrder()
    await send({ type: 'SELECT_PAYMENT', id: 'mastercard-0002' })
    expect(await send('CONFIRM')).toMatchObject({
      state: 'failed',
      status: 'active',
      events: ['SELECT_PAYMENT', 'RETRY'],
      context: {
        failure:
          'Mastercard ending 0002 was declined, and nothing was charged. Choose another way to pay and try again.',
        failedPaymentMethodId: 'mastercard-0002',
      },
    })
    expect((await send('RETRY')).state).toBe('failed')
    expect(shop.findOrder('alex')).toBeUndefined()

    expect(await client.send(instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })).toBe(false)
    await send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    expect((await send('RETRY')).state).toBe('confirmed')
    expect(shop.findOrder('alex')?.paidWith).toBe('Gift Card')
    // Each refusal was an answer, so each try has a key of its own
    expect(new Set(keys()).size).toBe(3)
  })

  test('two presses pay once', async () => {
    const { client, instanceId, shop } = await openOrder()
    await Promise.all([client.send(instanceId, 'CONFIRM'), client.send(instanceId, 'CONFIRM')])
    expect(shop.findOrder('alex')?.id).toBe('1001')
    expect(shop.findOrder('alex', '1002')).toBeUndefined()
  })

  test('a changed price brings the order back with the new one, and the next press places it', async () => {
    const shop = await openOrder()
    const { client, keys } = shop
    // A page that was left open for a night has the prices of yesterday
    const yesterday = JSON.stringify(client.getRecords()).replaceAll('525', '500')
    const page = openPage(shop, { records: JSON.parse(yesterday) as FlowRecord[] })
    expect(page.flow().context['lines']).toMatchObject([{ sizes: [{}, {}, { price: 500 }] }])

    const repriced = await page.send(shop.instanceId, 'CONFIRM')
    expect(repriced).toMatchObject({
      state: 'reviewing',
      status: 'active',
      context: {
        notice: 'The prices have changed, and the order now costs $5.25. Please look at it again.',
      },
    })
    expect(repriced.context['lines']).toEqual([draftLine('latte', 'large')])
    expect(shop.shop.findOrder('alex')).toBeUndefined()

    const placed = await page.send(shop.instanceId, 'CONFIRM')
    expect(placed).toMatchObject({ state: 'confirmed', context: { notice: null } })
    expect(shop.shop.findOrder('alex')).toMatchObject({ id: '1001', total: 525 })
    const [first, second] = keys()
    expect(second).not.toBe(first)
  })

  test('a changed price found on a second try forgets why the first one failed', async () => {
    const shop = await openOrder()
    await shop.send({ type: 'SELECT_PAYMENT', id: 'mastercard-0002' })
    await shop.send('CONFIRM')
    const yesterday = JSON.stringify(shop.client.getRecords()).replaceAll('525', '500')
    const page = openPage(shop, { records: JSON.parse(yesterday) as FlowRecord[] })
    expect((await page.send(shop.instanceId, 'RETRY')).context).toMatchObject({
      notice: 'The prices have changed, and the order now costs $5.25. Please look at it again.',
      failure: null,
      failedPaymentMethodId: null,
    })
  })

  test('an answer that was lost is given again to the next press', async () => {
    const shop = await placeWithoutAnswer()
    const placed = await shop.send('CONFIRM')
    expect(placed).toMatchObject({
      state: 'confirmed',
      context: { receipt: { orderId: '1001', total: 525 } },
    })
    expect(placed.context['receipt']).not.toHaveProperty('notice')
    const [first, second] = shop.keys()
    expect(second).toBe(first)
    expect(shop.shop.findOrder('alex', '1002')).toBeUndefined()
  })

  test('the receipt names what was charged, also when another way to pay is chosen by then', async () => {
    const shop = await placeWithoutAnswer()
    await shop.send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    const placed = await shop.send('CONFIRM')
    expect(placed).toMatchObject({
      state: 'confirmed',
      context: {
        paymentMethodId: 'gift-card',
        receipt: {
          orderId: '1001',
          paidWith: 'Visa ending 4242',
          notice: 'Your first try had already gone through, so this is the order as it was then.',
        },
      },
    })
    expect(shop.shop.findOrder('alex')).toMatchObject({ id: '1001', paidWith: 'Visa ending 4242' })
    expect(shop.shop.findOrder('alex', '1002')).toBeUndefined()
  })

  test.each([
    { type: 'ADD_EXTRA', extra: 'extra-shot' },
    { type: 'CHANGE_QUANTITY', quantity: 2 },
    { type: 'CHANGE_SIZE', size: 'small' },
    { type: 'ADD_TO_ORDER', lines: [{ item: 'muffin' }] },
  ])(
    'an order changed by %o after its answer was lost is shown as it was placed',
    async (event) => {
      const shop = await placeWithoutAnswer()
      await shop.send(event)
      const placed = await shop.send('CONFIRM')
      expect(placed).toMatchObject({
        state: 'confirmed',
        context: {
          receipt: {
            orderId: '1001',
            lines: [{ itemId: 'latte', size: 'large', quantity: 1, extras: [], amount: 525 }],
            total: 525,
            notice: 'Your first try had already gone through, so this is the order as it was then.',
          },
        },
      })
      expect(shop.shop.findOrder('alex')?.id).toBe('1001')
      expect(shop.shop.findOrder('alex', '1002')).toBeUndefined()
    },
  )
})
