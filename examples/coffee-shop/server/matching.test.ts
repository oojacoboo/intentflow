import { toolName } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import { createShopFlows } from '../flows/registry.ts'
import { createShopClient } from '../shop/client.ts'
import { draftLine, MAXIMUM_QUANTITY, requestedItem } from '../shop/order.ts'
import { suggestions } from '../web/suggestions.ts'
import { openCoffeeShop, openPage } from './testing.ts'

/** What a message opens for a customer who has ordered before, and has nothing open */
async function openedBy(text: string) {
  const { client, shop } = openCoffeeShop()
  const order = { lines: [requestedItem(draftLine('latte'))], paymentMethodId: 'visa-4242' }
  await shop.placeOrder({ ...order, total: 475, customerId: 'alex', idempotencyKey: 'before' })
  await client.prompt(text)
  const { toolCalls, flows } = client.getState()
  return { tool: toolCalls[0]?.name, input: toolCalls[0]?.input, flows: flows.length }
}
const opens = (intentId: string, input: object) => ({ tool: toolName(intentId), input, flows: 1 })

test.each([
  ['Show Me the Menu', 'menu.browse', {}],
  ['Order a Large Latte', 'order.place', { lines: [{ item: 'latte', size: 'large' }] }],
  ['Where Is My Order?', 'order.track', {}],
  ['Cancel My Order', 'order.cancel', {}],
])('the suggestion "%s" opens %s', async (suggestion, intentId, entities) => {
  expect(suggestions).toContain(suggestion)
  expect(await openedBy(suggestion)).toEqual(opens(intentId, entities))
})

test('every suggestion is covered above', () => {
  expect(suggestions).toHaveLength(4)
})

test.each([
  [
    "I'd like two small cappuccinos please",
    'order.place',
    { lines: [{ item: 'cappuccino', size: 'small', quantity: 2 }] },
  ],
  ['can I get a cold brew', 'order.place', { lines: [{ item: 'cold-brew' }] }],
  ['three croissants to go', 'order.place', { lines: [{ item: 'croissant', quantity: 3 }] }],
  ['I want to place an order', 'order.place', {}],
  [
    'two lattes and a croissant',
    'order.place',
    { lines: [{ item: 'latte', quantity: 2 }, { item: 'croissant' }] },
  ],
  [
    'a large latte, two small mochas and a chai',
    'order.place',
    {
      lines: [
        { item: 'latte', size: 'large' },
        { item: 'mocha', size: 'small', quantity: 2 },
        { item: 'chai' },
      ],
    },
  ],
  [
    'a small latte and a large latte',
    'order.place',
    {
      lines: [
        { item: 'latte', size: 'small' },
        { item: 'latte', size: 'large' },
      ],
    },
  ],
  ['what do you have', 'menu.browse', {}],
  ['what do you recommend?', 'menu.browse', {}],
  ['coffee', 'menu.browse', { category: 'coffee' }],
  ['a coffee please', 'menu.browse', { category: 'coffee' }],
  ['what teas do you have?', 'menu.browse', { category: 'tea' }],
  ['which pastries do you serve', 'menu.browse', { category: 'pastries' }],
  ['what are the prices?', 'menu.browse', {}],
  ['is my order ready yet?', 'order.track', {}],
  ['how long until I can pick up my coffee?', 'order.track', {}],
  ["what's the status of my order", 'order.track', {}],
  ['please cancel the order', 'order.cancel', {}],
  ['I changed my mind about my order', 'order.cancel', {}],
])('"%s" opens %s', async (text, intentId, entities) => {
  expect(await openedBy(text)).toEqual(opens(intentId, entities))
})

const notSure =
  'I am not sure what you mean. I can help with: Menu, Place Order, Track Order, Cancel Order.'

test.each([
  'Tell me a joke about giraffes',
  // Messages 13, 14, 16 and 17
  'do you have a frappe?',
  'something warm',
  'I am allergic to nuts, what can I have?',
  'fix my bike',
])('"%s" gets an answer in words', async (text) => {
  const { client, said } = openCoffeeShop()
  await client.prompt(text)
  expect(said()).toEqual([notSure])
  expect(client.getState().flows).toEqual([])
})

const examples = createShopFlows(createShopClient({ url: '' }))
  .toToolDefinitions({ session: { userId: 'alex' } })
  .flatMap(({ name, examples: requests }) => requests.map((text) => [text, name] as const))

