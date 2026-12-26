import type { FlowOutput } from '@intentflow/server'
import { describe, expect, test } from 'vitest'
import { MAXIMUM_QUANTITY } from '../shop/order.ts'
import { suggestions } from '../web/suggestions.ts'
import { errorsIn, lastSnapshot, openCoffeeShop, snapshots } from './testing.ts'

function selectionIn(outputs: FlowOutput[]) {
  const selection = outputs.find((output) => output.type === 'selection')
  return selection && { intentId: selection.intentId, entities: selection.entities }
}

test.each([
  ['Show Me the Menu', 'menu.browse', {}],
  ['Order a Large Latte', 'order.place', { lines: [{ item: 'latte', size: 'large' }] }],
  ['Where Is My Order?', 'order.track', {}],
  ['Cancel My Order', 'order.cancel', {}],
])('the suggestion "%s" opens %s', async (suggestion, intentId, entities) => {
  expect(suggestions).toContain(suggestion)
  const { prompt } = openCoffeeShop()
  expect(selectionIn(await prompt(suggestion))).toEqual({ intentId, entities })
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
  const { prompt } = openCoffeeShop()
  expect(selectionIn(await prompt(text))).toEqual({ intentId, entities })
})

test('something else gets an answer in words', async () => {
  const { prompt } = openCoffeeShop()
  const outputs = await prompt('Tell me a joke about giraffes')
  expect(outputs).toContainEqual({
    type: 'text',
    text: expect.stringContaining('I can help with: Menu, Place Order, Track Order, Cancel Order'),
  })
})

test('every declared example leads to its own Flow', async () => {
  const { flows } = openCoffeeShop()
  const examples = flows.registry
    .toToolDefinitions({ session: openCoffeeShop().alex })
    .flatMap(({ intentId, examples: requests }) => requests.map((text) => ({ text, intentId })))
  const found = await Promise.all(
    examples.map(async ({ text }) => {
      const shop = openCoffeeShop()
      const outputs = await shop.prompt(text)
      return { text, intentId: selectionIn(outputs)?.intentId }
    }),
  )
  expect(found).toEqual(examples)
})

interface Line {
  itemId: string
  size: string
  quantity: number
}
const line = (itemId: string, size: string, quantity = 1): Line => ({ itemId, size, quantity })
const latte = line('latte', 'large')

/** Opens an order for a large latte, says the rest, and returns the orders that are there then */
async function talk(...prompts: string[]) {
  const shop = openCoffeeShop()
  const { instanceId } = lastSnapshot(await shop.prompt('Order a large latte'))
  const outputs = []
  // Each message is about what the one before it left
  // oxlint-disable-next-line no-await-in-loop
  for (const text of prompts) outputs.push(...(await shop.prompt(text)))
  const order = await shop.flows.get({ instanceId, session: shop.alex, threadId: shop.threadId })
  const others = snapshots(outputs, 'order.place').filter(
    (other) => other.instanceId !== instanceId,
  )
  return { ...shop, outputs, order, others }
}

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
  ['can I get two small mochas too?', [latte, line('mocha', 'small', 2)]],
  ['a chai and a croissant', [latte, line('chai', 'medium'), line('croissant', 'regular')]],
  ['another latte', [line('latte', 'large', 2)]],
  ['Order a Large Latte', [line('latte', 'large', 2)]],
  ['add a small latte', [latte, line('latte', 'small')]],
  ['remove the latte', []],
  ['take the latte off', []],
])('"%s" changes the open order', async (text, lines) => {
  const { order, others } = await talk(text)
  expect(others).toEqual([])
  expect(order.context['lines']).toMatchObject(lines)
  expect(order.context['lines']).toHaveLength(lines.length)
  expect(order.state).toBe('reviewing')
})

test.each(['yes, place it', 'place order', 'order it', 'confirm'])(
  '"%s" places the open order',
  async (text) => {
    const { order, others } = await talk(text)
    expect(order.state).toBe('confirmed')
    expect(others).toEqual([])
  },
)

test.each([
  'make it extra large',
  'I want to place an order',
  'a mocha instead',
  "don't add a mocha",
])('"%s" is asked about, and changes nothing', async (text) => {
  const { order, others, outputs } = await talk(text)
  expect(outputs).toContainEqual(expect.objectContaining({ type: 'clarify' }))
  expect(others).toEqual([])
  expect(order.revision).toBe(1)
})

