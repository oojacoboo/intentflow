import { toToolInputSchema } from '@intentflow/core'
import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import {
  createFlowServer,
  embeddingMatcher,
  hybridMatcher,
  keywordMatcher,
  type ActiveFlow,
  type IntentMatcher,
  type MatchInput,
  type MatchResult,
  type ToolDefinition,
} from '../index.ts'
import { collect, createShopServer, customer, snapshotsIn, thread } from '../testing/fixtures.ts'
import { requestAfterDismissal } from './active-flow.ts'
import { readRequest } from './entities.ts'

const { registry } = createShopServer()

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
  test.each(unsure)('"%s" is a question back, and nothing happens', async (text) => {
    const { flows, open, shop } = createShopServer()
    const { instanceId } = await open('order.place')
    const outputs = await collect(flows.prompt({ text, session: customer, threadId: thread }))
    expect(snapshotsIn(outputs)).toEqual([])
    expect(shop.placed).toEqual([])
    expect(await flows.get({ instanceId, session: customer })).toMatchObject({
      revision: 1,
      state: 'review',
    })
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

test('the Flow server does nothing with an action below the minimum confidence', async () => {
  const { open, registry: shopRegistry, store, shop } = createShopServer()
  await open('order.place')
  const flows = createFlowServer({
    registry: shopRegistry,
    store,
    now: () => Date.parse('2026-01-01T09:00:00Z'),
    matcher: {
      match: async ({ text }) =>
        text === 'close'
          ? { type: 'dismiss', confidence: 0.4 }
          : { type: 'event', event: { type: 'CONFIRM' }, confidence: 0.4 },
    },
  })
  for (const text of ['confirm', 'close']) {
    // oxlint-disable-next-line no-await-in-loop
    const outputs = await collect(flows.prompt({ text, session: customer, threadId: thread }))
    expect(outputs.map(({ type }) => type)).toEqual(['step', 'step', 'text'])
  }
  expect(shop.placed).toEqual([])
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
    leftOut: z.string().meta({ 'x-unread': true }).optional(),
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
  ])('%s', (text, lines, leftOut) => {
    expect(read(text)).toEqual({ lines, ...(leftOut && { leftOut }) })
  })

  test('nothing is made up when no item is named', () => {
    expect(read('something nice')).not.toHaveProperty('lines')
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