test('a question about cancelling does not wait for an answer first', async () => {
  expect(await openedBy('Can I still cancel my order?')).toEqual(opens('order.cancel', {}))
})

test.each<[string, object]>([
  ['a blueberry muffin', { item: 'muffin' }],
  ['a butter croissant', { item: 'croissant' }],
  ['a masala chai', { item: 'chai' }],
  ['a latte with vanilla syrup', { item: 'latte', extras: ['vanilla'] }],
  ['a latte with caramel syrup', { item: 'latte', extras: ['caramel'] }],
])('"%s" is a name of the menu, and no word of it is left over', async (text, line) => {
  expect(await openedBy(text)).toEqual(opens('order.place', { lines: [line] }))
})

test.each(examples)('the declared example "%s" leads to %s', async (text, tool) => {
  expect(await openedBy(text)).toMatchObject({ tool, flows: 1 })
})

interface Line {
  itemId: string
  size: string
  quantity: number
  extras: { id: string }[]
}
const line = (itemId: string, size: string, quantity = 1, ...extras: string[]): Line => ({
  itemId,
  size,
  quantity,
  extras: extras.map((id) => ({ id })),
})
const latte = line('latte', 'large')

type CoffeeShop = ReturnType<typeof openCoffeeShop>

/** What the feed holds, oldest first: who said something, or the instanceId of a Flow */
const feedOf = ({ client }: Pick<CoffeeShop, 'client'>) =>
  client
    .getState()
    .messages.map((message) => (message.role === 'flow' ? message.instanceId : message.role))

const flowsOf = ({ client }: Pick<CoffeeShop, 'client'>, intentId: string) =>
  client.getState().flows.filter((flow) => flow.intentId === intentId)

/** Each message is about what the one before it left */
async function say({ client }: Pick<CoffeeShop, 'client'>, ...texts: string[]) {
  // oxlint-disable-next-line no-await-in-loop
  for (const text of texts) await client.prompt(text)
}

/** Opens an order for a large latte, says the rest, and returns the orders that are there then */
async function talk(...texts: string[]) {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('order.place', {
    lines: [{ item: 'latte', size: 'large' }],
  })
  await say(shop, ...texts)
  const others = flowsOf(shop, 'order.place').filter((other) => other.instanceId !== instanceId)
  const { clarification } = shop.client.getState()
  return { ...shop, instanceId, order: shop.get(instanceId)!, others, clarification }
}

describe('extras in a new order', () => {
  test.each<[string, Line[], number]>([
    // Messages 1, 3, 4 and 7
    ['a cappuccino with honey', [line('cappuccino', 'medium', 1, 'honey')], 450],
    ['a large latte', [latte], 525],
    ['a latte', [line('latte', 'medium')], 475],
    [
      'cappuccino with honey and an extra shot',
      [line('cappuccino', 'medium', 1, 'honey', 'extra-shot')],
      550,
    ],
    ['a large latte with oat milk', [line('latte', 'large', 1, 'oat-milk')], 600],
    ['two lattes with honey', [line('latte', 'medium', 2, 'honey')], 950],
  ])('"%s"', async (text, lines, total) => {
    const shop = openCoffeeShop()
    await say(shop, text)
    const { instanceId, context } = shop.flow('order.place')
    expect(context['lines']).toMatchObject(lines)
    const { context: placed } = await shop.send(instanceId, 'CONFIRM')
    expect(placed['receipt']).toMatchObject({ total })
  })
})

