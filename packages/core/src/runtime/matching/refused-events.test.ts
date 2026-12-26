import { describe, expect, test } from 'vitest'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type EventUnion } from '../../index.ts'
import {
  createRegistry,
  defineHydrator,
  defineIntent,
  embeddingMatcher,
  keywordMatcher,
  type ActiveFlow,
  type IntentMatcher,
} from '../../runtime.ts'
import { createShopClient, scriptedMatcher } from '../testing/client.ts'

const item = z.enum(['mocha', 'chai', 'bagel'])
const size = z.enum(['small', 'medium', 'large'])
const line = z.object({
  quantity: z.int().min(1).max(9).optional(),
  size: size.optional(),
  item,
  sugar: z.array(z.enum(['sugar'])).optional(),
})
type Line = z.infer<typeof line>
const props = z.object({ lines: z.array(line) })
const events = {
  ADD_TO_BASKET: z.object({ lines: z.array(line).min(1) }),
  CHANGE_SIZE: z.object({ size, item: item.optional() }),
  CHANGE_QUANTITY: z.object({ quantity: z.int().min(1).max(9), item: item.optional() }),
  ADD_SUGAR: z.object({ extra: z.enum(['sugar']), item: item.optional() }),
  REMOVE_ITEM: z.object({ item }),
  // Its guard is written for an item that is there
  SHARE: z.object({ item }),
  HEAT: z
    .object({ item })
    .refine((heated) => heated.item !== 'chai', { message: 'A chai is hot already.' }),
}

const isIn = (lines: Line[], wanted?: Line['item']) =>
  lines.some((other) => wanted === undefined || other.item === wanted)

/** Changes only what is in it, which its guards see to */
const basketFlow = defineFlow({
  intentId: 'basket.fill',
  meta: { title: 'Fill Basket', description: 'Put food and drinks into a basket' },
  entities: z.object({ lines: z.array(line).optional() }),
  schema: props,
  events,
  machine: setup({
    types: {} as {
      input: z.infer<typeof props>
      context: { lines: Line[] }
      events: EventUnion<typeof events>
    },
  }).createMachine({
    context: ({ input }) => ({ lines: input.lines }),
    initial: 'open',
    states: {
      open: {
        on: {
          ADD_TO_BASKET: {
            actions: assign({ lines: ({ context, event }) => [...context.lines, ...event.lines] }),
          },
          CHANGE_SIZE: {
            guard: ({ context, event }) => isIn(context.lines, event.item),
            actions: assign({
              lines: ({ context, event }) =>
                context.lines.map((other) => ({ ...other, size: event.size })),
            }),
          },
          CHANGE_QUANTITY: {
            guard: ({ context, event }) => isIn(context.lines, event.item),
            actions: assign({
              lines: ({ context, event }) =>
                context.lines.map((other) => ({ ...other, quantity: event.quantity })),
            }),
          },
          ADD_SUGAR: {
            guard: ({ context, event }) => isIn(context.lines, event.item),
            actions: assign({}),
          },
          REMOVE_ITEM: {
            guard: ({ context, event }) => isIn(context.lines, event.item),
            actions: assign({
              lines: ({ context, event }) =>
                context.lines.filter((other) => other.item !== event.item),
            }),
          },
          SHARE: {
            guard: ({ context, event }) =>
              context.lines.find((other) => other.item === event.item)!.quantity === 2,
            actions: assign({}),
          },
          HEAT: {
            guard: ({ context, event }) => isIn(context.lines, event.item),
            actions: assign({}),
          },
        },
      },
    },
  }),
})

const registration = {
  flow: basketFlow,
  intent: defineIntent({ flow: basketFlow, examples: ['Fill a basket'] }),
  hydrator: defineHydrator({
    flow: basketFlow,
    hydrate: ({ entities }) => ({ lines: entities.lines ?? [] }),
  }),
}

type Basket = Line['item'][]

/** Opens these baskets, and says something */
async function sayWith(matcher: IntentMatcher, baskets: Basket[], text: string) {
  const shop = createShopClient({
    matcher,
    registry: createRegistry({ name: 'Baskets', version: '1.0.0', flows: [registration] }),
  })
  for (const items of baskets) {
    // oxlint-disable-next-line no-await-in-loop
    await shop.open('basket.fill', { lines: items.map((name) => ({ item: name })) })
  }
  await shop.client.prompt(text)
  const { flows, clarification } = shop.client.getState()
  return {
    baskets: flows.map(({ context }) => context['lines']),
    question: clarification,
    texts: shop.texts(),
    error: shop.lastError(),
    reported: shop.errors,
  }
}

const unchanged = 'I have not changed anything in Fill Basket.'
const notPossible =
  'That is not possible in Fill Basket as it is now, so I have not changed anything.'

