import { describe, expect, test } from 'vitest'
import * as z from 'zod'
import { defineFlow, toToolInputSchema } from '@intentflow/core'
import { createMachine } from 'xstate'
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
} from '../index.ts'
import { createShopServer, customer } from '../testing/fixtures.ts'
import { extractEntities } from './entities.ts'
import { words } from './text.ts'

const { registry } = createShopServer()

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