describe('what an order has no place for is asked about, and nothing opens before the answer', () => {
  const others = ['menu.browse', 'order.track']

  test.each<[string, string, string, object]>([
    // Messages 5, 6, 8, 9, 10 and 12
    [
      'a cappuccino with cinnamon',
      'cinnamon',
      'Place Order, with items (item "cappuccino")',
      { item: 'cappuccino' },
    ],
    [
      'a latte with hazelnut syrup',
      'hazelnut syrup',
      'Place Order, with items (item "latte")',
      { item: 'latte' },
    ],
    [
      'two lattes, one with oat milk',
      'one',
      'Place Order, with items (extras ("oat-milk"), quantity 2, item "latte")',
      { item: 'latte', quantity: 2, extras: ['oat-milk'] },
    ],
    [
      'a latte with two extra shots',
      'two',
      'Place Order, with items (extras ("extra-shot"), item "latte")',
      { item: 'latte', extras: ['extra-shot'] },
    ],
    // One latte, whichever way round the two are said
    [
      'two honeys in a latte',
      'two',
      'Place Order, with items (extras ("honey"), item "latte")',
      { item: 'latte', extras: ['honey'] },
    ],
    [
      'a latte with two sugars',
      'two',
      'Place Order, with items (extras ("sugar"), item "latte")',
      { item: 'latte', extras: ['sugar'] },
    ],
    ['a latte without sugar', 'sugar', 'Place Order, with items (item "latte")', { item: 'latte' }],
    [
      'a large latte and a frappe',
      'frappe',
      'Place Order, with items (size "large", item "latte")',
      { item: 'latte', size: 'large' },
    ],
  ])('"%s" asks about "%s"', async (text, unmatched, description, asked) => {
    const shop = openCoffeeShop()
    await say(shop, text)
    const { clarification, flows } = shop.client.getState()
    expect(flows).toEqual([])
    expect(clarification).toMatchObject({
      message: `I do not know what to do with "${unmatched}". Do you want to go on without it?`,
      options: [
        {
          label: 'Go On Without It',
          description,
          intentId: 'order.place',
          entities: { lines: [asked] },
        },
        ...others.map((intentId) => ({ intentId })),
      ],
    })

    // Message 37: a press on an answer opens it at once
    const [answer] = clarification!.options!
    const order = await shop.open(answer!.intentId!, answer!.entities)
    expect(order).toMatchObject({ state: 'reviewing', context: { lines: [{}], notice: null } })
  })

  test.each<[string, string, string[]]>([
    // Message 18
    ['my usual, but large', '"usual", "large"', ['order.place']],
    ['can I get two flat whites', '"two flat whites"', ['order.place']],
    ['order a cappucino', '"cappucino"', ['order.place', 'order.track', 'order.cancel']],
  ])('"%s" asks what is wanted', async (text, unmatched, intentIds) => {
    const shop = openCoffeeShop()
    await say(shop, text)
    const { clarification, flows } = shop.client.getState()
    expect(flows).toEqual([])
    expect(clarification?.message).toBe(
      `I do not know what to do with ${unmatched}. Is one of these what you want?`,
    )
    expect(clarification?.options?.map(({ intentId }) => intentId)).toEqual(intentIds)
  })

  // Message 11
  test('"a croissant with honey" is told why not', async () => {
    const shop = openCoffeeShop()
    await say(shop, 'a croissant with honey')
    expect(shop.said()).toEqual([
      'Extras go into drinks, so a Butter Croissant comes without honey.',
    ])
    expect(shop.client.getState().flows).toEqual([])
  })

  // Message 15
  test('"what is in a chai?" does not order one', async () => {
    const shop = openCoffeeShop()
    await say(shop, 'what is in a chai?')
    expect(shop.client.getState()).toMatchObject({
      flows: [],
      clarification: {
        message: 'Do you want to open Place Order?',
        options: [{ label: 'Place Order', entities: { lines: [{ item: 'chai' }] } }],
      },
    })
  })

  test.each([
    'give me a medium masala chai',
    'a blueberry muffin please',
    'a butter croissant',
    'I want to buy a latte',
    'another latte please',
    'good morning, a latte please',
    'add a mocha',
    'Add a large cappuccino',
  ])('not when everything has one: "%s"', async (text) => {
    const shop = openCoffeeShop()
    await say(shop, text)
    expect(shop.flow('order.place').context).toMatchObject({
      lines: [{ quantity: 1 }],
      notice: null,
    })
  })

  test('nor for "add" after an order that was placed', async () => {
    const shop = await talk('confirm', 'add a mocha')
    expect(shop.others).toMatchObject([
      { context: { lines: [line('mocha', 'medium')], notice: null } },
    ])
  })
})

test.each(['I want 12 lattes', 'a dozen lattes', 'eleven lattes'])(
  '"%s" opens an order for ten, which says so',
  async (text) => {
    const shop = openCoffeeShop()
    await say(shop, text)
    expect(shop.flow().context).toMatchObject({
      lines: [{ itemId: 'latte', quantity: MAXIMUM_QUANTITY }],
      notice: 'We make at most 10 of one item at a time, so we stopped at 10.',
    })
  },
)

