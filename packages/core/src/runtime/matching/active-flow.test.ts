import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import { toToolInputSchema } from '../../index.ts'
import {
  embeddingMatcher,
  hybridMatcher,
  keywordMatcher,
  type ActiveFlow,
  type IntentMatcher,
  type MatchInput,
  type MatchResult,
  type ToolDefinition,
} from '../../runtime.ts'
import { cafeOrder, inCafe } from '../testing/cafe.ts'
import { createShopRegistry, customer } from '../testing/registry.ts'
import { requestAfterDismissal } from './active-flow.ts'
import { readRequest } from './entities.ts'

const { registry } = createShopRegistry()

const order: ActiveFlow = {
  instanceId: 'one',
  intentId: 'order.place',
  title: 'Place Order',
  state: 'review',
  props: { paymentMethods: [{ id: 'pm_1', label: 'Visa' }] },
  context: { paymentId: 'pm_1' },
  dismissable: true,
  events: [{ type: 'ADD_ITEM' }, { type: 'CONFIRM' }, { type: 'CANCEL' }],
}

const input = (text: string, activeFlow: ActiveFlow = order): MatchInput => ({
  text,
  messages: [],
  tools: registry.toToolDefinitions({ session: customer, activeFlow: activeFlow.intentId }),
  activeFlow,
})

/** Messages that name what the open order can do, and do not ask for it */
const unsure = [
  "don't confirm",
  'don’t confirm!',
  'dont confirm',
  'do not confirm the order',
  'I do not want to confirm yet',
  'never confirm that',
  'what happens if I confirm?',
  'what happens if I confirm',
  'wait, how much is it before I confirm?',
  'how do I confirm',
  'can I confirm',
  'so should I confirm',
  'is that right',
  'confirm?',
  'yes?',
  "don't place the order",
  "I don't want to place the order",
  'do not go ahead until I confirm',
  "please don't cancel",
  'what if I cancel',
  'confirm the lattes for my brother',
  'without cancelling, confirm',
  'do you want me to confirm',
  'confirm or cancel',
  'no, go ahead',
]

describe('a message that only mentions an action of the open Flow', () => {
  test.each(unsure)('"%s" is a question back', async (text) => {
    const result = await keywordMatcher().match(input(text))
    // The gate asks about an action that leaves something out
    const leavesOut = result.type === 'event' && result.unmatched?.length
    expect(leavesOut ? 'clarify' : result.type).toBe('clarify')
  })

  test('offers the action, and taking the offer does it', async () => {
    const matcher = keywordMatcher()
    const asked = await matcher.match(input("don't confirm"))
    expect(asked).toEqual({
      type: 'clarify',
      clarify: {
        message: 'I have not changed anything in Place Order. Do you want to do this now?',
        options: [{ label: 'Confirm', text: 'confirm' }],
      },
    })
    expect(await matcher.match(input('confirm'))).toMatchObject({ event: { type: 'CONFIRM' } })
  })

  test.each(['REFRESH_LIST', 'submitOrder', 'KEEP_ITEMS', 'DO_NOT_CONTACT', 'CLOSE'])(
    'the offer of %s names just that event',
    async (type) => {
      const activeFlow = { ...order, events: [{ type: 'CONFIRM' }, { type }] }
      const name = type.replaceAll('_', ' ').replace('submitOrder', 'submit order').toLowerCase()
      const asked = await keywordMatcher().match(input(`what if I ${name}?`, activeFlow))
      if (asked.type !== 'clarify') throw new Error(`Got ${JSON.stringify(asked)}`)
      const [option] = asked.clarify.options ?? []
      expect(await keywordMatcher().match(input(option!.text!, activeFlow))).toMatchObject({
        type: 'event',
        event: { type },
      })
    },
  )

  test('a request for another Flow is still followed', async () => {
    expect(await keywordMatcher().match(input('show me the menu before I confirm'))).toMatchObject({
      type: 'candidates',
      candidates: [{ intentId: 'menu.browse' }],
    })
  })

  test('closing is not guessed either', async () => {
    const activeFlow = { ...order, events: [{ type: 'CONFIRM' }] }
    expect(await keywordMatcher().match(input("don't close it", activeFlow))).toMatchObject({
      type: 'clarify',
      clarify: { options: [{ label: 'Close', text: 'close' }] },
    })
  })

  test('in a Flow about cancelling, "don\'t cancel" cancels nothing', async () => {
    const activeFlow = {
      ...order,
      intentId: 'order.cancel',
      title: 'Cancel Order',
      events: [{ type: 'CONFIRM' }, { type: 'KEEP_ORDER' }],
    }
    const match = (text: string) => keywordMatcher().match(input(text, activeFlow))
    expect((await match("don't cancel it")).type).toBe('clarify')
    expect((await match('do not cancel my order')).type).toBe('clarify')
    expect(await match('stop, do not cancel')).not.toMatchObject({ event: { type: 'CONFIRM' } })
    expect(await match('confirm the cancel')).toMatchObject({ event: { type: 'CONFIRM' } })
    expect(await match('never mind the cancel')).toMatchObject({ event: { type: 'KEEP_ORDER' } })
  })
})

