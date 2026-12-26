import { demoSession } from '../../../server/session.ts'
import { describe, expect, test } from 'vitest'
import { errorsIn, lastSnapshot, openCoffeeShop, snapshots } from '../../../server/testing.ts'

async function openOrder(
  entities: Record<string, unknown> = { lines: [{ item: 'latte', size: 'large' }] },
) {
  const shop = openCoffeeShop()
  const { instanceId } = lastSnapshot(await shop.invoke('order.place', entities))
  return { ...shop, instanceId }
}

describe('reviewing', () => {
  test('starts with what was asked for and the first payment method', async () => {
    const { invoke } = openCoffeeShop()
    const entities = { lines: [{ item: 'latte', size: 'large', quantity: 2 }] }
    expect(lastSnapshot(await invoke('order.place', entities))).toMatchObject({
      state: 'reviewing',
      context: {
        lines: [{ itemId: 'latte', name: 'Latte', size: 'large', quantity: 2 }],
        paymentMethodId: 'visa-4242',
      },
      props: { pickupPlace: 'Friendly Face, 12 Market Street' },
    })
  })

  test('an empty order cannot be confirmed', async () => {
    const { instanceId, send, flows, alex, threadId } = await openOrder({})
    const { events } = await flows.get({ instanceId, session: alex, threadId })
    expect(events).toContain('ADD_ITEM')
    expect(events).not.toContain('CONFIRM')
    expect(errorsIn(await send(instanceId, 'CONFIRM'))).toMatchObject([
      { code: 'INVALID_TRANSITION' },
    ])
  })

  test('sizes and quantities change by line, and by default on the last one', async () => {
    const { instanceId, send } = await openOrder()
    await send(instanceId, { type: 'CHANGE_QUANTITY', index: 0, quantity: 3 })
    const changed = lastSnapshot(await send(instanceId, { type: 'CHANGE_SIZE', size: 'small' }))
    expect(changed.context['lines']).toMatchObject([{ size: 'small', quantity: 3 }])
  })

  test.each([
    [{ type: 'CHANGE_QUANTITY', index: 0, quantity: 11 }, 'INVALID_PAYLOAD'],
    [{ type: 'CHANGE_QUANTITY', index: 4, quantity: 1 }, 'INVALID_TRANSITION'],
    [{ type: 'CHANGE_SIZE', index: 0, size: 'regular' }, 'INVALID_TRANSITION'],
    // Another line has come to that position since
    [{ type: 'REMOVE_ITEM', index: 0, item: 'mocha' }, 'INVALID_TRANSITION'],
    [{ type: 'CHANGE_SIZE', item: 'mocha', size: 'small' }, 'INVALID_TRANSITION'],
    [{ type: 'ADD_TO_ORDER', lines: [] }, 'INVALID_PAYLOAD'],
    [{ type: 'SELECT_PAYMENT', id: 'visa' }, 'INVALID_TRANSITION'],
    [{ type: 'ITEM_ADDED', line: {} }, 'INVALID_EVENT'],
    [{ type: 'SUCCESS', orderId: '1' }, 'INVALID_EVENT'],
  ])('%o is refused', async (event, code) => {
    const { instanceId, send } = await openOrder()
    expect(errorsIn(await send(instanceId, event))).toMatchObject([{ code }])
  })

  test('needs a signed-in customer', async () => {
    const { invoke } = openCoffeeShop()
    expect(errorsIn(await invoke('order.place', {}, {}))).toMatchObject([
      { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' },
    ])
  })

  test('another customer cannot touch it, nor learn that it exists', async () => {
    const { instanceId, send } = await openOrder()
    const outputs = await send(instanceId, 'CONFIRM', demoSession('sam'))
    expect(snapshots(outputs)).toEqual([])
    expect(errorsIn(outputs)).toMatchObject([{ code: 'INSTANCE_NOT_FOUND' }])
  })
})

describe('adding an item', () => {
  test('one more of the same counts up, up to what the shop makes', async () => {
    const { instanceId, send } = await openOrder()
    const add = async (quantity: number) =>
      lastSnapshot(
        await send(instanceId, {
          type: 'ADD_TO_ORDER',
          lines: [{ item: 'latte', quantity }, { item: 'croissant' }],
        }),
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
      notice: 'We make at most 10 of one item at a time.',
    })
  })

  test('opens the menu as a sheet, and adds what was picked there', async () => {
    const { instanceId, send } = await openOrder()
    const opened = await send(instanceId, 'ADD_ITEM')
    expect(lastSnapshot(opened, 'order.place').state).toBe('choosingItem')
    const menu = lastSnapshot(opened, 'menu.browse')
    expect(menu).toMatchObject({
      displayMode: 'sheet',
      parentInstanceId: instanceId,
      props: { isForOrder: true },
    })

    const shown = await send(menu.instanceId, { type: 'SELECT_ITEM', itemId: 'cappuccino' })
    expect(snapshots(shown, 'order.place')).toEqual([])
    await send(menu.instanceId, { type: 'CHANGE_SIZE', size: 'large' })
    await send(menu.instanceId, { type: 'CHANGE_QUANTITY', quantity: 2 })
    const added = await send(menu.instanceId, 'CONFIRM')
    expect(lastSnapshot(added, 'menu.browse').status).toBe('dismissed')
    expect(lastSnapshot(added, 'order.place')).toMatchObject({
      state: 'reviewing',
      context: {
        lines: [{ itemId: 'latte' }, { itemId: 'cappuccino', size: 'large', quantity: 2 }],
      },
    })
  })

  test('from the menu, the same item in the same size counts up its line, up to the limit', async () => {
    const { instanceId, send } = await openOrder()
    const add = async (size: string, quantity: number) => {
      const menu = lastSnapshot(await send(instanceId, 'ADD_ITEM'), 'menu.browse')
      await send(menu.instanceId, { type: 'SELECT_ITEM', itemId: 'latte', size, quantity })
      return lastSnapshot(await send(menu.instanceId, 'CONFIRM'), 'order.place').context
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
    const { instanceId, send, dismiss } = await openOrder()
    const menu = lastSnapshot(await send(instanceId, 'ADD_ITEM'), 'menu.browse')
    const order = lastSnapshot(await dismiss(menu.instanceId), 'order.place')
    expect(order).toMatchObject({ state: 'reviewing', context: { lines: [{ itemId: 'latte' }] } })
  })

  test('an item can be removed again', async () => {
    const { instanceId, send } = await openOrder()
    const outputs = await send(instanceId, { type: 'REMOVE_ITEM', item: 'latte', index: 0 })
    expect(lastSnapshot(outputs).context['lines']).toEqual([])
  })
})

describe('paying', () => {
  test('confirms with the order number and offers to track it', async () => {
    const { instanceId, send } = await openOrder()
    const outputs = await send(instanceId, 'CONFIRM')
    expect(snapshots(outputs).map(({ state }) => state)).toEqual(['processing', 'confirmed'])
    expect(lastSnapshot(outputs)).toMatchObject({
      status: 'done',
      context: { receipt: { orderId: '1001', customerFirstName: 'Alex', total: 525 } },
      output: { orderId: '1001' },
      followUp: { intentId: 'order.track', label: 'Track Order', entities: { orderId: '1001' } },
    })
  })

  test('a declined card is told, and another one can be tried', async () => {
    const { instanceId, send, shop } = await openOrder()
    await send(instanceId, { type: 'SELECT_PAYMENT', id: 'mastercard-0002' })
    expect(lastSnapshot(await send(instanceId, 'CONFIRM'))).toMatchObject({
      state: 'failed',
      status: 'active',
      events: ['SELECT_PAYMENT', 'RETRY'],
      context: {
        failure: expect.stringContaining('Mastercard ending 0002 was declined'),
        failedPaymentMethodId: 'mastercard-0002',
      },
    })
    expect(lastSnapshot(await send(instanceId, 'RETRY')).state).toBe('failed')
    expect(shop.findOrder('alex')).toBeUndefined()

    expect(errorsIn(await send(instanceId, { type: 'SELECT_PAYMENT', id: 'cash' }))).toMatchObject([
      { code: 'INVALID_TRANSITION' },
    ])
    await send(instanceId, { type: 'SELECT_PAYMENT', id: 'gift-card' })
    expect(lastSnapshot(await send(instanceId, 'RETRY')).state).toBe('confirmed')
    expect(shop.findOrder('alex')?.paidWith).toBe('Gift Card')
  })

  test('the same event sent twice pays once', async () => {
    const { instanceId, flows, alex: session, threadId, shop } = await openOrder()
    const confirm = async () => {
      const event = { type: 'CONFIRM' }
      const input = { instanceId, event, eventId: 'confirm-1', session, threadId }
      for await (const _ of flows.send(input));
    }
    await Promise.all([confirm(), confirm()])
    expect(shop.findOrder('alex')?.id).toBe('1001')
    expect(shop.findOrder('alex', '1002')).toBeUndefined()
  })
})
