import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import { createMachine } from 'xstate'
import { defineFlow, toToolInputSchema } from '../../index.ts'
import {
  createRegistry,
  defineIntent,
  embeddingMatcher,
  hybridMatcher,
  keywordMatcher,
  type ActiveFlow,
  type FlowRegistration,
  type IntentMatcher,
  type MatchInput,
  type MatchResult,
} from '../../runtime.ts'
import { cafeOrder, cafeTools, inCafe } from '../testing/cafe.ts'
import { createShopRegistry, customer } from '../testing/registry.ts'
import { extractEntities, readRequest } from './entities.ts'
import { words } from './text.ts'

const { registry } = createShopRegistry()

const input = (text: string, more: Partial<MatchInput> = {}): MatchInput => ({
  text,
  messages: [],
  tools: registry.toToolDefinitions({ session: customer, activeFlow: more.activeFlow?.intentId }),
  ...more,
})

const order: ActiveFlow = {
  instanceId: 'one',
  intentId: 'order.place',
  title: 'Place Order',
  state: 'review',
  props: { paymentMethods: [{ id: 'pm_1', label: 'Visa' }] },
  context: { paymentId: 'pm_1' },
  dismissable: true,
  events: [
    { type: 'SELECT_PAYMENT', inputSchema: toToolInputSchema(z.object({ id: z.string() })) },
    {
      type: 'SET_SIZE',
      inputSchema: toToolInputSchema(z.object({ size: z.enum(['small', 'medium', 'large']) })),
    },
    { type: 'ADD_ITEM' },
    { type: 'CONFIRM' },
    { type: 'CANCEL' },
  ],
}

test('words are compared without case, accents, punctuation, contractions and plurals', () => {
  expect(words("Where's my CAFÉ order?!")).toEqual(['where', 'my', 'cafe', 'order'])
  expect(words('two lattes, three berries; glasses')).toEqual([
    'two',
    'latte',
    'three',
    'berry',
    'glass',
  ])
  expect(words('the status is boss')).toEqual(['the', 'status', 'is', 'boss'])
})

describe('extractEntities', () => {
  const schema = toToolInputSchema(
    z.object({
      drink: z.enum(['latte', 'white', 'flat white']).optional(),
      size: z.enum(['small', 'extra_large', 'large']).nullable().optional(),
      quantity: z.int().min(1).max(20).optional(),
      decaf: z.boolean().optional(),
      withMilk: z.boolean().optional(),
      extras: z.array(z.enum(['syrup', 'cream'])).optional(),
      shop: z.string().optional(),
      style: z.union([z.literal('hot'), z.literal('iced')]).optional(),
      town: z
        .string()
        .meta({ examples: ['New York', 'York'] })
        .optional(),
    }),
  )
  test.each<[string, object]>([
    ['two large lattes', { quantity: 2, size: 'large', drink: 'latte' }],
    ['3 Flat Whites please', { quantity: 3, drink: 'flat white' }],
    ['a couple of extra large lattes', { quantity: 2, size: 'extra_large', drink: 'latte' }],
    ['12x latte', { quantity: 12, drink: 'latte' }],
    ['a latte', { drink: 'latte' }],
    ['the large one', { size: 'large' }],
    ['one latte', { quantity: 1, drink: 'latte' }],
    ['latte for order-1042 at 9:30 for $5', { drink: 'latte' }],
    ['order #12', {}],
    ['50 lattes', { drink: 'latte' }],
    ['a decaf latte with milk', { decaf: true, withMilk: true, drink: 'latte' }],
    ['no decaf, without any milk', { decaf: false, withMilk: false }],
    ['latte with cream and syrup', { drink: 'latte', extras: ['cream', 'syrup'] }],
    ['an iced latte in New York', { style: 'iced', drink: 'latte', town: 'New York' }],
    ['something else', {}],
  ])('%s', (text, expected) => {
    expect(extractEntities(text, schema)).toEqual(expected)
  })

  test('with several numbers to fill, takes only the ones that are named', () => {
    const booking = toToolInputSchema(
      z.object({ guests: z.int(), nights: z.int().optional(), price: z.number().optional() }),
    )
    expect(extractEntities('2 nights for 3 guests', booking)).toEqual({ nights: 2, guests: 3 })
    expect(extractEntities('price 4.5', booking)).toEqual({ price: 4.5 })
    expect(extractEntities('7 please', booking)).toEqual({})
  })
})

