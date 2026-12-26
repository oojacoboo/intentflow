import { describe, expect, test } from 'vitest'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type EventUnion } from '../index.ts'
import {
  defineHydrator,
  defineIntent,
  keywordMatcher,
  type MatchResult,
  type Reading,
} from '../runtime.ts'
import { createShopClient, scriptedMatcher, type ShopClientOptions } from './testing/client.ts'
import { cupRegistration } from './testing/registry.ts'

type Entities = Record<string, unknown>

/** A client whose matcher gives these answers in turn, and what each message led to */
function answering(answers: MatchResult[], options: ShopClientOptions) {
  const { matcher, inputs } = scriptedMatcher(...answers)
  const shop = createShopClient({ ...options, matcher })
  const { client } = shop
  const prompt = async (text = 'a chai with honey') => {
    const { flows: before } = client.getState()
    const said = shop.texts().length
    await client.prompt(text)
    const { clarification, flows } = client.getState()
    return {
      question: clarification,
      texts: shop.texts().slice(said),
      changed: flows.filter((flow) => !before.includes(flow)),
      isClosed: before.some(({ instanceId }) =>
        flows.every((flow) => flow.instanceId !== instanceId),
      ),
    }
  }
  return { ...shop, inputs, prompt }
}

/** A shop with cups that the matcher can fill */
function cupsWith(limits: Parameters<typeof cupRegistration>[0], ...answers: MatchResult[]) {
  const cup = cupRegistration(limits)
  return { ...answering(answers, { extraFlows: [cup.registration] }), ...cup }
}

const found = (reading: Reading, entities: Entities = {}, intentId = 'cup.fill') => ({
  type: 'candidates' as const,
  candidates: [{ intentId, entities, confidence: 1, ...reading }],
})
/** Closes what is open and fills a cup, as the matcher read it */
const andThen = (reading: Reading, entities: Entities = { drink: 'chai' }) =>
  ({
    type: 'dismiss',
    confidence: 1,
    // oxlint-disable-next-line unicorn/no-thenable -- plain data
    then: { intentId: 'cup.fill', entities, ...reading },
  }) satisfies MatchResult
const both = (first: string[], second: string[]): MatchResult => ({
  type: 'candidates',
  candidates: [
    { intentId: 'cup.fill', entities: { drink: 'chai' }, confidence: 0.9, unmatched: first },
    { intentId: 'menu.browse', entities: {}, confidence: 0.85, unmatched: second },
  ],
})

const chai = { drink: 'chai' }
const cinnamon = { unmatched: ['cinnamon'] }
const isLost =
  'I am not sure what you mean. I can help with: Place Order, Browse Menu, Track Order, Fill Cup.'