test.each<[string, Line[]]>([
  ['make it large', [latte]],
  ['actually make it a small', [line('latte', 'small')]],
  ['make the latte small', [line('latte', 'small')]],
  ['the small one', [line('latte', 'small')]],
  ['make it two', [line('latte', 'large', 2)]],
  ['two of them', [line('latte', 'large', 2)]],
  ['actually two lattes', [line('latte', 'large', 2)]],
  ['add a croissant to my order', [latte, line('croissant', 'regular')]],
  ['and a mocha', [latte, line('mocha', 'medium')]],
  // Message 20
  ['add a mocha', [latte, line('mocha', 'medium')]],
  ['can I get two small mochas too?', [latte, line('mocha', 'small', 2)]],
  ['a chai and a croissant', [latte, line('chai', 'medium'), line('croissant', 'regular')]],
  ['another latte', [line('latte', 'large', 2)]],
  ['Order a Large Latte', [line('latte', 'large', 2)]],
  ['add a small latte', [latte, line('latte', 'small')]],
  ['remove the latte', []],
  ['take the latte off', []],
  // Message 22
  ['add honey to the latte', [line('latte', 'large', 1, 'honey')]],
  ['with honey please', [line('latte', 'large', 1, 'honey')]],
  ['add an extra shot', [line('latte', 'large', 1, 'extra-shot')]],
  ['add a mocha with honey', [latte, line('mocha', 'medium', 1, 'honey')]],
  ['a latte with honey', [latte, line('latte', 'large', 1, 'honey')]],
])('"%s" changes the open order, which then stands at the end', async (text, lines) => {
  const shop = await talk(text)
  const { order, others, instanceId } = shop
  expect(others).toEqual([])
  expect(order.context['lines']).toMatchObject(lines)
  expect(order.context['lines']).toHaveLength(lines.length)
  expect(order.state).toBe('reviewing')
  expect(feedOf(shop)).toEqual(['user', instanceId])
})

test('an extra comes out again in words', async () => {
  const { order } = await talk('add honey to the latte', 'remove the honey')
  expect(order.context['lines']).toMatchObject([latte])
})

// Messages 26 and 43
test('"make it large" keeps the way to pay that was chosen', async () => {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('order.place', { lines: [{ item: 'latte' }] })
  await shop.send(instanceId, { type: 'SELECT_PAYMENT', id: 'gift-card' })
  await say(shop, 'make it large')
  expect(shop.get(instanceId)?.context).toMatchObject({
    lines: [latte],
    paymentMethodId: 'gift-card',
  })
  expect(feedOf(shop)).toEqual(['user', instanceId])
})

test.each(['yes, place it', 'place order', 'order it', 'confirm'])(
  // Message 28
  '"%s" places the open order',
  async (text) => {
    const shop = await talk(text)
    expect(shop.order.state).toBe('confirmed')
    expect(shop.others).toEqual([])
    expect(feedOf(shop)).toEqual(['user', shop.instanceId])
  },
)

/** What a question about the open order says before it asks */
const unchanged = 'I have not changed anything in Place Order.'
const instead = (unmatched: string) =>
  `I do not know what to do with "${unmatched}", so I have not changed anything in Place Order.`

test.each<[string, string, string[]]>([
  // Messages 21, 23, 24, 29 and 32
  [
    'add a mocha and a frappe',
    `${instead('frappe')} Do you want to go on without it?`,
    ['Add to Order: mocha'],
  ],
  [
    'add honey and sugar',
    `${instead('sugar')} Do you want to go on without it?`,
    ['Add Extra: honey'],
  ],
  ['make it oat milk', `${unchanged} Do you want to do this now?`, ['Add Extra: oat milk']],
  [
    'confirm, but without the croissant',
    `${instead('croissant')} Do you want to do this now?`,
    ['Confirm'],
  ],
  [
    'make it small, but no honey',
    `${instead('honey')} Do you want to do this now?`,
    ['Change Size: small'],
  ],
  ["don't place the order yet", `${unchanged} Do you want to do this now?`, ['Confirm']],
  ['should I confirm this?', `${unchanged} Do you want to do this now?`, ['Confirm']],
  [
    'and a second order, a mocha',
    `${instead('second')} Do you want to do this now?`,
    ['Add to Order: mocha'],
  ],
  [
    'make it extra large',
    `${instead('extra')} Do you want to do this now?`,
    ['Change Size: large'],
  ],
  [
    'I want to place an order',
    'Place Order is already open. Do you want to start another one?',
    ['Start Another'],
  ],
  [
    'start a new order',
    'Place Order is already open. Do you want to start another one?',
    ['Start Another'],
  ],
  ['a mocha instead', `${unchanged} Do you want to do this now?`, ['Add to Order: mocha']],
  ["don't add a mocha", `${unchanged} Do you want to do this now?`, ['Add to Order: mocha']],
])('"%s" is asked about, and changes nothing', async (text, message, labels) => {
  const shop = await talk(text)
  expect(shop.clarification?.message).toBe(message)
  expect(shop.clarification?.options?.map(({ label }) => label)).toEqual(labels)
  expect(shop.others).toEqual([])
  expect(shop.order.revision).toBe(1)
  expect(feedOf(shop)).toEqual([shop.instanceId, 'user', 'assistant'])
})