function registerFlow(
  intentId: string,
  entities: z.ZodObject,
  ...examples: string[]
): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: intentId, description: 'For this test' },
    entities,
    schema: z.object({}),
    machine: createMachine({}),
  })
  return { flow, intent: defineIntent({ flow, examples }) }
}

/** What the keyword matcher finds in a shop with just these Flows */
async function matchAmong(text: string, ...flows: FlowRegistration[]) {
  const tools = createRegistry({ name: 'shop', version: '1.0.0', flows }).toToolDefinitions()
  const result = await keywordMatcher().match({ text, messages: [], tools })
  return result.type === 'candidates' ? result.candidates : []
}

describe('keywordMatcher', () => {
  const matcher = keywordMatcher()
  const best = async (text: string, more?: Partial<MatchInput>) => {
    const result = await matcher.match(input(text, more))
    if (result.type !== 'candidates') throw new Error(`Got ${JSON.stringify(result)}`)
    return result.candidates
  }

  test.each([
    ['Order a large latte', 'order.place', { size: 'large', drink: 'latte' }],
    ["I'd like to order two flat whites", 'order.place', { quantity: 2, drink: 'flat white' }],
    ['can I buy a coffee', 'order.place', {}],
    ['order something', 'order.place', {}],
    ['show me the menu', 'menu.browse', {}],
    ['what drinks have you got', 'menu.browse', {}],
    ["where's my order", 'order.track', {}],
    ['track my order', 'order.track', {}],
    ['order status', 'order.track', {}],
  ])('"%s" is clearly %s', async (text, intentId, entities) => {
    const [first, second] = await best(text)
    expect(first).toMatchObject({ intentId, entities })
    expect(first!.confidence).toBeGreaterThan(0.55)
    expect(first!.confidence).toBeLessThanOrEqual(1)
    expect(first!.confidence - (second?.confidence ?? 0)).toBeGreaterThan(0.1)
  })

  test.each(['hello there', 'what is the weather in Paris', '', '???'])(
    '"%s" is nothing the shop does',
    async (text) => {
      expect(await best(text)).toEqual([])
    },
  )

  test('a message that names two Flows leaves them close together', async () => {
    const [first, second] = await best('track the menu')
    expect(first!.confidence - second!.confidence).toBeLessThanOrEqual(0.1)
  })

  test('a Flow that needs the active one is offered, and preferred', async () => {
    expect((await best('hurry please')).map(({ intentId }) => intentId)).not.toContain('order.rush')
    expect((await best('hurry it along', { activeFlow: order }))[0]).toMatchObject({
      intentId: 'order.rush',
      confidence: 0.9,
    })
  })

  describe('an example with other values in it', () => {
    const drink = z.enum(['latte', 'mocha', 'flat white'])
    const quantity = z.int().min(1).max(10).optional()
    const single = z.object({ drink, quantity })

    test.each([
      ['I would like two lattes', { drink: 'latte', quantity: 2 }],
      ['I would like 3 flat whites!', { drink: 'flat white', quantity: 3 }],
    ])('is that request: "%s"', async (text, entities) => {
      const buying = registerFlow('shop.buy', single, 'I would like two mochas')
      const [found] = await matchAmong(text, buying)
      expect(found).toMatchObject({ intentId: 'shop.buy', entities })
      expect(found!.confidence).toBeGreaterThan(0.7)
    })

    test('is that request in a list as well', async () => {
      const lines = z.array(z.object({ drink, quantity }))
      const buying = registerFlow('shop.buy', z.object({ lines }), 'I would like two mochas')
      const [found] = await matchAmong('I would like four lattes', buying)
      expect(found!.entities).toEqual({ lines: [{ drink: 'latte', quantity: 4 }] })
      expect(found!.confidence).toBeGreaterThan(0.7)
    })

    test('is less sure than the example itself', async () => {
      const [first, second] = await matchAmong(
        'I would like two lattes',
        registerFlow('shop.buy', single, 'I would like two mochas'),
        registerFlow('shop.praise', z.object({}), 'I would like two lattes'),
      )
      expect(first!.intentId).toBe('shop.praise')
      expect(first!.confidence - second!.confidence).toBeGreaterThan(0.1)
    })

    test('is not one when something else differs, or the value is no value of the Flow', async () => {
      const buying = registerFlow('shop.buy', single, 'I would like two mochas')
      for (const text of ['I would like two bicycles', 'I would hate two lattes']) {
        // oxlint-disable-next-line no-await-in-loop
        expect((await matchAmong(text, buying))[0]?.confidence ?? 0).toBeLessThan(0.7)
      }
    })
  })

  test('gives the same answer every time', async () => {
    expect(await best('order two lattes')).toEqual(await best('order two lattes'))
  })

  test.each<[string, MatchResult]>([
    ['confirm', { type: 'event', event: { type: 'CONFIRM' } }],
    ['Yes, please!', { type: 'event', event: { type: 'CONFIRM' } }],
    ['ok place it', { type: 'event', event: { type: 'CONFIRM' } }],
    ['looks good, place the order', { type: 'event', event: { type: 'CONFIRM' } }],
    ['cancel', { type: 'event', event: { type: 'CANCEL' } }],
    ['cancel my order', { type: 'event', event: { type: 'CANCEL' } }],
    ['no thanks', { type: 'event', event: { type: 'CANCEL' } }],
    ['Never mind', { type: 'event', event: { type: 'CANCEL' } }],
    ['add another item', { type: 'event', event: { type: 'ADD_ITEM' } }],
    ['make it small', { type: 'event', event: { type: 'SET_SIZE', size: 'small' } }],
    [
      'never mind, show me the menu',
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'menu.browse', entities: {} } },
    ],
  ])('while an order is open, "%s" acts on it', async (text, expected) => {
    expect(await matcher.match(input(text, { activeFlow: order }))).toMatchObject(expected)
  })

  test('without a cancel event it closes the Flow, unless that is not allowed', async () => {
    const activeFlow = { ...order, events: [{ type: 'CONFIRM' }] }
    expect(await matcher.match(input('stop', { activeFlow }))).toEqual({
      type: 'dismiss',
      confidence: 1,
    })
    const fixed = { ...activeFlow, dismissable: false }
    expect(await matcher.match(input('stop', { activeFlow: fixed }))).toEqual({
      type: 'reply',
      text: 'Nothing was changed in Place Order.',
    })
  })

  test('never chooses an event the Flow does not accept, or one whose payload is missing', async () => {
    const activeFlow = { ...order, events: order.events.slice(0, 1), dismissable: false }
    for (const text of ['confirm', 'select payment', 'try again']) {
      // oxlint-disable-next-line no-await-in-loop
      expect((await matcher.match(input(text, { activeFlow }))).type).toBe('candidates')
    }
  })

  test('RETRY answers "try again"', async () => {
    const activeFlow = { ...order, events: [{ type: 'RETRY' }, { type: 'CANCEL' }] }
    expect(await matcher.match(input('try again', { activeFlow }))).toEqual({
      type: 'event',
      event: { type: 'RETRY' },
      confidence: 1,
    })
  })

  test('in a Flow about cancelling, "cancel" confirms and "no" does not', async () => {
    const activeFlow = {
      ...order,
      intentId: 'order.cancel',
      title: 'Cancel Order',
      events: [{ type: 'CONFIRM' }, { type: 'KEEP_ORDER' }],
    }
    const match = (text: string) => matcher.match(input(text, { activeFlow }))
    expect(await match('yes cancel it')).toMatchObject({ event: { type: 'CONFIRM' } })
    expect(await match('no')).toMatchObject({ event: { type: 'KEEP_ORDER' } })
  })

  test('a new request beats the open Flow', async () => {
    const result = await matcher.match(input('show me the menu', { activeFlow: order }))
    expect(result).toMatchObject({ candidates: [{ intentId: 'menu.browse' }] })
  })
})