describe('a request that does not fit', () => {
  test('something was read: go on without it, or one of the Flows it is mistaken for', async () => {
    const { prompt, client } = cupsWith(
      { disambiguateFrom: ['order.place', 'order.rush', 'menu.browse', 'order.track'] },
      found(cinnamon, chai),
    )
    const { question, texts } = await prompt()
    const message = 'I do not know what to do with "cinnamon". Do you want to go on without it?'
    expect(texts).toEqual([message])
    expect(question).toEqual({
      message,
      options: [
        {
          label: 'Go On Without It',
          description: 'Fill Cup, with drink "chai"',
          intentId: 'cup.fill',
          entities: chai,
        },
        // Rush Order is not offered now, and two are enough
        { label: 'Place Order', description: 'Order drinks for pickup', intentId: 'order.place' },
        {
          label: 'Browse Menu',
          description: 'See the drinks on the menu',
          intentId: 'menu.browse',
        },
      ],
    })
    // Nothing was done that a tool call would tell of
    expect(client.getState().toolCalls).toEqual([])
  })

  test('nothing was read: the likeliest Flows, at most three', async () => {
    const { prompt } = cupsWith(
      {},
      {
        type: 'candidates',
        candidates: [
          { intentId: 'cup.fill', entities: {}, confidence: 0.9, unmatched: ['two flat whites'] },
          { intentId: 'menu.browse', entities: {}, confidence: 0.3 },
          { intentId: 'order.track', entities: {}, confidence: 0.6 },
          { intentId: 'order.place', entities: {}, confidence: 0.2 },
        ],
      },
    )
    expect((await prompt()).question).toEqual({
      message: 'I do not know what to do with "two flat whites". Is one of these what you want?',
      options: [
        { label: 'Fill Cup', description: 'Fill a cup at the counter', intentId: 'cup.fill' },
        { label: 'Track Order', description: 'Show where an order is', intentId: 'order.track' },
        {
          label: 'Browse Menu',
          description: 'See the drinks on the menu',
          intentId: 'menu.browse',
        },
      ],
    })
  })

  test('an event with something left over changes nothing', async () => {
    const { prompt, open, flow, served } = cupsWith(
      {},
      { type: 'event', event: { type: 'ADD', what: 'milk' }, unmatched: ['frappe'] },
      { type: 'event', event: { type: 'SERVE' }, confidence: 1, unmatched: ['a straw', 'ice'] },
    )
    await open('cup.fill')
    expect((await prompt()).question).toEqual({
      message:
        'I do not know what to do with "frappe", so I have not changed anything in Fill Cup. Do you want to go on without it?',
      options: [{ label: 'Add: milk', text: 'add milk' }],
    })
    expect((await prompt()).question).toEqual({
      message:
        'I do not know what to do with "a straw", "ice", so I have not changed anything in Fill Cup. Do you want to go on without it?',
      options: [{ label: 'Serve', text: 'serve' }],
    })
    expect(flow('cup.fill')).toMatchObject({ revision: 1, context: { added: [] } })
    expect(served).toEqual([])
  })

  test('several are equally likely: what all leave out is said once, the rest in each answer', async () => {
    const menu = {
      label: 'Browse Menu',
      description: 'See the drinks on the menu',
      intentId: 'menu.browse',
    }
    const { prompt } = cupsWith({}, both(['cinnamon'], ['cinnamon']), both(['tea'], []))
    expect((await prompt()).question).toMatchObject({
      message: 'I do not know what to do with "cinnamon". Which of these do you mean?',
      options: [{ description: 'Fill Cup, with drink "chai"' }, menu],
    })
    expect((await prompt()).question).toMatchObject({
      message: 'Which of these do you mean?',
      options: [{ description: 'Fill Cup, with drink "chai". Without "tea"' }, menu],
    })
  })

  test('below the own minimum of the intent, and above the general one', async () => {
    const { prompt, open } = cupsWith(
      { minimumConfidence: 0.85 },
      found({ confidence: 0.7 }, chai),
      found({ confidence: 0.4 }, chai),
      found({ confidence: 0.85 }, chai),
      { type: 'event', event: { type: 'ADD', what: 'foam' }, confidence: 0.7 },
      { type: 'event', event: { type: 'ADD', what: 'foam' }, confidence: 0.4 },
    )
    expect((await prompt()).question).toEqual({
      message: 'Do you want to open Fill Cup?',
      options: [
        {
          label: 'Fill Cup',
          description: 'Fill Cup, with drink "chai"',
          intentId: 'cup.fill',
          entities: chai,
        },
      ],
    })
    expect((await prompt()).texts).toEqual([isLost])
    expect((await prompt()).changed).toMatchObject([{ intentId: 'cup.fill' }])
    await open('cup.fill')
    expect((await prompt()).question).toEqual({
      message: 'Do you want to do this in Fill Cup?',
      options: [{ label: 'Add: foam', text: 'add foam' }],
    })
    expect((await prompt()).texts).toEqual([isLost])
  })

  test('the answer says what an event would leave out, when that is no question by itself', async () => {
    const { prompt, open } = cupsWith(
      { minimumConfidence: 0.85, whenUnmatched: 'proceed' },
      {
        type: 'event',
        event: { type: 'ADD', what: 'foam' },
        confidence: 0.7,
        unmatched: ['cinnamon'],
      },
    )
    await open('cup.fill')
    expect((await prompt()).question).toEqual({
      message: 'Do you want to do this in Fill Cup?',
      options: [{ label: 'Add: foam', description: 'Without "cinnamon"', text: 'add foam' }],
    })
  })

  test('an own minimum of 0.3 is enough at 0.4, for a Flow, an event and what follows', async () => {
    const { prompt, open, flow } = cupsWith(
      { minimumConfidence: 0.3 },
      found({ confidence: 0.4 }),
      { type: 'event', event: { type: 'ADD', what: 'foam' }, confidence: 0.4 },
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'cup.fill', entities: chai }, confidence: 0.4 },
      found({ confidence: 0.4 }, {}, 'menu.browse'),
    )
    await prompt()
    const { instanceId } = flow('cup.fill')
    await prompt()
    expect(flow('cup.fill').context).toEqual({ added: ['foam'] })
    const followed = await prompt()
    expect(followed).toMatchObject({ isClosed: true, changed: [{ props: chai }] })
    expect(flow('cup.fill').instanceId).not.toBe(instanceId)
    await open('cup.fill')
    expect((await prompt()).texts).toEqual([isLost])
  })

  test('nothing closes before a question', async () => {
    const { prompt, open, client, flow } = cupsWith(
      { minimumConfidence: 0.6 },
      andThen(cinnamon),
      andThen({ confidence: 0.55 }),
      andThen({ confidence: 0.4 }),
      andThen({}, { drink: 'tea' }),
      andThen({ confidence: 0.6 }),
    )
    const { instanceId } = await open('order.place')
    const said: string[] = []
    const replaced: unknown[] = []
    for (let step = 0; step < 4; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one message after the other
      const { texts, question, changed, isClosed } = await prompt()
      expect({ changed, isClosed }).toEqual({ changed: [], isClosed: false })
      said.push(...texts)
      replaced.push(question?.options?.map(({ label, replaces }) => [label, replaces]))
    }
    expect(said).toEqual([
      'I do not know what to do with "cinnamon". Do you want to go on without it?',
      'Do you want to open Fill Cup?',
      isLost.replace('Fill Cup', 'Rush Order, Fill Cup'),
      'Which drink: mocha, chai?',
    ])
    // The answer closes what the user gave up for it
    expect(replaced).toEqual([
      [['Go On Without It', instanceId]],
      [['Fill Cup', instanceId]],
      undefined,
      [
        ['mocha', instanceId],
        ['chai', instanceId],
      ],
    ])
    await client.invoke('cup.fill', { drink: 'mocha' }, { replaces: instanceId })
    expect(client.getState().flows).toMatchObject([{ intentId: 'cup.fill' }])

    await client.dismiss(flow('cup.fill').instanceId)
    await open('order.place')
    expect(await prompt()).toMatchObject({ isClosed: true, changed: [{ intentId: 'cup.fill' }] })
  })

  test('what follows is as sure as the closing, unless it says so itself', async () => {
    const { prompt, open } = cupsWith(
      {},
      { ...andThen({}), confidence: 0.4 },
      { ...andThen({ confidence: 0.6 }), confidence: 0.4 },
    )
    await open('menu.browse')
    expect((await prompt()).texts).toEqual([isLost])
    expect(await prompt()).toMatchObject({ isClosed: true, changed: [{ intentId: 'cup.fill' }] })
  })

  test('closing alone needs the general minimum', async () => {
    const { prompt, open } = cupsWith(
      {},
      { type: 'dismiss', confidence: 0.4 },
      { type: 'dismiss', confidence: 0.5 },
    )
    await open('cup.fill')
    expect((await prompt()).texts).toEqual([isLost])
    expect((await prompt()).texts).toEqual(['I closed Fill Cup.'])
  })

  test('with proceed the framework says nothing, and the hydrator has the words', async () => {
    const { prompt, hydrated } = cupsWith({ whenUnmatched: 'proceed' }, found(cinnamon, chai))
    expect(await prompt()).toMatchObject({ texts: [], changed: [{ intentId: 'cup.fill' }] })
    expect(hydrated).toEqual([['cinnamon']])
  })
})