describe('one step of a Flow that has a way back', () => {
  const step: ActiveFlow = {
    ...order,
    intentId: 'shop.browse',
    title: 'Shop',
    events: [
      {
        type: 'CHANGE_AMOUNT',
        inputSchema: toToolInputSchema(z.object({ amount: z.int().max(9) })),
      },
      { type: 'GO_TO_CART' },
      { type: 'BACK_TO_LIST' },
    ],
  }
  const match = (text: string, activeFlow = step) => keywordMatcher().match(input(text, activeFlow))

  test.each(['go back', 'never mind', 'no'])('"%s" goes back', async (text) => {
    expect(await match(text)).toMatchObject({ event: { type: 'BACK_TO_LIST' } })
  })

  test.each(['close', 'close it', 'close the shop', 'exit'])(
    '"%s" closes the Flow',
    async (text) => {
      expect(await match(text)).toMatchObject({ type: 'dismiss' })
    },
  )

  test('closing goes back where the Flow cannot be closed', async () => {
    expect(await match('close', { ...step, dismissable: false })).toMatchObject({
      event: { type: 'BACK_TO_LIST' },
    })
  })

  test('a number is for the Flow that takes one, not for an intent with a number in its examples', async () => {
    const [tool] = input('').tools
    const tools = [{ ...tool!, examples: ['I would like two lattes'] }]
    const result = await keywordMatcher().match({ ...input('two of them', step), tools })
    expect(result).toMatchObject({ event: { type: 'CHANGE_AMOUNT', amount: 2 } })
    expect(await keywordMatcher().match({ ...input('two of them'), tools })).toEqual({
      type: 'candidates',
      candidates: [],
    })
  })

  test.each(['one more', 'add one more'])(
    '"%s" sets nothing to one, and asks for no Flow',
    async (text) => {
      const [tool] = input('').tools
      const tools = [{ ...tool!, examples: ['I do not want my coffee any more'] }]
      expect(await keywordMatcher().match({ ...input(text, step), tools })).toEqual({
        type: 'candidates',
        candidates: [],
      })
    },
  )
})

test.each([
  'can you confirm the order',
  'could you place the order please',
  'please do it',
  'ok go ahead and confirm',
  'that is right, place the order',
  "yes, that's correct",
])('"%s" is a request', async (text) => {
  expect(await keywordMatcher().match(input(text))).toMatchObject({
    type: 'event',
    event: { type: 'CONFIRM' },
  })
})

test('"cancel" closes a Flow that refuses its own event for it', async () => {
  const activeFlow: ActiveFlow = { ...order, refusalOf: () => 'INVALID_TRANSITION' }
  expect(await keywordMatcher().match(input('cancel', activeFlow))).toEqual({
    type: 'dismiss',
    confidence: 1,
  })
})