/** Opens an order for one drink as it comes, says something, and returns what became of it */
async function sayAtOrderOf(item: string, text: string) {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('order.place', { lines: [{ item }] })
  await say(shop, text)
  const { clarification, errors } = shop.client.getState()
  return {
    ...shop,
    instanceId,
    clarification,
    errors,
    linesNow: () => shop.get(instanceId)?.context['lines'],
  }
}

test.each<[string, string, string]>([
  [
    'A large latte, two croissants and a frappe',
    'Add to Order: large latte and 2 croissant',
    'add to order large latte and 2 croissant',
  ],
  ['Two croissants and a frappe', 'Add to Order: 2 croissant', 'add to order 2 croissant'],
])('"%s" offers only what an order without a latte takes', async (text, label, answer) => {
  const { clarification, errors, linesNow } = await sayAtOrderOf('cappuccino', text)
  expect(clarification).toEqual({
    message: `${instead('frappe')} Do you want to do this now?`,
    options: [{ label, text: answer }],
  })
  expect(errors).toEqual({})
  expect(linesNow()).toMatchObject([line('cappuccino', 'medium')])
})

test('"make the latte large" changes an order with a latte at once', async () => {
  const { clarification, linesNow } = await sayAtOrderOf('latte', 'make the latte large')
  expect(clarification).toBeUndefined()
  expect(linesNow()).toMatchObject([latte])
})

test.each([
  ['make the latte large', 'Add to Order: large latte', line('latte', 'large')],
  ['add honey to the latte', 'Add to Order: honey latte', line('latte', 'medium', 1, 'honey')],
])('"%s" offers a latte to an order without one', async (text, label, added) => {
  const shop = await sayAtOrderOf('cappuccino', text)
  expect(shop.errors).toEqual({})
  expect(shop.clarification).toEqual({
    message: `${unchanged} Do you want to do this now?`,
    options: [{ label, text: expect.any(String) }],
  })
  expect(shop.linesNow()).toHaveLength(1)
  await say(shop, shop.clarification!.options![0]!.text!)
  expect(shop.linesNow()).toMatchObject([line('cappuccino', 'medium'), added])
})

const notPossible =
  'That is not possible in Place Order as it is now, so I have not changed anything.'

test.each([
  ['cappuccino', 'remove the latte'],
  ['cappuccino', 'take the latte off'],
  ['cappuccino', 'I want to take away the latte'],
  ['cappuccino', "don't remove the latte"],
  ['cappuccino', 'remove honey from the latte'],
  ['croissant', 'make it large'],
  ['croissant', 'add honey'],
  ['croissant', 'oat milk'],
])('an order for a %s: "%s" is not possible, and nothing else is offered', async (item, text) => {
  const { said, clarification, errors, linesNow } = await sayAtOrderOf(item, text)
  expect(said()).toEqual([notPossible])
  expect(clarification).toBeUndefined()
  expect(errors).toEqual({})
  expect(linesNow()).toMatchObject([{ itemId: item, extras: [] }])
})

test('"remove the latte" is about the order without one, although the menu came after it', async () => {
  const shop = await sayAtOrderOf('cappuccino', 'show me the menu')
  await say(shop, 'remove the latte')
  expect(shop.said()).toEqual([notPossible])
  expect(shop.client.getState().clarification).toBeUndefined()
})

test('"a latte to take away" takes nothing out of the order', async () => {
  const { clarification, linesNow } = await sayAtOrderOf('latte', 'a latte to take away')
  expect(linesNow()).toMatchObject([line('latte', 'medium')])
  expect(clarification).toEqual({
    message: `${instead('take away')} Do you want to do this now?`,
    options: [{ label: 'Add to Order: latte', text: 'add to order latte' }],
  })
})