test('more than the shop makes is refused with the limit', async () => {
  const { order, outputs } = await talk('make it 12')
  expect(outputs).toContainEqual({
    type: 'clarify',
    clarify: { message: 'The quantity can be at most 10.', field: 'quantity' },
  })
  expect(order.revision).toBe(1)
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

describe('in the menu that an order opened', () => {
  test.each<[string[], Line]>([
    [['a croissant', 'yes'], line('croissant', 'regular')],
    [['a small cappuccino', 'make it two', 'ok'], line('cappuccino', 'small', 2)],
    [['a mocha', 'make it large', 'confirm'], line('mocha', 'large')],
    [['a mocha', 'go back', 'tea', 'a chai', 'yes'], line('chai', 'medium')],
    [['a mocha', 'a chai', 'yes'], line('chai', 'medium')],
  ])('%j adds an item to that order', async (prompts, added) => {
    const { order, others } = await talk('add an item', ...prompts)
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
async function sayAtItem(...prompts: string[]) {
  const { prompt, send } = openCoffeeShop()
  const { instanceId } = lastSnapshot(await prompt('show me the menu'))
  await send(instanceId, { type: 'SELECT_ITEM', itemId: 'cappuccino' })
  const outputs = []
  // oxlint-disable-next-line no-await-in-loop
  for (const text of prompts) outputs.push(...(await prompt(text)))
  return outputs
}

describe('at an item of the menu by itself', () => {
  test.each(['two of them', 'two please', 'make it two', '2'])('"%s" is about it', async (text) => {
    const outputs = await sayAtItem(text)
    expect(snapshots(outputs, 'order.place')).toEqual([])
    expect(lastSnapshot(outputs, 'menu.browse').context).toMatchObject({
      choice: { itemId: 'cappuccino', quantity: 2 },
    })
  })

  test.each([
    ['go back', { status: 'active', state: 'browsing' }],
    ['close the menu', { status: 'dismissed' }],
  ])('"%s" leaves it', async (text, menu) => {
    expect(lastSnapshot(await sayAtItem(text), 'menu.browse')).toMatchObject(menu)
  })

  test.each(['one more', 'add one more', 'another one'])(
    '"%s" is not understood without the name of an item, and does nothing',
    async (text) => {
      const outputs = await sayAtItem(text)
      expect(snapshots(outputs)).toEqual([])
      expect(outputs).toContainEqual({
        type: 'text',
        text: expect.stringMatching(/^I am not sure/),
      })
    },
  )
})

test('an item that was chosen in the menu by itself is changed and taken in words', async () => {
  const { prompt, send } = openCoffeeShop()
  const { instanceId } = lastSnapshot(await prompt('show me the menu'))
  await send(instanceId, { type: 'SELECT_ITEM', itemId: 'cappuccino' })
  await prompt('make it large')
  expect(lastSnapshot(await prompt('order it'), 'menu.browse')).toMatchObject({
    status: 'done',
    followUp: { entities: { lines: [{ item: 'cappuccino', size: 'large', quantity: 1 }] } },
  })
})

describe('what an order leaves out is told', () => {
  test.each([
    ['can I get two flat whites', [], 'two flat whites'],
    ['order a cappucino', [], 'cappucino'],
    ['a large latte and a frappe', [latte], 'frappe'],
    ['a large latte with oat milk', [latte], 'oat milk'],
  ])('"%s"', async (text, lines, leftOut) => {
    const { prompt } = openCoffeeShop()
    const order = lastSnapshot(await prompt(text), 'order.place')
    expect(order.context['lines']).toMatchObject(lines)
    expect(order.context['notice']).toBe(`I could not find “${leftOut}” on the menu.`)
  })

  test.each(['I want 12 lattes', 'a dozen lattes', 'eleven lattes'])('"%s"', async (text) => {
    const { prompt } = openCoffeeShop()
    expect(lastSnapshot(await prompt(text)).context).toMatchObject({
      lines: [{ itemId: 'latte', quantity: MAXIMUM_QUANTITY }],
      notice: 'We make at most 10 of one item at a time.',
    })
  })

  test.each([
    'give me a medium masala chai',
    'a blueberry muffin please',
    'I want to buy a latte',
    'another latte please',
    'good morning, a latte please',
    'add a mocha',
    'Add a large cappuccino',
  ])('not when nothing is: "%s"', async (text) => {
    const { prompt } = openCoffeeShop()
    expect(lastSnapshot(await prompt(text), 'order.place').context).toMatchObject({
      lines: [{ quantity: 1 }],
      notice: null,
    })
  })

  test('not for "add" after an order that was placed', async () => {
    const { prompt } = openCoffeeShop()
    await prompt('Order a latte')
    await prompt('confirm')
    expect(lastSnapshot(await prompt('add a mocha'), 'order.place').context).toMatchObject({
      lines: [line('mocha', 'medium')],
      notice: null,
    })
  })

  test('also when it is added to an order', async () => {
    const { order } = await talk('add a mocha and a frappe')
    expect(order.context).toMatchObject({
      lines: [latte, line('mocha', 'medium')],
      notice: 'I could not find “frappe” on the menu.',
    })
  })
})

async function openTracked() {
  const shop = openCoffeeShop()
  for (const text of ['Order a latte', 'confirm', 'Where is my order?']) {
    // oxlint-disable-next-line no-await-in-loop
    await shop.prompt(text)
  }
  return shop
}

describe('while an order is tracked', () => {
  test('"cancel my order" asks about it', async () => {
    const { prompt } = await openTracked()
    const outputs = await prompt('Cancel my order')
    expect(lastSnapshot(outputs, 'order.track').state).toBe('cancelling')
    expect(lastSnapshot(outputs, 'order.cancel').state).toBe('confirming')
    expect(lastSnapshot(await prompt('yes'), 'order.track')).toMatchObject({
      state: 'finished',
      context: { status: 'cancelled' },
    })
  })

  test('so does "cancel my order" when the menu was opened since', async () => {
    const { prompt } = await openTracked()
    await prompt('Show me the menu')
    expect(lastSnapshot(await prompt('Cancel my order'), 'order.track').state).toBe('cancelling')
  })

  test.each(['no', 'never mind', 'stop', 'close this', 'nope', 'quit'])(
    '"%s" does not touch it',
    async (text) => {
      const { prompt } = await openTracked()
      const outputs = await prompt(text)
      expect(snapshots(outputs)).toEqual([])
      expect(errorsIn(outputs)).toEqual([])
    },
  )

  test('asking again shows it in place of the one that was there', async () => {
    const { prompt } = await openTracked()
    const outputs = await prompt('Where is my order?')
    expect(snapshots(outputs, 'order.track')).toMatchObject([
      { status: 'dismissed', dismissReason: 'replaced' },
      { status: 'active', revision: 1 },
    ])
  })
})