describe('embeddingMatcher', () => {
  /** Counts a few words, which is enough to compare the shop's examples */
  const vocabulary = ['order', 'latte', 'espresso', 'menu', 'drink', 'track', 'where']
  const embedded: string[][] = []
  const embed = async (texts: string[]) => {
    embedded.push(texts)
    return texts.map((text) =>
      vocabulary.map((word) => words(text).filter((other) => other === word).length),
    )
  }

  test('ranks by the closest example and embeds each example once', async () => {
    const matcher = embeddingMatcher({ embed })
    const result = await matcher.match(input('a large latte to order'))
    expect(result).toMatchObject({
      type: 'candidates',
      candidates: [
        { intentId: 'order.place', entities: { size: 'large', drink: 'latte' } },
        { intentId: 'order.track' },
        { intentId: 'menu.browse', confidence: 0 },
      ],
    })
    await matcher.match(input('the menu'))
    expect(embedded[0]).toHaveLength(7)
    expect(embedded[1]).toEqual(['the menu'])
  })

  const confidenceAt = async (threshold: number) => {
    const result = await embeddingMatcher({ embed, threshold }).match(input('order'))
    return result.type === 'candidates' ? result.candidates[0]!.confidence : undefined
  }

  test('threshold is the similarity that counts as 0.5', async () => {
    // The closest example has a similarity of 0.707
    expect(await confidenceAt(Math.SQRT1_2)).toBeCloseTo(0.5)
    expect(await confidenceAt(0.5)).toBeCloseTo(Math.SQRT1_2)
    expect(await confidenceAt(0.9)).toBeLessThan(0.5)
    expect(() => embeddingMatcher({ embed, threshold: 1 })).toThrow(RangeError)
  })

  test('replies to the open Flow need no embedding', async () => {
    const matcher = embeddingMatcher({ embed: () => Promise.reject(new Error('not called')) })
    expect(await matcher.match(input('yes', { activeFlow: order }))).toMatchObject({
      event: { type: 'CONFIRM' },
    })
  })

  test('a failure is thrown and tried again next time', async () => {
    let isDown = true
    const matcher = embeddingMatcher({
      embed: (texts) => (isDown ? Promise.reject(new Error('down')) : embed(texts)),
    })
    await expect(matcher.match(input('order'))).rejects.toThrow('down')
    isDown = false
    expect((await matcher.match(input('order'))).type).toBe('candidates')
  })

  test('refuses vectors that do not fit', async () => {
    await expect(
      embeddingMatcher({ embed: async () => [[1]] }).match(input('order')),
    ).rejects.toThrow('1 vectors for 7 texts')
    await expect(
      embeddingMatcher({
        embed: async (texts) => texts.map((_, index) => Array(index + 1).fill(1)),
      }).match(input('order')),
    ).rejects.toThrow('dimensions')
  })
})