test.each(['start a new order', 'order again'])(
  'the answer to "%s" names nothing that it leaves out',
  async (text) => {
    const { clarification } = await talk(text)
    expect(clarification?.options?.[0]?.description).toBe('Place Order')
  },
)

test('the answer to a question about the open order does what it says', async () => {
  const { client, clarification, get, instanceId } = await talk('make it oat milk')
  await client.prompt(clarification!.options![0]!.text!)
  expect(get(instanceId)?.context['lines']).toMatchObject([line('latte', 'large', 1, 'oat-milk')])
})

// Messages 25 and 27
test.each([
  [
    'add honey to the croissant',
    'Extras go into drinks, so a Butter Croissant comes without honey.',
  ],
  ['make it 12', 'The quantity can be at most 10.'],
])('"%s" is refused with the reason', async (text, reason) => {
  const { order, said } = await talk('add a croissant', text)
  expect(said()).toEqual([reason])
  expect(order.context['lines']).toMatchObject([latte, line('croissant', 'regular')])
})

test('"add croissant honey" is told why not, whichever way it was meant', async () => {
  const { said, linesNow } = await sayAtOrderOf('cappuccino', 'add croissant honey')
  expect(said()).toEqual(['Extras go into drinks, so a Butter Croissant comes without honey.'])
  expect(linesNow()).toHaveLength(1)
})

// Message 31
test('"never mind, a mocha with cinnamon" asks first, and the answer takes the place of the order', async () => {
  const { client, clarification, order, others, instanceId } = await talk(
    'never mind, a mocha with cinnamon',
  )
  expect(order.state).toBe('reviewing')
  expect(others).toEqual([])
  expect(clarification?.message).toBe(
    'I do not know what to do with "cinnamon". Do you want to go on without it?',
  )
  const [answer] = clarification!.options!
  expect(answer).toMatchObject({ label: 'Go On Without It', replaces: instanceId })
  const { replaces } = answer!
  await client.invoke(answer!.intentId!, answer!.entities, { replaces })
  expect(client.getState().flows).toMatchObject([
    { intentId: 'order.place', context: { lines: [line('mocha', 'medium')] } },
  ])
})

// Message 33. Neither changes before the answer, and the answer changes the latest one
test('"make the first one large" with two orders open changes neither before the answer', async () => {
  const shop = openCoffeeShop()
  const first = await shop.open('order.place', { lines: [{ item: 'latte' }] })
  const second = await shop.open('order.place', { lines: [{ item: 'mocha' }] })
  await say(shop, 'make the first one large')
  expect(shop.get(first.instanceId)?.revision).toBe(1)
  expect(shop.get(second.instanceId)?.revision).toBe(1)
  const [answer] = shop.client.getState().clarification!.options!
  expect(answer).toMatchObject({ label: 'Change Size: large', description: 'Without "first one"' })
  await say(shop, answer!.text!)
  expect(shop.get(first.instanceId)?.revision).toBe(1)
  expect(shop.get(second.instanceId)?.context['lines']).toMatchObject([line('mocha', 'large')])
})

// Message 34
test('"select a cappuccino with cinnamon" selects nothing in the menu', async () => {
  const shop = openCoffeeShop()
  await shop.open('menu.browse')
  await say(shop, 'select a cappuccino with cinnamon')
  expect(shop.flow('menu.browse').state).toBe('browsing')
  expect(shop.client.getState().clarification).toMatchObject({
    message:
      'I do not know what to do with "cinnamon", so I have not changed anything in Menu. Do you want to go on without it?',
    options: [{ label: 'Select Item: cappuccino' }],
  })
})

// Message 36
test('"no, just plain" after a question starts afresh', async () => {
  const shop = openCoffeeShop()
  await say(shop, 'a cappuccino with cinnamon', 'no, just plain')
  expect(shop.client.getState()).toMatchObject({ flows: [] })
  expect(shop.said().at(-1)).toBe(notSure)
})

// Message 30
test('the menu opens at the end, and the order stays where it is', async () => {
  const shop = await talk('show me the menu')
  const { instanceId } = shop.flow('menu.browse')
  expect(feedOf(shop)).toEqual([shop.instanceId, 'user', instanceId])
  expect(shop.order).toMatchObject({ state: 'reviewing', revision: 1 })
})

