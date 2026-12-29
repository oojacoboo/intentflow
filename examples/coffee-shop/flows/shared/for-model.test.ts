import type { FlowSnapshot } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import { openCoffeeShop } from '../../server/testing.ts'
import type { OrderStatus } from '../../shop/order.ts'
import { orderWith } from '../order/order.test.fixture.ts'
import { describeForModel } from './for-model.ts'

const cappuccino = { item: 'cappuccino', extras: ['honey'] }
const inDemo = 'This is a demo shop: no real money is charged and no coffee is made.'
const ways =
  'Ways to pay: `visa-4242` (Visa ending 4242), `gift-card` (Gift Card), `mastercard-0002` (Mastercard ending 0002).'
const pickup = 'Pickup at Friendly Face, 12 Market Street.'

async function open(intentId = 'order.place', entities: object = { lines: [cappuccino] }) {
  const page = openCoffeeShop()
  const { instanceId } = await page.open(intentId, { ...entities })
  return {
    ...page,
    send: (event: Parameters<typeof page.send>[1]) => page.send(instanceId, event),
    start: (event: string) => page.client.send(instanceId, event),
    words: () => describeForModel(page.get(instanceId)!),
    text: () => describeForModel(page.get(instanceId)!)?.text,
    besideCard: () => describeForModel(page.get(instanceId)!, { presentation: 'card' }),
  }
}