const answering = (...confidences: number[]): IntentMatcher => ({
  match: async ({ tools }) => ({
    type: 'candidates',
    candidates: confidences.map((confidence, position) => ({
      intentId: tools[position]!.intentId,
      confidence,
      entities: {},
    })),
  }),
})

const run = async (fast: IntentMatcher, options = {}) => {
  const asked: string[][] = []
  const slow: IntentMatcher = {
    async match({ tools }) {
      asked.push(tools.map(({ intentId }) => intentId))
      return { type: 'reply', text: 'slow' }
    },
  }
  const result = await hybridMatcher({ fast, slow, ...options }).match(input('anything'))
  return { result, asked }
}

describe('hybridMatcher', () => {
  test('keeps a sure answer', async () => {
    const { result, asked } = await run(answering(0.95, 0.3))
    expect(result).toMatchObject({ candidates: [{ intentId: 'order.place' }, {}] })
    expect(asked).toEqual([])
  })

  test('lets the slow matcher choose between likely candidates', async () => {
    expect((await run(answering(0.8, 0.4))).asked).toEqual([['order.place', 'menu.browse']])
    expect((await run(answering(0.95, 0.9))).asked).toEqual([['order.place', 'menu.browse']])
  })

  test('hands over what the fast matcher does not know', async () => {
    const all = ['order.place', 'menu.browse', 'order.track']
    expect((await run(answering(0.6))).asked).toEqual([all])
    expect((await run(answering())).asked).toEqual([all])
    for (const answer of [
      { type: 'reply', text: '?' },
      { type: 'clarify', clarify: { message: '?' } },
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop
      const { result } = await run({ match: async () => answer })
      expect(result).toEqual({ type: 'reply', text: 'slow' })
    }
  })

  test('keeps an action on the open Flow', async () => {
    const dismissing = { match: async () => ({ type: 'dismiss' }) as const }
    expect((await run(dismissing)).result).toEqual({ type: 'dismiss' })
  })

  test('the limits can be set', async () => {
    expect((await run(answering(0.6), { accept: 0.6, verify: 0.5 })).asked).toEqual([])
    expect(() => hybridMatcher({ fast: answering(), slow: answering(), verify: 0.95 })).toThrow(
      RangeError,
    )
  })
})

const lines = (...given: object[]) => ({ lines: given })

describe('what a request asks for and the Flow has no place for', () => {
  const [placeOrder] = cafeTools
  const read = (text: string) => readRequest(text, placeOrder!)

  test.each<[string, object, string[]?]>([
    ['a cappuccino with honey', lines({ item: 'cappuccino', extras: ['honey'] })],
    ['a latte with cinnamon', lines({ item: 'latte' }), ['cinnamon']],
    // A keyword counts only as the whole phrase
    ['a cinnamon roll', lines({ item: 'cinnamon-roll' })],
    ['two flat whites', {}, ['two flat whites']],
    // The first of two values for one field
    ['a large small latte', lines({ item: 'latte', size: 'large' }), ['small']],
    // An amount is one before the item, or alone at the end
    ['two lattes', lines({ item: 'latte', quantity: 2 })],
    ['a latte, two please', lines({ item: 'latte', quantity: 2 })],
    ['a latte with two sugars', lines({ item: 'latte', extras: ['sugar'] }), ['two']],
    // What is counted goes into the item, so the item is not what there are two of
    ['two sugars in a latte', lines({ item: 'latte', extras: ['sugar'] }), ['two']],
    [
      'two honeys in my large latte',
      lines({ item: 'latte', size: 'large', extras: ['honey'] }),
      ['two'],
    ],
    ['two frappes in a latte', lines({ item: 'latte' }), ['two frappes']],
    ['two lattes with honey', lines({ item: 'latte', quantity: 2, extras: ['honey'] })],
    ['two oat milk lattes', lines({ item: 'latte', quantity: 2, extras: ['oat-milk'] })],
    ['two of your large lattes', lines({ item: 'latte', size: 'large', quantity: 2 })],
    [
      'two lattes, one with oat milk',
      lines({ item: 'latte', quantity: 2, extras: ['oat-milk'] }),
      ['one'],
    ],
    [
      'two lattes, one with oat milk and one with honey',
      lines({ item: 'latte', quantity: 2, extras: ['oat-milk', 'honey'] }),
      ['one'],
    ],
    // Declined, not chosen
    ['a latte without sugar', lines({ item: 'latte' }), ['sugar']],
    ['a latte with no honey', lines({ item: 'latte' }), ['honey']],
    ['a latte without honey and sugar', lines({ item: 'latte' }), ['honey', 'sugar']],
    ['a latte with honey and no sugar', lines({ item: 'latte', extras: ['honey'] }), ['sugar']],
    [
      'a latte with honey, without any sugar',
      lines({ item: 'latte', extras: ['honey'] }),
      ['sugar'],
    ],
    ['a latte and no croissant', lines({ item: 'latte' }), ['croissant']],
    ['no, a mocha', lines({ item: 'mocha' })],
    ['no, a mocha, honey', lines({ item: 'mocha', extras: ['honey'] })],
    ['a latte for order 7', lines({ item: 'latte' }), ['7']],
  ])('%s', (text, entities, unmatched) => {
    expect(read(text)).toEqual({ entities, ...(unmatched && { unmatched }) })
  })

  test('an example of the intent leaves nothing out', () => {
    const tool = { ...placeOrder!, examples: ['The usual with cinnamon, order 7'] }
    expect(readRequest('the usual, with cinnamon! Order 7', tool)).toEqual({ entities: {} })
    expect(readRequest('the usual with cinnamon', tool)).toEqual({ entities: {} })
    expect(readRequest('the usual with cinnamon, order 8', tool)).toEqual({
      entities: {},
      unmatched: ['8'],
    })
  })

  test('an intent without choices tells only of what holds a digit', () => {
    const cancel = cafeTools.find(({ intentId }) => intentId === 'order.cancel')!
    expect(readRequest('cancel my order from yesterday', cancel)).toEqual({ entities: {} })
    expect(readRequest('cancel order 1001', cancel)).toEqual({
      entities: {},
      unmatched: ['1001'],
    })
  })

  test('the embeddings find the same', async () => {
    const matcher = embeddingMatcher({ embed: async (texts) => texts.map(() => [1, 0]) })
    const result = await matcher.match(inCafe('a latte with cinnamon'))
    expect(result).toMatchObject({ type: 'candidates' })
    const { candidates } = result as Extract<MatchResult, { type: 'candidates' }>
    expect(candidates.find(({ intentId }) => intentId === 'order.place')).toMatchObject({
      entities: lines({ item: 'latte' }),
      unmatched: ['cinnamon'],
    })
  })
})

describe('a question, with the keyword matcher', () => {
  const matcher = keywordMatcher()
  const opens = async (text: string) => {
    const result = await matcher.match(inCafe(text))
    return result.type === 'candidates' ? result.candidates[0]?.intentId : result.type
  }

  test.each([
    ['can I get a croissant?', 'order.place'],
    ['could we order two mochas', 'order.place'],
    ['can I buy a latte?', 'order.place'],
    ['can I try the chai?', 'order.place'],
    ['may I take a latte', 'order.place'],
    ['Where is my order?', 'order.track'],
    ['where did you track my order', 'order.track'],
    ['why did you cancel my order?', 'order.cancel'],
  ])('"%s" opens %s', async (text, intentId) => {
    expect(await opens(text)).toBe(intentId)
  })

  test.each([
    'what is in a chai?',
    'how much is a latte',
    'which mocha is the best',
    'when do you sell the croissant?',
    'who made this latte',
  ])('"%s" is no order', async (text) => {
    expect(await matcher.match(inCafe(text))).toMatchObject({
      type: 'clarify',
      clarify: {
        message: 'Do you want to open Place Order?',
        options: [{ label: 'Place Order', intentId: 'order.place' }],
      },
    })
  })

  test('names what the answer would open', async () => {
    expect(await matcher.match(inCafe('what is in a chai?'))).toEqual({
      type: 'clarify',
      clarify: {
        message: 'Do you want to open Place Order?',
        options: [
          {
            label: 'Place Order',
            description: 'Place Order, with lines (item "chai")',
            intentId: 'order.place',
            entities: { lines: [{ item: 'chai' }] },
          },
        ],
      },
    })
  })

  test('with several Flows found, those that answer questions come first', async () => {
    const tools = cafeTools.map((tool) => ({ ...tool, keywords: ['pastry'] }))
    const result = await matcher.match({ ...inCafe('which pastry order latte'), tools })
    expect(result).toMatchObject({
      type: 'clarify',
      clarify: { message: 'Is one of these what you want?' },
    })
    const { options } = (result as Extract<MatchResult, { type: 'clarify' }>).clarify
    expect(options!.map(({ intentId }) => intentId)).toEqual([
      'order.track',
      'order.cancel',
      'order.place',
    ])
  })

  test('a value that starts like a question does not make one of an example', async () => {
    const film = {
      ...cafeTools[0]!,
      intentId: 'film.watch',
      examples: ['Jaws tonight'],
      inputSchema: toToolInputSchema(z.object({ film: z.enum(['jaws', 'what-women-want']) })),
    }
    const said = { ...inCafe('What women want tonight'), tools: [film] }
    expect(await matcher.match(said)).toMatchObject({
      type: 'candidates',
      candidates: [{ intentId: 'film.watch', entities: { film: 'what-women-want' } }],
    })
  })

  test('opens an intent that has the question for an example, also with other values', async () => {
    const tools = cafeTools.map((tool) => ({
      ...tool,
      examples: tool.intentId === 'order.place' ? ['Is there a latte'] : tool.examples,
    }))
    for (const text of ['is there a latte?', 'is there a mocha?', 'what is in a chai?']) {
      // oxlint-disable-next-line no-await-in-loop -- in turn, to know which one failed
      const result = await matcher.match({ ...inCafe(text), tools })
      expect({ text, ...result }).toMatchObject({
        text,
        type: 'candidates',
        candidates: [{ intentId: 'order.place' }],
      })
    }
  })

  test('that is hardly about an intent is no question whether to open it', async () => {
    const text = 'what is the wifi password of the large shop'
    expect(await matcher.match(inCafe(text))).toEqual({ type: 'candidates', candidates: [] })
  })

  test('counts after "never mind" as well', async () => {
    expect(await matcher.match(inCafe('never mind, what is in a chai?', cafeOrder))).toMatchObject({
      type: 'clarify',
      clarify: {
        message: 'Do you want to open Place Order?',
        // The order that is given up closes with the answer
        options: [{ intentId: 'order.place', replaces: 'open' }],
      },
    })
    expect(await matcher.match(inCafe('never mind, where is my order?', cafeOrder))).toMatchObject({
      type: 'dismiss',
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      then: { intentId: 'order.track' },
    })
  })
})

const slowly = (): IntentMatcher & { texts: string[] } => {
  const texts: string[] = []
  return {
    texts,
    async match({ text }) {
      texts.push(text)
      return { type: 'reply', text: 'slow' }
    },
  }
}

describe('hybridMatcher and what was left out', () => {
  test.each<[string, ActiveFlow | undefined, boolean]>([
    ['a large latte', undefined, false],
    ['a large latte with cinnamon', undefined, true],
    ['add a mocha', cafeOrder, false],
    ['add a mocha and a frappe', cafeOrder, true],
    ['never mind, a mocha', cafeOrder, false],
    ['never mind, a mocha with cinnamon', cafeOrder, true],
  ])('"%s"', async (text, activeFlow, goesToSlow) => {
    const slow = slowly()
    const result = await hybridMatcher({ fast: keywordMatcher(), slow }).match(
      inCafe(text, activeFlow),
    )
    expect(slow.texts).toEqual(goesToSlow ? [text] : [])
    expect(result.type === 'reply').toBe(goesToSlow)
  })
})