describe.each<[string, () => IntentMatcher]>([
  ['keywordMatcher', keywordMatcher],
  // To it, the message is like no example, so it finds no other Flow
  [
    'embeddingMatcher',
    () =>
      embeddingMatcher({
        embed: async (texts) => texts.map((_, position) => (position === 0 ? [1, 0] : [0, 1])),
      }),
  ],
])('%s and an event that the open Flow would refuse', (_, createMatcher) => {
  const say = (baskets: Basket[], text: string) => sayWith(createMatcher(), baskets, text)

  test('offers only what the Flow takes', async () => {
    const { baskets, question } = await say([['mocha']], 'A large chai, two bagels and a frappe')
    expect(question).toEqual({
      message: `I do not know what to do with "frappe", so ${unchanged} Do you want to do this now?`,
      options: [
        {
          label: 'Add to Basket: large chai and 2 bagel',
          text: 'add to basket large chai and 2 bagel',
        },
      ],
    })
    expect(baskets).toEqual([[{ item: 'mocha' }]])
  })

  test('asks which one when the Flow takes several', async () => {
    const { question } = await say([['chai']], 'A large chai, two bagels and a frappe')
    expect(question?.message).toBe(`${unchanged} Which of these do you want?`)
    expect(question?.options?.map(({ label }) => label)).toEqual([
      'Add to Basket: large chai and 2 bagel',
      'Change Size: large, chai',
      'Change Quantity: chai, quantity 2',
    ])
  })

  test('sends what the Flow takes', async () => {
    const { baskets, question } = await say([['chai']], 'make the chai large')
    expect(baskets).toEqual([[{ item: 'chai', size: 'large' }]])
    expect(question).toBeUndefined()
  })

  test('sends nothing that the Flow would refuse, and offers what else it can be', async () => {
    const { baskets, question, error } = await say([['mocha']], 'make the chai large')
    expect(error).toBeUndefined()
    expect(baskets).toEqual([[{ item: 'mocha' }]])
    expect(question).toEqual({
      message: `${unchanged} Do you want to do this now?`,
      options: [{ label: 'Add to Basket: large chai', text: 'add to basket large chai' }],
    })
  })

  test('changes the other open Flow when that one takes it', async () => {
    const { baskets, error } = await say([['chai'], ['mocha']], 'make the chai large')
    expect(error).toBeUndefined()
    expect(baskets).toEqual([[{ item: 'mocha' }], [{ item: 'chai', size: 'large' }]])
  })

  test('reports a guard that throws once, however often it is asked', async () => {
    const { baskets, reported } = await say([['mocha']], 'share the chai')
    expect(baskets).toEqual([[{ item: 'mocha' }]])
    expect(reported).toHaveLength(1)
  })

  test.each<[string, Basket[]]>([
    ['make it large', [[]]],
    ['remove the chai', [['mocha']]],
    ['take the chai away', [['mocha']]],
    ['remove the chai and add a bagel', [['mocha']]],
    ['remove the chai', [['mocha'], ['bagel']]],
  ])('"%s" is not possible when nothing is left that it can mean', async (text, given) => {
    const { baskets, question, texts, error } = await say(given, text)
    expect({ question, error }).toEqual({ question: undefined, error: undefined })
    expect(texts).toEqual([notPossible])
    expect(baskets).toEqual(given.map((items) => items.map((name) => ({ item: name }))))
  })

  test('removes from the other open Flow when that one has it', async () => {
    const { baskets } = await say([['chai'], ['mocha']], 'remove the chai')
    expect(baskets).toEqual([[{ item: 'mocha' }], []])
  })

  test('offers to remove from the other open Flow what is only mentioned', async () => {
    const { question } = await say([['chai'], ['mocha']], "don't remove the chai")
    expect(question?.options?.map(({ label }) => label)).toContain('Remove Item: chai')
  })

  test('"a chai to take away" removes nothing', async () => {
    const { baskets, question } = await say([['chai']], 'a chai to take away')
    expect(baskets).toEqual([[{ item: 'chai' }]])
    expect(question?.options?.map(({ label }) => label)).toEqual(['Add to Basket: chai'])
  })

  test('does what is meant although the guard of another event throws', async () => {
    const { baskets, texts, reported } = await say([['mocha']], 'a large chai')
    expect(baskets).toEqual([[{ item: 'mocha' }, { item: 'chai', size: 'large' }]])
    expect(texts).toEqual([])
    expect(reported.map(({ error }) => error.cause)).toEqual([
      expect.objectContaining({ message: expect.stringContaining("event 'SHARE'") }),
    ])
  })

  test('does nothing else at once for words that fit what it refuses', async () => {
    const { baskets, question } = await say([['mocha']], 'add sugar to the chai')
    expect(baskets).toEqual([[{ item: 'mocha' }]])
    expect(question?.options?.map(({ label }) => label)).toEqual(['Add to Basket: sugar chai'])
  })

  test('has the client tell what is wrong with the values themselves', async () => {
    const { question } = await say([['chai']], 'heat the chai')
    expect(question).toEqual({ message: 'A chai is hot already.' })
  })

  test('does not offer an event with such values', async () => {
    const { question } = await say([['chai']], "don't heat the chai")
    expect(JSON.stringify(question ?? null)).not.toContain('Heat')
  })
})

test('a matcher can ask an open Flow why it would refuse an event', async () => {
  const heard: (string | undefined)[] = []
  const hear = ({ refusalOf }: ActiveFlow) =>
    heard.push(
      refusalOf?.({ type: 'CHANGE_SIZE', size: 'large' }),
      refusalOf?.({ type: 'CHANGE_SIZE', size: 'large', item: 'mocha' }),
      // What a model writes for "not mentioned"
      refusalOf?.({ type: 'CHANGE_SIZE', size: 'large', item: null }),
      refusalOf?.({ type: 'CHANGE_SIZE', size: 'large', item: 'chai' }),
      refusalOf?.({ type: 'CHANGE_SIZE', size: 'huge' }),
      refusalOf?.({ type: 'BURN' }),
    )
  const { matcher } = scriptedMatcher(({ activeFlow, otherFlows }) => {
    hear(activeFlow!)
    hear(otherFlows![0]!)
    return { type: 'reply', text: 'Fine.' }
  })
  await sayWith(matcher, [['chai'], ['mocha']], 'hello')
  const refused = 'INVALID_TRANSITION'
  const others = ['INVALID_PAYLOAD', 'INVALID_EVENT']
  expect(heard).toEqual([
    undefined,
    undefined,
    undefined,
    refused,
    ...others,
    undefined,
    refused,
    undefined,
    undefined,
    ...others,
  ])
})