describe('an order', () => {
  test('that is open has what it holds, its total, and every way to pay with its id', async () => {
    const { words, text, send } = await open()
    // The size is one that nobody named, and that is no news
    expect(words()).toEqual({
      text: `Not placed: 1 × Cappuccino, medium, with honey. Total $4.50, to be paid with Visa ending 4242. ${pickup} ${ways} ${inDemo}`,
    })
    // What the user pressed since, and not what it began with
    await send({ type: 'CHANGE_SIZE', size: 'large' })
    await send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    await send({ type: 'ADD_TO_ORDER', lines: [{ item: 'croissant', quantity: 2 }] })
    expect(text()).toContain(
      'Not placed: 1 × Cappuccino, large, with honey; 2 × Butter Croissant. Total $12.50, to be paid with Gift Card.',
    )
  })

  test('is what it holds beside a card, with no step to offer and no demo to warn of', async () => {
    const { besideCard, words, send } = await open()
    expect(besideCard()).toEqual({
      text: `The order: 1 × Cappuccino, medium, with honey. Total $4.50, to be paid with Visa ending 4242. ${pickup} ${ways}`,
    })
    await send({ type: 'SELECT_PAYMENT', id: 'mastercard-0002' })
    await send('CONFIRM')
    // What the customer is to hear is the same in any host
    expect(besideCard()?.text).toMatch(/^The order: /)
    expect(besideCard()?.tellUser).toBe(words()?.tellUser)
    expect(besideCard()?.tellUser).toContain('was declined')
    await send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    await send('RETRY')
    expect(besideCard()?.text).toMatch(/^Order 1001 was placed: /)
    const empty = await open('order.place', {})
    expect(empty.besideCard()).toEqual({ text: `Nothing is in the order yet. ${ways}` })
    for (const each of [besideCard(), empty.besideCard()]) expect(each?.text).not.toContain('demo')
  })

  test('has the same words in a host that does not tell as in one without cards', async () => {
    const page = openCoffeeShop()
    const snapshot = await page.open('order.place', { lines: [cappuccino] })
    const words = describeForModel(snapshot, { presentation: 'words' })
    expect(words?.text).toMatch(/^Not placed: /)
    expect(describeForModel(snapshot, { presentation: 'unknown' })).toEqual(words)
  })

  test('that waits for an item from the menu says the same', async () => {
    const { words, send } = await open()
    const before = words()
    await send('ADD_ITEM')
    expect(words()).toEqual(before)
  })

  test('that is empty says so', async () => {
    const { words } = await open('order.place', {})
    expect(words()).toEqual({ text: `Nothing is in the order yet. ${ways} ${inDemo}` })
  })

  test('has what is otherwise than asked apart, also while it is empty', async () => {
    const paypal = 'We could not find that way to pay, so we chose your first one.'
    const many = await open('order.place', {
      lines: [{ item: 'latte', quantity: 12 }],
      paymentMethod: 'PayPal',
    })
    expect(many.words()).toEqual({
      text: expect.stringMatching(/^Not placed: 10 × Latte, medium\./),
      tellUser: `We make at most 10 of one item at a time, so we stopped at 10. ${paypal}`,
    })
    expect(many.text()).not.toContain('at most')
    const empty = await open('order.place', { paymentMethod: 'PayPal' })
    expect(empty.words()).toEqual({
      text: `Nothing is in the order yet. ${ways} ${inDemo}`,
      tellUser: paypal,
    })
  })

  test('says it also after what else the same call did, and once it is placed', async () => {
    const stopped = 'We make at most 10 of one item at a time, so we stopped at 10.'
    const { words, send } = await open('order.place', { lines: [{ item: 'latte', quantity: 12 }] })
    await send({ type: 'CHANGE_SIZE', size: 'large' })
    await send({ type: 'SELECT_PAYMENT', id: 'mastercard-0002' })
    expect(words()?.tellUser).toBe(stopped)
    await send('CONFIRM')
    expect(words()?.tellUser).toBe(
      `Mastercard ending 0002 was declined, and nothing was charged. Choose another way to pay and try again. ${stopped}`,
    )
    await send({ type: 'SELECT_PAYMENT', id: 'gift-card' })
    await send('RETRY')
    expect(words()).toEqual({
      text: expect.stringMatching(/^Order 1001 was placed: 10 × Latte, large\./),
      tellUser: stopped,
    })
  })

  test('that was declined says why, until the next try', async () => {
    const { words, text, send, start } = await open()
    await send({ type: 'SELECT_PAYMENT', id: 'mastercard-0002' })
    await send('CONFIRM')
    expect(text()).toMatch(/^Not placed: /)
    expect(words()?.tellUser).toBe(
      'Mastercard ending 0002 was declined, and nothing was charged. Choose another way to pay and try again.',
    )
    await send({ type: 'SELECT_PAYMENT', id: 'visa-4242' })
    const sent = start('RETRY')
    expect(text()).toMatch(/^Being placed: /)
    expect(words()?.tellUser).toBeUndefined()
    await sent
    expect(text()).toMatch(/^Order 1001 was placed: .* paid with Visa ending 4242\./)
  })

  test('that was placed has its number and when it is ready', async () => {
    const { words, text, send } = await open()
    await send('CONFIRM')
    expect(text()).toMatch(
      /^Order 1001 was placed: 1 × Cappuccino, medium, with honey\. Total \$4\.50, paid with Visa ending 4242\. .*It should be ready at \d{4}-\d\d-\d\dT[\d:.]+Z \(UTC\)\. Pickup at /,
    )
    expect(text()).not.toContain('Ways to pay')
    expect(text()?.endsWith(inDemo)).toBe(true)
    expect(words()?.tellUser).toBeUndefined()
  })
})

/** A Flow about an order, as a card has it */
const aboutOrder = (
  intentId: string,
  status: OrderStatus,
  rest: Partial<FlowSnapshot> = {},
  presentation: 'card' | 'words' = 'words',
) =>
  describeForModel(
    {
      intentId,
      state: 'following',
      props: { order: orderWith(status) },
      context: { refusal: null },
      ...rest,
    } as FlowSnapshot,
    { presentation },
  )

const twoLattes = '2 × Latte, large. Total $10.50, paid with Visa ending 4242.'
const due = 'It should be ready at 2026-05-04T08:01:30.000Z (UTC).'