test('"no, no, no" is one answer', async () => {
  expect(await keywordMatcher().match(input('no, no, no'))).toMatchObject({
    event: { type: 'CANCEL' },
  })
})

describe('hybridMatcher', () => {
  const slowAnswer: MatchResult = { type: 'reply', text: 'slow' }
  const slow: IntentMatcher = { match: async () => slowAnswer }

  test.each(unsure)('asks the slow matcher about "%s"', async (text) => {
    expect(await hybridMatcher({ fast: keywordMatcher(), slow }).match(input(text))).toBe(
      slowAnswer,
    )
  })

  test('keeps an action the fast matcher is sure about', async () => {
    const matcher = hybridMatcher({ fast: keywordMatcher(), slow })
    expect(await matcher.match(input('yes, confirm'))).toMatchObject({ event: { type: 'CONFIRM' } })
    const guess = (confidence?: number) =>
      hybridMatcher({
        fast: { match: async () => ({ type: 'event', event: { type: 'CONFIRM' }, confidence }) },
        slow,
      }).match(input('x'))
    expect(await guess(0.7)).toBe(slowAnswer)
    expect((await guess(0.95)).type).toBe('event')
    expect((await guess()).type).toBe('event')
  })
})

test('embeddingMatcher looks for other Flows in what else was said', async () => {
  const embedded: string[][] = []
  const matcher = embeddingMatcher({
    async embed(texts) {
      embedded.push(texts)
      return texts.map((text) => [/menu/.test(text) ? 1 : 0, 1])
    },
  })
  expect((await matcher.match(input('do not place the order'))).type).toBe('clarify')
  expect(embedded).toEqual([])
  expect(await matcher.match(input('show me the menu before I confirm'))).toMatchObject({
    type: 'candidates',
    candidates: [{ intentId: 'menu.browse' }, {}, {}, {}],
  })
  expect(embedded[0]?.[0]).toBe('menu')
})