test('what is said after looking at the menu is still about the order', async () => {
  const larger = await talk('make it small', 'show me the menu', 'make it large', 'and a mocha')
  expect(larger.others).toEqual([])
  expect(larger.order.context['lines']).toMatchObject([latte, line('mocha', 'medium')])
  const { order } = await talk('show me the menu', 'confirm')
  expect(order.state).toBe('confirmed')
})

test('a "yes" is not taken for an order that something else has come after', async () => {
  const { order } = await talk('show me the menu', 'yes')
  expect(order.state).toBe('reviewing')
})

test('a customer who has not seen the order as it is now cannot place it in words', async () => {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('order.place', { lines: [{ item: 'latte' }] })
  // Both are written before the first one is answered
  await Promise.all([shop.client.prompt('make it large'), shop.client.prompt('yes, place it')])
  expect(shop.get(instanceId)?.state).toBe('reviewing')
  expect(shop.said().at(-1)).toMatch(/^Please look at Place Order/)
  await say(shop, 'yes, place it')
  expect(shop.get(instanceId)?.state).toBe('confirmed')
})

describe('in the menu that an order opened', () => {
  test.each<[string[], Line]>([
    [['a croissant', 'yes'], line('croissant', 'regular')],
    [['a small cappuccino', 'make it two', 'ok'], line('cappuccino', 'small', 2)],
    [['a mocha', 'make it large', 'confirm'], line('mocha', 'large')],
    [['a mocha', 'go back', 'tea', 'a chai', 'yes'], line('chai', 'medium')],
    [['a mocha', 'a chai', 'yes'], line('chai', 'medium')],
    [['a mocha with honey', 'yes'], line('mocha', 'medium', 1, 'honey')],
    [['a mocha', 'add oat milk', 'yes'], line('mocha', 'medium', 1, 'oat-milk')],
  ])('%j adds an item to that order', async (texts, added) => {
    const { order, others } = await talk('add an item', ...texts)
    expect(others).toEqual([])
    expect(order.state).toBe('reviewing')
    expect(order.context['lines']).toMatchObject([latte, added])
  })

  test('nothing is added until the customer agrees to the item', async () => {
    const { order } = await talk('add an item', 'a croissant')
    expect(order).toMatchObject({ state: 'choosingItem', context: { lines: [latte] } })
  })
})

/** Chooses a cappuccino in the menu by itself, and says the rest */
async function sayAtItem(...texts: string[]) {
  const shop = openCoffeeShop()
  const { instanceId } = await shop.open('menu.browse')
  await shop.send(instanceId, { type: 'SELECT_ITEM', itemId: 'cappuccino' })
  await say(shop, ...texts)
  return { ...shop, menu: shop.get(instanceId) }
}

describe('at an item of the menu by itself', () => {
  test.each(['two of them', 'two please', 'make it two', '2'])('"%s" is about it', async (text) => {
    const shop = await sayAtItem(text)
    expect(flowsOf(shop, 'order.place')).toEqual([])
    expect(shop.menu?.context).toMatchObject({ choice: { itemId: 'cappuccino', quantity: 2 } })
  })

  test('"go back" leaves it', async () => {
    const { menu } = await sayAtItem('go back')
    expect(menu).toMatchObject({ status: 'active', state: 'browsing' })
  })

  test('"close the menu" closes it', async () => {
    const { menu } = await sayAtItem('close the menu')
    expect(menu).toBeUndefined()
  })

  test.each(['one more', 'add one more', 'another one'])(
    '"%s" is not understood without the name of an item, and does nothing',
    async (text) => {
      const shop = await sayAtItem(text)
      expect(shop.client.getState().flows).toHaveLength(1)
      expect(shop.menu?.context).toMatchObject({ choice: { quantity: 1 } })
      expect(shop.said()).toEqual([notSure])
    },
  )
})

test('an item that was chosen in the menu by itself is changed and taken in words', async () => {
  const { menu } = await sayAtItem('make it large', 'order it')
  expect(menu).toMatchObject({
    status: 'done',
    followUp: { entities: { lines: [{ item: 'cappuccino', size: 'large', quantity: 1 }] } },
  })
})