describe('Flows that stay open beside each other', () => {
  const events = { RATE: z.object({ stars: z.int().min(1).max(5) }) }
  const flow = defineFlow({
    intentId: 'note.show',
    meta: { title: 'Show Note', description: 'Shows a note' },
    entities: z.object({ id: z.string() }),
    schema: z.object({ id: z.string() }),
    events,
    machine: setup({
      types: {} as { context: { stars: number }; events: EventUnion<typeof events> },
    }).createMachine({
      context: { stars: 0 },
      initial: 'shown',
      states: {
        shown: { on: { RATE: { actions: assign({ stars: ({ event }) => event.stars }) } } },
      },
    }),
  })
  const openNotes = (...answers: MatchResult[]) => {
    const shop = answering(answers, {
      extraFlows: [
        {
          flow,
          intent: defineIntent({ flow, examples: ['Show the note'] }),
          hydrator: defineHydrator({
            flow,
            hydrate: ({ entities: { id } }) => ({ id }),
            instanceKey: ({ id }) => id,
          }),
        },
      ],
    })
    return {
      ...shop,
      show: (id: string) => shop.open('note.show', { id }),
      ask: () => shop.prompt('five stars'),
    }
  }

  test('the matcher hears which of them a new one would replace', async () => {
    const { show, ask, inputs, client } = openNotes({ type: 'reply', text: 'Fine.' })
    await Promise.all([show('a'), show('a')])
    await ask()
    expect(client.getState().flows).toHaveLength(1)
    expect(inputs[0]?.activeFlow).toMatchObject({ intentId: 'note.show', isReplaceable: true })
    expect(inputs[0]).not.toHaveProperty('otherFlows')
  })

  test('words for an older one bring it to the end', async () => {
    const event = { type: 'RATE', stars: 5 }
    const { show, ask, inputs, client } = openNotes({ type: 'event', event, instanceId: 'id_1' })
    const older = await show('a')
    const last = await show('b')
    expect(older.instanceId).toBe('id_1')
    expect((await ask()).changed).toMatchObject([{ instanceId: 'id_1', context: { stars: 5 } }])
    expect(inputs[0]).toMatchObject({
      activeFlow: { instanceId: last.instanceId },
      otherFlows: [{ instanceId: older.instanceId }],
    })
    const { messages, flows } = client.getState()
    expect(messages).toMatchObject([
      { id: last.instanceId, role: 'flow' },
      { role: 'user' },
      { id: 'id_1#2', role: 'flow', instanceId: 'id_1' },
    ])
    expect(flows.map(({ instanceId }) => instanceId)).toEqual([last.instanceId, 'id_1'])
  })

  test('an id that the matcher made up is refused', async () => {
    const event = { type: 'RATE', stars: 5 }
    const { show, ask } = openNotes({ type: 'event', event, instanceId: 'nobody' })
    await show('a')
    expect(await ask()).toMatchObject({
      changed: [],
      texts: ['There is nothing open to do that in.'],
    })
  })

  test.each([
    [6, 'The stars can be at most 5.'],
    [0, 'The stars must be at least 1.'],
  ])('a number out of range (%i) is answered with the limit', async (stars, message) => {
    const { show, ask } = openNotes({ type: 'event', event: { type: 'RATE', stars } })
    await show('a')
    expect((await ask()).question).toEqual({ message, field: 'stars' })
  })
})