test.each<[OrderStatus, string]>([
  ['received', `Status: Received. ${due} Pickup at 12 Market Street.`],
  ['preparing', `Status: Preparing. ${due} Pickup at 12 Market Street.`],
  ['ready', 'Status: Ready. Pickup at 12 Market Street.'],
  ['picked_up', 'Status: Picked Up.'],
  ['cancelled', 'It was cancelled, and $10.50 goes back to Visa ending 4242.'],
])('an order that is followed says how far it is: %s', (status, progress) => {
  const words = `Order 1001 was placed: ${twoLattes} ${progress} ${inDemo}`
  expect(aboutOrder('order.track', status)).toEqual({ text: words })
  expect(aboutOrder('order.track', status, {}, 'card')).toEqual({
    text: `Order 1001 was placed: ${twoLattes} ${progress}`,
  })
  // The receipt of an order goes on with it
  const receipt = { orderId: '1001', ...orderWith('received') }
  const context = { lines: [], receipt }
  const props = { paymentMethods: [], pickupPlace: '12 Market Street', order: orderWith(status) }
  expect(aboutOrder('order.place', status, { state: 'confirmed', context, props })).toEqual({
    text: words,
  })
})

test('a price that has changed is told, and so is an order that an earlier try had placed', () => {
  const context = { lines: [], notice: 'The prices have changed.', paymentMethodId: 'visa-4242' }
  const props = { paymentMethods: [], pickupPlace: '12 Market Street' }
  expect(
    aboutOrder('order.place', 'received', { state: 'reviewing', context, props }),
  ).toMatchObject({ tellUser: 'The prices have changed.' })
  const notice = 'Your first try had gone through.'
  const receipt = { orderId: '1001', ...orderWith('received'), notice }
  const placed = { state: 'confirmed', context: { lines: [], receipt }, props }
  expect(aboutOrder('order.place', 'received', placed)).toMatchObject({
    text: expect.stringMatching(/^Order 1001 was placed: /),
    tellUser: notice,
  })
})

test.each<[state: string, refusal: string | null, words: string]>([
  ['confirming', null, `Order 1001 is not cancelled: ${twoLattes}`],
  ['cancelling', null, `Order 1001 is being cancelled: ${twoLattes}`],
  ['kept', null, `Order 1001 is not cancelled: ${twoLattes} The customer kept it.`],
  ['refused', 'Order 1001 was already picked up.', `Order 1001 is not cancelled: ${twoLattes}`],
  ['cancelled', null, 'Order 1001 is cancelled. $10.50 goes back to Visa ending 4242.'],
])('a cancellation that is %s says whether it is done, and why not', (state, refusal, words) => {
  // The order in the props can be from before
  const rest = { state, context: { refusal } }
  expect(aboutOrder('order.cancel', 'received', rest)).toEqual({
    text: `${words} ${inDemo}`,
    tellUser: refusal ?? undefined,
  })
  // Beside a card that is what the card is for, and a model would make an offer of it
  expect(aboutOrder('order.cancel', 'received', rest, 'card')).toEqual({
    text: words.replace(' is not cancelled:', ':'),
    tellUser: refusal ?? undefined,
  })
})

test('the menu says what it shows, and that a choice is not an order', async () => {
  const { words, send } = await open('menu.browse', { category: 'pastries' })
  const prices = 'The prices are in the description of `order_place`.'
  expect(words()).toEqual({
    text: `The menu is open at Pastries: Butter Croissant (Baked every morning); Blueberry Muffin (With a sugar crust); Cinnamon Roll (Warm, with cream cheese icing). ${prices}`,
  })
  await send({ type: 'SELECT_ITEM', itemId: 'mocha', size: 'small', extras: ['honey'] })
  expect(words()).toEqual({
    text: `Shown on the menu: 1 × Mocha, small, with honey. ${prices}`,
  })
  await send('CONFIRM')
  expect(words()).toEqual({
    text: `Chosen from the menu, and not ordered: 1 × Mocha, small, with honey. ${prices}`,
  })
})

test('a Flow without words of the shop is left to its data', () => {
  expect(aboutOrder('order.gift', 'received')).toBeUndefined()
})