/** Places orders for a latte, the last one being the latest */
async function openPlaced(count = 1) {
  const shop = openCoffeeShop()
  for (let placed = 0; placed < count; placed += 1) {
    // oxlint-disable-next-line no-await-in-loop
    const { instanceId } = await shop.open('order.place', { lines: [{ item: 'latte' }] })
    // oxlint-disable-next-line no-await-in-loop
    await shop.send(instanceId, 'CONFIRM')
  }
  return shop
}

describe('after an order was placed', () => {
  // Message 39
  test('"a mocha" opens another one, and the receipt stays', async () => {
    const shop = await openPlaced()
    await say(shop, 'a mocha')
    expect(flowsOf(shop, 'order.place')).toMatchObject([
      { state: 'confirmed' },
      { state: 'reviewing', context: { lines: [line('mocha', 'medium')] } },
    ])
  })

  // Message 40
  test('"make it large" is asked about', async () => {
    const shop = await openPlaced()
    await say(shop, 'make it large')
    expect(shop.client.getState()).toMatchObject({
      flows: [{ state: 'confirmed' }],
      clarification: {
        message: 'I do not know what to do with "large". Is one of these what you want?',
      },
    })
  })

  // Message 41
  test('"where is my order?" opens the tracker, and an open order stays open', async () => {
    const shop = await openPlaced()
    await shop.open('order.place', { lines: [{ item: 'mocha' }] })
    await say(shop, 'where is my order?')
    const { flows } = shop.client.getState()
    expect(flows).toMatchObject([
      { state: 'confirmed' },
      { state: 'reviewing' },
      { intentId: 'order.track', props: { order: { id: '1001' } } },
    ])
    expect(feedOf(shop)).toEqual([
      flows[0]!.instanceId,
      flows[1]!.instanceId,
      'user',
      flows[2]!.instanceId,
    ])
  })

  // Messages 19 and 42
  test.each([
    ['cancel order 1001', '1001', 'order.cancel'],
    ['track order 1002', '1002', 'order.track'],
  ])('"%s" is asked about, and does nothing', async (text, number, intentId) => {
    const shop = await openPlaced(2)
    await say(shop, text)
    const { flows, clarification } = shop.client.getState()
    expect(flows).toHaveLength(2)
    expect(clarification?.message).toBe(
      `I do not know what to do with "${number}". Is one of these what you want?`,
    )
    expect(clarification?.options?.[0]).toMatchObject({ intentId })
    expect(shop.shop.findOrder('alex', '1001')?.status).toBe('received')
  })

  test('somebody else at the same server sees nothing of it', async () => {
    const sam = openPage(await openPlaced(), { customerId: 'sam' })
    await say(sam, 'Where is my order?')
    expect(sam.said()[0]).toBe('You have not ordered anything yet.')
    expect(sam.client.getState()).toMatchObject({
      flows: [],
      clarification: { options: [{ intentId: 'order.place', label: 'Place Order' }] },
    })
  })
})

async function openTracked() {
  const shop = await openPlaced()
  await say(shop, 'Where is my order?')
  return shop
}

describe('while an order is tracked', () => {
  test('"cancel my order" asks about it', async () => {
    const shop = await openTracked()
    await say(shop, 'Cancel my order')
    expect(shop.flow('order.track').state).toBe('cancelling')
    expect(shop.flow('order.cancel').state).toBe('confirming')
    await say(shop, 'yes')
    expect(shop.flow('order.track')).toMatchObject({
      state: 'finished',
      context: { status: 'cancelled' },
    })
  })

  test('so does "cancel my order" when the menu was opened since', async () => {
    const shop = await openTracked()
    await say(shop, 'Show me the menu', 'Cancel my order')
    expect(shop.flow('order.track').state).toBe('cancelling')
  })

  test.each(['no', 'never mind', 'stop', 'close this', 'nope', 'quit'])(
    '"%s" does not touch it',
    async (text) => {
      const shop = await openTracked()
      const { flows } = shop.client.getState()
      await say(shop, text)
      expect(shop.client.getState()).toMatchObject({ errors: {} })
      expect(shop.client.getState().flows).toEqual(flows)
    },
  )

  // Message 44
  test('"track my order" shows it in place of the one that was there, at the end', async () => {
    const shop = await openTracked()
    const before = shop.flow('order.track')
    await say(shop, 'track my order')
    expect(flowsOf(shop, 'order.track')).toHaveLength(1)
    const { instanceId } = shop.flow('order.track')
    expect(instanceId).not.toBe(before.instanceId)
    expect(feedOf(shop).at(-1)).toBe(instanceId)
  })
})