describe('requestAfterDismissal', () => {
  test.each([
    ['never mind, show me the menu', 'show me the menu'],
    ['Oh, never mind... track it', 'track it'],
    ['oh nevermind show the menu', 'show the menu'],
    ['  forget that; the menu', 'the menu'],
    ['never mind', undefined],
    ['never minded', undefined],
    ['ohnever mind the menu', undefined],
    // The open Flow itself is what is given up here
    ['cancel that order', undefined],
  ])('"%s"', (text, request) => {
    expect(requestAfterDismissal(text, order)).toBe(request)
  })

  test('takes linear time', () => {
    const started = performance.now()
    for (const filling of [' ', ', ', '\n']) {
      requestAfterDismissal(`oh${filling.repeat(100_000)}x`, order)
      requestAfterDismissal(`${filling.repeat(100_000)}x`, order)
      requestAfterDismissal(`never mind${filling.repeat(100_000)}`, order)
    }
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

describe('lists of objects', () => {
  const cart = z.object({
    lines: z
      .array(
        z.object({
          quantity: z.int().min(1).max(9).optional(),
          size: z.enum(['small', 'large']).optional(),
          item: z.enum(['latte', 'mocha', 'bagel']),
        }),
      )
      .optional(),
  })
  const tool: ToolDefinition = {
    name: 'cart_fill',
    intentId: 'cart.fill',
    title: 'Fill Cart',
    description: 'Put items in the cart',
    examples: [],
    keywords: [],
    inputSchema: toToolInputSchema(cart),
  }
  const read = (text: string) => readRequest(text, tool)

  test.each<[string, object[], string?]>([
    [
      'a large latte and two bagels',
      [
        { item: 'latte', size: 'large' },
        { item: 'bagel', quantity: 2 },
      ],
    ],
    [
      'two small lattes, a mocha',
      [{ item: 'latte', size: 'small', quantity: 2 }, { item: 'mocha' }],
    ],
    ['a latte and a frappe', [{ item: 'latte' }], 'frappe'],
    ['add a latte', [{ item: 'latte' }]],
    ['add a latte and a frappe', [{ item: 'latte' }], 'frappe'],
  ])('%s', (text, lines, unmatched) => {
    expect(read(text)).toEqual({
      entities: { lines },
      ...(unmatched && { unmatched: [unmatched] }),
    })
  })

  test('nothing is made up when no item is named', () => {
    expect(read('something nice').entities).not.toHaveProperty('lines')
  })
})

const matchWith = async (text: string, activeFlow: ActiveFlow, otherFlows: ActiveFlow[]) =>
  keywordMatcher().match({ ...input(text, activeFlow), otherFlows })

describe('with several Flows open', () => {
  const tracker: ActiveFlow = {
    ...order,
    instanceId: 'two',
    intentId: 'order.track',
    title: 'Track Order',
    events: [{ type: 'REFRESH' }],
  }

  test('an event goes to the Flow that accepts it', async () => {
    expect(await matchWith('confirm', tracker, [order])).toMatchObject({
      type: 'event',
      event: { type: 'CONFIRM' },
      instanceId: 'one',
    })
  })

  test('the last one goes first when both accept it', async () => {
    const result = await matchWith('confirm', order, [{ ...order, instanceId: 'older' }])
    expect(result).toMatchObject({ type: 'event', event: { type: 'CONFIRM' } })
    expect(result).not.toHaveProperty('instanceId', 'older')
  })

  test('a bare yes is about the last one only', async () => {
    expect(await matchWith('yes', tracker, [order])).not.toMatchObject({ type: 'event' })
  })
})

const ask = (text: string) => keywordMatcher().match(inCafe(text, cafeOrder))

/** The question whether a second order is wanted */
const startAnother = (description: string, entities?: object) => ({
  type: 'clarify',
  clarify: {
    message: 'Place Order is already open. Do you want to start another one?',
    options: [
      {
        label: 'Start Another',
        description,
        intentId: 'order.place',
        ...(entities && { entities }),
      },
    ],
  },
})

describe('an event that leaves something out, or one of several', () => {
  const honey = { type: 'ADD_EXTRA', extra: 'honey' }

  test.each<[string, object, string[]?]>([
    ['add a mocha', { type: 'ADD_TO_ORDER', lines: [{ item: 'mocha' }] }],
    ['add a mocha and a frappe', { type: 'ADD_TO_ORDER', lines: [{ item: 'mocha' }] }, ['frappe']],
    ['add honey', honey],
    ['add honey and sugar', honey, ['sugar']],
    ['add two sugars', { type: 'ADD_EXTRA', extra: 'sugar' }, ['two']],
    // The article tells what is there from what is new
    ['add honey to the latte', { ...honey, item: 'latte' }],
    ['add honey to my latte', { ...honey, item: 'latte' }],
    // As an extra of what is there, the size would be left out
    [
      'add large latte honey',
      { type: 'ADD_TO_ORDER', lines: [{ item: 'latte', size: 'large', extras: ['honey'] }] },
    ],
    [
      'add a latte with honey',
      {
        type: 'ADD_TO_ORDER',
        lines: [{ item: 'latte', extras: ['honey'] }],
      },
    ],
    [
      'add another latte with honey',
      {
        type: 'ADD_TO_ORDER',
        lines: [{ item: 'latte', extras: ['honey'] }],
      },
    ],
    [
      'add two lattes with honey',
      {
        type: 'ADD_TO_ORDER',
        lines: [{ item: 'latte', quantity: 2, extras: ['honey'] }],
      },
    ],
  ])('"%s"', async (text, event, unmatched) => {
    expect(await ask(text)).toEqual({
      type: 'event',
      event,
      confidence: 0.9,
      ...(unmatched && { unmatched }),
    })
  })

  test('is a question with both when no article tells', async () => {
    expect(await ask('add latte honey')).toEqual({
      type: 'clarify',
      clarify: {
        message: 'I have not changed anything in Place Order. Which of these do you want?',
        options: expect.arrayContaining([
          { label: 'Add Extra: honey, latte', text: 'add extra honey latte' },
          { label: 'Add to Order: honey latte', text: 'add to order honey latte' },
        ]),
      },
    })
  })

  const inOrder = 'I have not changed anything in Place Order.'
  const notChanged = `${inOrder} Do you want to do this now?`
  const whichOne = `${inOrder} Which of these do you want?`

  test.each<[string, string, object[]]>([
    [
      'make it oat milk',
      notChanged,
      [{ label: 'Add Extra: oat milk', text: 'add extra oat milk' }],
    ],
    [
      'and a second order, a mocha',
      `I do not know what to do with "second", so ${notChanged}`,
      [{ label: 'Add to Order: mocha', text: 'add to order mocha' }],
    ],
    [
      'add latte honey and tea',
      `I do not know what to do with "tea", so ${whichOne}`,
      [
        { label: 'Add to Order: honey latte', text: 'add to order honey latte' },
        { label: 'Add Extra: honey, latte', text: 'add extra honey latte' },
      ],
    ],
    [
      'confirm, but without the latte',
      `I do not know what to do with "latte", so ${notChanged}`,
      [{ label: 'Confirm', text: 'confirm' }],
    ],
    [
      'add honey, but not to the mocha',
      whichOne,
      [
        {
          label: 'Add to Order: mocha',
          description: 'Without "honey"',
          text: 'add to order mocha',
        },
        { label: 'Add Extra: honey, mocha', text: 'add extra honey mocha' },
      ],
    ],
    // How a request is hedged is nothing to leave out
    ["please don't confirm yet", notChanged, [{ label: 'Confirm', text: 'confirm' }]],
    ['what happens if I confirm?', notChanged, [{ label: 'Confirm', text: 'confirm' }]],
  ])('"%s" is a question that says what an answer leaves out', async (text, message, options) => {
    expect(await ask(text)).toEqual({ type: 'clarify', clarify: { message, options } })
  })

  test('an event is not offered for a value that was declined', async () => {
    const declined = JSON.stringify(await ask('without honey'))
    expect(declined).not.toContain('Add Extra')
    expect(await ask('no, honey')).toMatchObject({ event: { type: 'ADD_EXTRA', extra: 'honey' } })
  })

  test('each answer says it by itself when they leave out different things', async () => {
    expect(await ask('large, honey')).toEqual({
      type: 'clarify',
      clarify: {
        message: whichOne,
        options: expect.arrayContaining([
          { label: 'Add Extra: honey', description: 'Without "large"', text: 'add extra honey' },
          {
            label: 'Change Size: large',
            description: 'Without "honey"',
            text: 'change size large',
          },
        ]),
      },
    })
  })

  test.each(['start a new order', 'order again', 'I want to begin another order'])(
    '"%s" only asks for another one, so nothing of it is left out',
    async (text) => {
      expect(await ask(text)).toEqual(startAnother('Place Order'))
    },
  )

  test('so does the offer to start another Flow', async () => {
    expect(await ask('another order')).toEqual(startAnother('Place Order'))
    expect(await ask('another order with cinnamon')).toEqual(
      startAnother('Place Order. Without "cinnamon"'),
    )
    expect(await ask('start a new order with cinnamon')).toEqual(
      startAnother('Place Order. Without "cinnamon"'),
    )
    const confirmOnly = { ...cafeOrder, events: [{ type: 'CONFIRM' }] }
    expect(await keywordMatcher().match(inCafe('a mocha with cinnamon', confirmOnly))).toEqual(
      startAnother('Place Order, with lines (item "mocha"). Without "cinnamon"', {
        lines: [{ item: 'mocha' }],
      }),
    )
  })

  test('nothing closes for a request that leaves something out', async () => {
    expect(await ask('never mind, a mocha with cinnamon')).toMatchObject({
      type: 'dismiss',
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      then: {
        intentId: 'order.place',
        entities: { lines: [{ item: 'mocha' }] },
        unmatched: ['cinnamon'],
      },
    })
  })
})