/** A Flow whose input is checked as a whole */
function parcelWith(check: (entities: z.ZodObject) => z.ZodObject) {
  const flow = defineFlow({
    intentId: 'parcel.send',
    meta: { title: 'Send Parcel', description: 'Send a parcel' },
    entities: check(z.object({ weight: z.number().optional(), isFragile: z.boolean().optional() })),
    schema: z.object({}),
    machine: setup({}).createMachine({ initial: 'open', states: { open: {} } }),
  })
  return { flow, intent: defineIntent({ flow, examples: ['Send a parcel'] }) }
}

test.each<[{ path?: string[] }, object]>([
  [{}, {}],
  [{ path: ['weight'] }, { field: 'weight' }],
])("a rule of the application is told in the application's words (%o)", async (where, field) => {
  const message = 'A heavy parcel cannot be fragile.'
  const parcel = parcelWith((entities) => entities.refine(() => false, { message, ...where }))
  const { prompt } = answering([found({}, { weight: 20 }, 'parcel.send')], { extraFlows: [parcel] })
  expect((await prompt('send it')).question).toEqual({ message, ...field })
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

describe('with keywords alone', () => {
  test.each(unsure)('"%s" is a question back, and nothing happens', async (text) => {
    const { client, open, shop, flow } = createShopClient({ matcher: keywordMatcher() })
    await open('order.place')
    await client.prompt(text)
    expect(client.getState().clarification).toBeDefined()
    expect(shop.placed).toEqual([])
    expect(flow('order.place')).toMatchObject({ revision: 1, state: 'review' })
  })

  test('"never mind" keeps the open Flow until what follows is clear', async () => {
    const { client, open } = createShopClient({ matcher: keywordMatcher() })
    const { instanceId } = await open('menu.browse')
    await client.prompt('never mind, order a latte with cinnamon')
    const { clarification, flows } = client.getState()
    expect(clarification).toMatchObject({
      message: 'I do not know what to do with "cinnamon". Do you want to go on without it?',
      options: [
        {
          label: 'Go On Without It',
          description: 'Place Order, with drink "latte"',
          replaces: instanceId,
        },
        { label: 'Track Order', replaces: instanceId },
      ],
    })
    expect(flows).toMatchObject([{ instanceId, status: 'active', revision: 1 }])
  })
})

test('does nothing with an action below the minimum confidence', async () => {
  const { prompt, open, shop, client } = answering(
    [
      { type: 'event', event: { type: 'CONFIRM' }, confidence: 0.4 },
      { type: 'dismiss', confidence: 0.4 },
    ],
    {},
  )
  await open('order.place')
  for (const text of ['confirm', 'close']) {
    // oxlint-disable-next-line no-await-in-loop -- one message after the other
    const { texts, question, changed } = await prompt(text)
    expect(texts).toEqual([expect.stringContaining('I am not sure what you mean.')])
    expect({ question, changed }).toEqual({ question: undefined, changed: [] })
  }
  expect(client.getState().flows).toHaveLength(1)
  expect(shop.placed).toEqual([])
})
