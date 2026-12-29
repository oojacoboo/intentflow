import { describe, expect, test, vi } from 'vitest'
import { assign, setup } from 'xstate'
import * as z from 'zod'
import { defineFlow, type EventUnion } from '../index.ts'
import {
  defineEventHandlers,
  defineIntent,
  HydrationError,
  keywordMatcher,
  type MatchResult,
  type Reading,
} from '../runtime.ts'
import { createShopClient, scriptedMatcher, type ShopClientOptions } from './testing/client.ts'
import { openAnswer, settled } from './testing/engine.ts'
import {
  findsNothing,
  machineFlow,
  picking,
  seatRegistrations,
  waitsFor,
} from './testing/machines.ts'
import { counterRegistration, cupRegistration } from './testing/registry.ts'

/** A shop whose matcher gives these answers in turn, and what each message led to */
function answering(answers: Parameters<typeof scriptedMatcher>, options: ShopClientOptions = {}) {
  const { inputs, matcher } = scriptedMatcher(...answers)
  const shop = createShopClient({ ...options, matcher })
  const { client } = shop
  const prompt = async (text = 'hello') => {
    const before = client.getState()
    const said = shop.texts().length
    await client.prompt(text)
    const { clarification, errors, flows, toolCalls } = client.getState()
    return {
      texts: shop.texts().slice(said),
      question: clarification,
      error: errors[''],
      changed: flows.filter((flow) => !before.flows.includes(flow)),
      calls: toolCalls.slice(before.toolCalls.length),
    }
  }
  return { ...shop, inputs, prompt }
}

const candidates = (...list: [intentId: string, confidence: number, entities?: object][]) =>
  ({
    type: 'candidates',
    candidates: list.map(([intentId, confidence, entities = {}]) => ({
      intentId,
      confidence,
      entities: { ...entities },
    })),
  }) satisfies MatchResult

const eventOf = (type: string, more: object = {}, reading: Reading = {}): MatchResult => ({
  type: 'event',
  event: { type, ...more },
  ...reading,
})
const reply = { type: 'reply', text: 'ok' } as const

describe('one clear candidate', () => {
  test('starts the Flow, and shows it as a tool call', async () => {
    const { client, prompt, inputs, flow } = answering([
      reply,
      candidates(['order.place', 0.9, { drink: 'latte', size: null }]),
    ])
    await client.prompt('hi')
    const { calls } = await prompt('  a latte ')
    const { instanceId } = flow('order.place')
    expect(calls).toEqual([
      {
        id: expect.any(String),
        name: 'order_place',
        input: { drink: 'latte' },
        status: 'done',
        result: { instanceId, state: 'review', confidence: 0.9 },
        messageId: client.getState().messages.findLast(({ role }) => role === 'user')!.id,
      },
    ])
    expect(inputs[1]).toMatchObject({
      text: 'a latte',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'ok' },
      ],
    })
    expect(inputs[1]).not.toHaveProperty('activeFlow')
    expect(inputs[1]?.tools.map(({ name }) => name)).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
    ])
  })

  test('the keyword matcher does it end to end', async () => {
    const { client, flow } = createShopClient({ matcher: keywordMatcher() })
    await client.prompt('Order two espressos')
    expect(flow('order.place').props).toMatchObject({ quantity: 2, drinks: [{ id: 'espresso' }] })
    await client.prompt('yes, place it')
    expect(flow('order.place').state).toBe('confirmed')
  })

  test('offers only what the session may use', async () => {
    const { prompt, inputs, errors } = answering(
      [candidates(['order.place', 1], ['menu.browse', 0.7])],
      { session: {} },
    )
    const { changed } = await prompt('a latte')
    expect(inputs[0]?.tools.map(({ intentId }) => intentId)).not.toContain('order.place')
    // Even a matcher that names it anyway does not get it
    expect(changed.map(({ intentId }) => intentId)).toEqual(['menu.browse'])
    expect(errors[0]?.info.operation).toBe('prompt')
  })

  test('a Flow that cannot open leaves a call that failed', async () => {
    const { prompt, shop } = answering([candidates(['menu.browse', 0.9])])
    shop.readMenu = () => {
      throw new Error('no menu')
    }
    const { calls, error } = await prompt('menu')
    expect(calls).toMatchObject([
      { status: 'failed', result: { error: { code: 'HYDRATION_FAILED' } } },
    ])
    expect(error?.code).toBe('HYDRATION_FAILED')
  })
})

describe('questions back to the user', () => {
  test('candidates within 0.1 of the best, three at most', async () => {
    const { prompt } = answering([
      candidates(
        ['order.track', 0.8],
        ['order.place', 0.9, { drink: 'latte' }],
        ['menu.browse', 0.85],
      ),
      candidates(['order.place', 0.9], ['menu.browse', 0.79]),
    ])
    const { question, texts, changed } = await prompt('coffee')
    expect(question).toEqual({
      message: 'Which of these do you mean?',
      options: [
        {
          label: 'Place Order',
          description: 'Place Order, with drink "latte"',
          intentId: 'order.place',
          entities: { drink: 'latte' },
        },
        {
          label: 'Browse Menu',
          description: 'See the drinks on the menu',
          intentId: 'menu.browse',
        },
        { label: 'Track Order', description: 'Show where an order is', intentId: 'order.track' },
      ],
    })
    // It is said too, so that it stays in the feed when it has been answered
    expect(texts).toEqual(['Which of these do you mean?'])
    expect(changed).toEqual([])
    expect((await prompt('coffee')).changed).toHaveLength(1)
  })

  test('never more than three answers', async () => {
    const { prompt, open } = answering([
      candidates(
        ['order.track', 0.9],
        ['order.place', 0.9],
        ['menu.browse', 0.9],
        ['order.rush', 0.9],
      ),
    ])
    await open('order.place')
    expect((await prompt('coffee')).question?.options).toHaveLength(3)
  })

  test('a Flow named twice is no question', async () => {
    const { prompt } = answering([
      candidates(['menu.browse', 0.85], ['menu.browse', 0.9], ['order.place', 0.5]),
    ])
    const { question, changed } = await prompt('menu')
    expect(question).toBeUndefined()
    expect(changed).toMatchObject([{ intentId: 'menu.browse' }])
  })

  test('a missing entity', async () => {
    const { prompt, errors } = answering([candidates(['order.track', 0.9])])
    const { question, calls } = await prompt('track')
    expect(question).toEqual({ message: 'Please tell me the order id.', field: 'orderId' })
    expect(calls).toEqual([])
    expect(errors).toEqual([])
  })

  test('a wrong entity, with its values to choose from', async () => {
    const { prompt } = answering([
      {
        type: 'candidates',
        candidates: [
          {
            intentId: 'order.place',
            confidence: 0.9,
            entities: { drink: 'latte', size: 'huge' },
            unmatched: ['cinnamon'],
          },
        ],
      },
    ])
    expect((await prompt('a huge latte with cinnamon')).question).toEqual({
      message: 'Which size: small, medium, large?',
      field: 'size',
      options: ['small', 'medium', 'large'].map((size) => ({
        label: size,
        description: `Place Order, with drink "latte", size "${size}". Without "cinnamon"`,
        intentId: 'order.place',
        entities: { drink: 'latte', size },
      })),
    })
  })

  test('two that are 0.1 apart, although the sum comes out above that', async () => {
    const { prompt } = answering([candidates(['order.place', 0.8], ['menu.browse', 0.7])])
    expect((await prompt('coffee')).question?.message).toBe('Which of these do you mean?')
  })

  test("the matcher's own question", async () => {
    const clarify = { message: 'Hot or iced?' }
    const { prompt } = answering([{ type: 'clarify', clarify }])
    expect((await prompt('latte')).question).toEqual(clarify)
  })
})

describe('text replies', () => {
  const capabilities =
    'I am not sure what you mean. I can help with: Place Order, Browse Menu, Track Order.'

  test.each([
    ['low confidence', candidates(['order.place', 0.49])],
    ['no candidate', candidates()],
    ['a confidence that is no number', candidates(['order.place', NaN])],
    ['an empty reply', { type: 'reply', text: ' ' } as const],
  ])('%s lists what is possible', async (_, answer) => {
    const { prompt } = answering([answer])
    expect(await prompt('blah')).toEqual({
      texts: [capabilities],
      question: undefined,
      error: undefined,
      changed: [],
      calls: [],
    })
  })

  test('the thresholds can be set', async () => {
    const { prompt } = answering([candidates(['menu.browse', 0.31], ['order.place', 0.3])], {
      minimumConfidence: 0.3,
      ambiguityMargin: 0,
    })
    expect((await prompt('x')).changed).toHaveLength(1)
  })

  test("the matcher's own reply", async () => {
    const { prompt } = answering([{ type: 'reply', text: 'Hello!' }])
    expect((await prompt('hi')).texts).toEqual(['Hello!'])
  })

  test('a matcher that throws is reported, and the user reads a plain sentence', async () => {
    const cause = new Error('model key sk-123 is invalid')
    const { prompt, errors, client } = answering([cause])
    expect((await prompt('hi')).texts).toEqual([
      'Sorry, I could not work out what you mean just now. Please try again.',
    ])
    expect(JSON.stringify(client.getState())).not.toContain('sk-123')
    expect(errors).toMatchObject([{ error: { cause }, info: { operation: 'prompt' } }])
  })
})

const nothingToShow = (options?: ConstructorParameters<typeof HydrationError>[1]) => () => {
  throw new HydrationError('There is no menu today', options)
}

describe('a HydrationError', () => {
  test('with a suggestion becomes text and an offer', async () => {
    const { prompt, shop, errors } = answering([candidates(['menu.browse', 0.9])])
    shop.readMenu = nothingToShow({ suggest: 'order.track' })
    const { texts, question, error } = await prompt('menu')
    expect(error).toBeUndefined()
    expect(texts).toEqual(['There is no menu today', 'Would you like to open Track Order instead?'])
    expect(question).toEqual({
      message: 'Would you like to open Track Order instead?',
      options: [{ label: 'Track Order', intentId: 'order.track' }],
    })
    expect(errors).toEqual([])
  })

  test('outside a prompt, the suggestion is a way to recover', async () => {
    const { client, shop, lastError } = answering([])
    shop.readMenu = nothingToShow({ suggest: 'order.track' })
    await client.invoke('menu.browse')
    expect(lastError()).toMatchObject({
      code: 'HYDRATION_FAILED',
      message: 'There is no menu today',
      recovery: [{ type: 'invoke', label: 'Track Order', intentId: 'order.track' }],
    })
  })
})

describe('the active Flow', () => {
  test('is described to the matcher', async () => {
    const { prompt, inputs, open } = answering([reply])
    const { instanceId } = await open('order.place')
    await prompt()
    expect(inputs[0]?.activeFlow).toMatchObject({
      instanceId,
      intentId: 'order.place',
      title: 'Place Order',
      state: 'review',
      props: { drinks: [{ id: 'latte' }], paymentMethods: [{ id: 'visa' }, { id: 'cash' }] },
      context: { paymentId: 'visa', size: 'medium' },
      dismissable: true,
    })
    expect(inputs[0]?.activeFlow?.events).toContainEqual({ type: 'CONFIRM' })
    expect(inputs[0]?.activeFlow?.events[0]).toMatchObject({
      type: 'SELECT_PAYMENT',
      inputSchema: { required: ['id'] },
    })
    expect(inputs[0]?.tools.map(({ intentId }) => intentId)).toContain('order.rush')
  })

  test('is described without the title of an event, which is for the user', async () => {
    const PICK = z.object({}).meta({ title: 'Take this seat' })
    const flow = { ...machineFlow('seat.pick', picking).flow, events: { PICK } }
    const intent = defineIntent({ flow, examples: ['Pick a seat'] })
    const { prompt, inputs, open } = answering([reply], { extraFlows: [{ flow, intent }] })
    await open('seat.pick')
    await prompt()
    expect(inputs[0]?.activeFlow?.events).toEqual([{ type: 'PICK' }])
    expect(JSON.stringify(inputs[0])).not.toContain('Take this seat')
  })

  test('is not described when the user may no longer use it', async () => {
    const texts = new Map<string, string>()
    const storage = {
      getItem: (key: string) => texts.get(key) ?? null,
      setItem: (key: string, text: string) => void texts.set(key, text),
      removeItem: (key: string) => void texts.delete(key),
    }
    await createShopClient({ storage }).open('order.place')
    await settled()
    const { prompt, inputs, flow } = answering([reply, { type: 'dismiss' }], {
      storage,
      session: {},
      firstId: 100,
    })
    await prompt('thanks')
    expect(inputs[0]).not.toHaveProperty('activeFlow')
    expect((await prompt('close it')).texts).toEqual(['There is nothing open to close.'])
    expect(flow('order.place').status).toBe('active')
  })

  test('is the child while a parent waits for it, and the last one in the feed otherwise', async () => {
    const { prompt, inputs, open, send } = answering([reply, reply])
    const parent = await open('order.place')
    await open('order.track', { orderId: 'a' })
    // A press changes nothing in the order
    await send(parent.instanceId, { type: 'SELECT_PAYMENT', id: 'cash' })
    await prompt()
    await send(parent.instanceId, 'ADD_ITEM')
    await prompt()
    expect(inputs.map(({ activeFlow }) => activeFlow?.intentId)).toEqual([
      'order.track',
      'menu.browse',
    ])
    expect(inputs[1]?.activeFlow?.parent).toEqual({
      intentId: 'order.place',
      title: 'Place Order',
    })
  })

  test('a finished Flow is not active', async () => {
    const { prompt, inputs, open, send } = answering([reply])
    await send((await open('order.place')).instanceId, 'CONFIRM')
    await prompt()
    expect(inputs[0]?.activeFlow).toBeUndefined()
  })

  test('takes an event, with the same checks as a click', async () => {
    const { prompt, open, shop, flow, errors } = answering([
      eventOf('SELECT_PAYMENT'),
      eventOf('SELECT_PAYMENT', { id: 'cash' }),
      eventOf('SUCCESS', { orderId: 'forged' }),
      eventOf('RETRY'),
      eventOf('CONFIRM'),
    ])
    await open('order.place')
    expect((await prompt('change payment')).question).toEqual({
      message: 'Please tell me the id.',
      field: 'id',
    })
    await prompt('cash')
    expect(flow('order.place').context).toMatchObject({ paymentId: 'cash' })
    const forged = await prompt('done')
    expect(forged.changed).toEqual([])
    expect(forged.texts).toEqual(['That is not possible in Place Order.'])
    expect(errors).toHaveLength(1)
    expect((await prompt('again')).error?.code).toBe('INVALID_TRANSITION')
    await prompt('yes')
    expect(flow('order.place').state).toBe('confirmed')
    expect(shop.placed).toHaveLength(1)
  })

  test('takes null in an event for "not mentioned", where the field cannot be null', async () => {
    const received: unknown[] = []
    const events = {
      ADD_NOTE: z.object({
        text: z.string(),
        author: z.string().optional(),
        table: z.string().nullable().optional(),
      }),
    }
    const flow = defineFlow({
      intentId: 'note.write',
      meta: { title: 'Write Note', description: 'Write a note' },
      schema: z.object({}),
      events,
      machine: setup({ types: {} as { events: EventUnion<typeof events> } }).createMachine({
        initial: 'open',
        states: { open: { on: { ADD_NOTE: { actions: assign({}) } } } },
      }),
    })
    const { prompt, open } = answering(
      [
        eventOf('ADD_NOTE', { text: 'Hi', author: null, table: null }),
        eventOf('ADD_NOTE', { text: null, author: null }),
      ],
      {
        extraFlows: [
          {
            flow,
            intent: defineIntent({ flow, examples: ['Write a note'] }),
            handlers: defineEventHandlers({
              flow,
              handlers: { ADD_NOTE: ({ event }) => void received.push(event) },
            }),
          },
        ],
      },
    )
    await open('note.write')
    expect((await prompt()).error).toBeUndefined()
    expect(received).toEqual([{ type: 'ADD_NOTE', text: 'Hi', table: null }])
    expect((await prompt()).question).toEqual({
      message: 'Please tell me the text.',
      field: 'text',
    })
  })

  test('is dismissed, alone or for another request', async () => {
    const { prompt, open, feed } = answering([
      { type: 'dismiss' },
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'menu.browse', entities: {} } },
      { type: 'dismiss' },
      eventOf('CONFIRM'),
      { type: 'dismiss' },
    ])
    await open('order.track', { orderId: '7' })
    expect((await prompt('close it')).texts).toEqual(['I closed Track Order.'])

    await open('order.track', { orderId: '7' })
    const moved = await prompt('never mind, the menu')
    expect(moved.changed).toMatchObject([{ intentId: 'menu.browse' }])
    expect(feed()).toEqual([
      '> close it',
      'I closed Track Order.',
      '> never mind, the menu',
      '[menu.browse browsing]',
    ])
    await prompt('close it')
    expect((await prompt('yes')).texts).toEqual(['There is nothing open to do that in.'])
    expect((await prompt('close it')).texts).toEqual(['There is nothing open to close.'])
  })

  test('a Flow that needs the closed one does not start after it', async () => {
    const { prompt, open, errors, client } = answering([
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'order.rush', entities: {} } },
    ])
    await open('order.place')
    expect((await prompt('never mind, rush it, hurry')).texts).toEqual([
      'I closed Place Order. Rush Order is not possible without it.',
    ])
    expect(client.getState().flows).toEqual([])
    expect(errors).toEqual([])
  })

  test('one that cannot be dismissed stays, and nothing else starts', async () => {
    const { prompt, open, client } = answering([
      // oxlint-disable-next-line unicorn/no-thenable -- plain data
      { type: 'dismiss', then: { intentId: 'menu.browse', entities: {} } },
    ])
    await open('order.rush')
    expect((await prompt('never mind')).error?.code).toBe('INVALID_EVENT')
    expect(client.getState().flows).toHaveLength(1)
  })
})

const confirming = (options?: ShopClientOptions, count = 1) =>
  answering(
    Array.from({ length: count }, () => eventOf('CONFIRM')),
    options,
  )

describe('an event with consequences needs the Flow as the user saw it', () => {
  const leftToUser = 'Please look at Place Order and confirm it there.'

  test('and goes ahead when they did', async () => {
    const { prompt, open, shop } = confirming()
    await open('order.place')
    await prompt('confirm')
    expect(shop.placed).toHaveLength(1)
  })

  test('and is left to them when it changed after they wrote', async () => {
    const { promptBefore, open, send, shop, texts, flow, prompt, lastError } = confirming({}, 2)
    const { instanceId } = await open('order.place')
    await promptBefore(() => send(instanceId, { type: 'SET_SIZE', size: 'large' }), 'confirm')
    expect(texts()).toEqual([leftToUser])
    expect(flow('order.place')).toMatchObject({ state: 'review', context: { size: 'large' } })
    expect(lastError()).toBeUndefined()

    await prompt('confirm')
    expect(shop.placed).toHaveLength(1)
  })

  test('and is left to them when it changed while the matcher worked', async () => {
    let instanceId = ''
    const { open, send, prompt, shop } = answering([
      async () => {
        await send(instanceId, { type: 'SET_SIZE', size: 'large' })
        return eventOf('CONFIRM')
      },
    ])
    ;({ instanceId } = await open('order.place'))
    expect((await prompt('confirm')).texts).toEqual([leftToUser])
    expect(shop.placed).toEqual([])
  })

  test('unless consequentialEvents is "always"', async () => {
    const { promptBefore, open, shop } = confirming({ consequentialEvents: 'always' })
    await promptBefore(() => open('order.place'), 'confirm')
    expect(shop.placed).toHaveLength(1)
  })

  test('and "never" leaves it to them even then', async () => {
    const { prompt, open, shop } = confirming({ consequentialEvents: 'never' })
    await open('order.place')
    expect((await prompt('confirm')).texts).toEqual([leftToUser])
    expect(shop.placed).toEqual([])
  })

  test('and one without consequences does not', async () => {
    const { promptBefore, open, flow } = answering([eventOf('SET_SIZE', { size: 'large' })])
    await promptBefore(() => open('order.place'), 'large')
    expect(flow('order.place').context).toMatchObject({ size: 'large' })
  })

  test('and so does closing a child whose parent has a handler for that', async () => {
    const release = vi.fn<() => void>()
    const { promptBefore, open, texts, prompt, find, client } = answering(
      [
        { type: 'dismiss' },
        // oxlint-disable-next-line unicorn/no-thenable -- plain data
        { type: 'dismiss', then: { intentId: 'menu.browse', entities: {} } },
        { type: 'dismiss' },
      ],
      {
        extraFlows: [
          machineFlow(
            'seat.hold',
            { asking: waitsFor('seat.pick', 'idle'), idle: {} },
            { onChildEnd: release },
          ),
          machineFlow('seat.pick', picking),
        ],
      },
    )
    const leftToUserToo = 'Please look at seat.pick and confirm it there.'
    await promptBefore(() => open('seat.hold'), 'close it')
    expect(texts()).toEqual([leftToUserToo])
    await client.dismiss(find('seat.hold')!.instanceId)

    await promptBefore(() => open('seat.hold'), 'never mind, the menu')
    expect(texts()).toEqual([leftToUserToo, leftToUserToo])
    expect(find('menu.browse')).toBeUndefined()
    expect(release).not.toHaveBeenCalled()

    expect((await prompt('close it')).texts).toEqual(['I closed seat.pick.'])
    expect(release).toHaveBeenCalledTimes(1)
  })

  test('and so does a Flow that would take the place of such a child', async () => {
    const release = vi.fn<() => void>()
    const { promptBefore, open, texts, find } = answering([candidates(['gift.choose', 1])], {
      extraFlows: [
        machineFlow(
          'seat.hold',
          { asking: waitsFor('seat.pick', 'idle'), idle: {} },
          { onChildEnd: release },
        ),
        machineFlow('seat.pick', picking, { displayMode: 'modal' }),
        machineFlow('gift.choose', picking, { displayMode: 'modal' }),
      ],
    })
    await promptBefore(() => open('seat.hold'), 'a gift')
    expect(texts()).toEqual(['Please look at seat.pick and confirm it there.'])
    expect(find('gift.choose')).toBeUndefined()
    expect(release).not.toHaveBeenCalled()
  })

  test('and is asked about again when its turn comes, for a Flow that opened in the meantime', async () => {
    const release = vi.fn<() => void>()
    const { promise, answer } = openAnswer()
    const { client, open, find, lastError } = answering([candidates(['gift.choose', 1])], {
      extraFlows: [
        ...seatRegistrations(release, { displayMode: 'modal' }),
        machineFlow('gift.choose', picking, { displayMode: 'modal', hydrate: () => promise }),
      ],
    })
    const prompted = client.prompt('a gift')
    await settled()
    await open('seat.hold')
    answer(undefined)
    await prompted
    expect(lastError()?.code).toBe('STATE_CONFLICT')
    expect(find('seat.pick')).toBeDefined()
    expect(find('gift.choose')).toBeUndefined()
    expect(release).not.toHaveBeenCalled()
  })

  test('and is asked about again when its turn comes, for a parent that changed', async () => {
    const release = vi.fn<() => void>()
    const { promise, answer } = openAnswer()
    const { client, open, find, lastError } = answering([eventOf('PICK')], {
      extraFlows: seatRegistrations(release, { onNote: () => promise }),
    })
    const { instanceId } = await open('seat.hold')
    const noting = client.send(instanceId, 'NOTE')
    const prompted = client.prompt('that one')
    await settled()
    answer(undefined)
    await Promise.all([noting, prompted])
    expect(lastError()?.code).toBe('STATE_CONFLICT')
    expect(find('seat.pick')?.state).toBe('picking')
    expect(release).not.toHaveBeenCalled()
  })

  test("and the matcher's own question does not offer to close what they have not seen", async () => {
    const release = vi.fn<() => void>()
    const child = { instanceId: '' }
    const shop = answering(
      [
        () => ({
          type: 'clarify',
          clarify: {
            message: 'Do you want to open Browse Menu?',
            options: [{ label: 'Menu', intentId: 'menu.browse', replaces: child.instanceId }],
          },
        }),
      ],
      { extraFlows: seatRegistrations(release) },
    )
    await shop.promptBefore(async () => {
      await shop.open('seat.hold')
      child.instanceId = shop.flow('seat.pick').instanceId
    }, 'never mind, is there a menu?')
    expect(shop.texts()).toEqual(['Please look at seat.pick and confirm it there.'])
    expect(shop.client.getState().clarification).toBeUndefined()
  })

  test('and neither does a question about what follows a dismissal', async () => {
    const { promptBefore, open, texts, client } = answering(
      [
        {
          type: 'dismiss',
          // oxlint-disable-next-line unicorn/no-thenable -- plain data
          then: { intentId: 'order.place', entities: { drink: 'latte' }, unmatched: ['cinnamon'] },
        },
      ],
      { extraFlows: seatRegistrations(() => {}) },
    )
    await promptBefore(() => open('seat.hold'), 'never mind, a latte with cinnamon')
    expect(texts()).toEqual(['Please look at seat.pick and confirm it there.'])
    expect(client.getState().clarification).toBeUndefined()
  })

  test.each(['shown', 'always'] as const)(
    'and with "%s", one that waits behind a press is dropped when that has changed the Flow',
    async (consequentialEvents) => {
      const { registration, work } = counterRegistration()
      const { client, open } = answering([eventOf('SAVE')], {
        extraFlows: [registration],
        consequentialEvents,
      })
      const { instanceId } = await open('counter.run')
      const saving = client.send(instanceId, 'SAVE')
      const prompted = client.prompt('save it')
      await settled()
      work.finish()
      await saving
      await settled()
      expect(work.calls).toHaveLength(1)
      await prompted
    },
  )

  test('and a Flow that sets something off as it opens is offered, for the user to press', async () => {
    const refund = vi.fn<() => void>()
    const { prompt, client } = answering([candidates(['refund.run', 1])], {
      extraFlows: [
        machineFlow(
          'refund.run',
          { asking: waitsFor('reason.ask', 'idle'), idle: {} },
          { onChildEnd: refund },
        ),
        machineFlow('reason.ask', picking, { hydrate: findsNothing }),
      ],
    })
    const { question } = await prompt('a refund')
    expect(question).toEqual({
      message: 'Do you want to open refund.run?',
      options: [{ label: 'refund.run', description: 'refund.run', intentId: 'refund.run' }],
    })
    expect(client.getState().flows).toEqual([])
    await client.invoke(question!.options![0]!.intentId!)
    expect(refund).toHaveBeenCalledTimes(1)
  })
})

test('a dismissal is not applied to what the user changed while the matcher worked', async () => {
  let instanceId = ''
  const { open, send, prompt, flow } = answering([
    async () => {
      await send(instanceId, { type: 'SET_SIZE', size: 'large' })
      return { type: 'dismiss' }
    },
  ])
  ;({ instanceId } = await open('order.place'))
  expect((await prompt('close it')).error?.code).toBe('STATE_CONFLICT')
  expect(flow('order.place').context).toMatchObject({ size: 'large' })
})

describe('words', () => {
  test('move the Flow to the end of the feed, a press does not', async () => {
    const cup = cupRegistration()
    const { open, send, prompt, feed } = answering([eventOf('ADD', { what: 'milk' }), reply], {
      extraFlows: [cup.registration],
    })
    const { instanceId } = await open('cup.fill')
    await prompt('milk')
    expect(feed()).toEqual(['> milk', '[cup.fill filling]'])
    await prompt('thanks')
    await send(instanceId, { type: 'ADD', what: 'foam' })
    expect(feed()).toEqual(['> milk', '[cup.fill filling]', '> thanks', 'ok'])
  })

  test('leave a Flow at the end when its handler fails, with the error there', async () => {
    const { registration, work } = counterRegistration()
    const { open, prompt, feed, client } = answering([eventOf('SAVE')], {
      extraFlows: [registration],
    })
    const { instanceId } = await open('counter.run')
    const prompted = prompt('save it')
    await vi.waitFor(() => expect(work.calls).toHaveLength(1))
    // It stands there from the start
    expect(feed()).toEqual(['> save it', '[counter.run counting]'])
    work.fail(new Error('no connection'))
    await prompted
    expect(feed()).toEqual(['> save it', '[counter.run counting]'])
    expect(client.getState().errors).toMatchObject({
      [instanceId]: { code: 'MUTATION_FAILED', instanceId },
    })
  })
})

test('nothing starts when the user has stopped the answer while the matcher worked', async () => {
  const { promise, answer } = openAnswer()
  let signal: AbortSignal | undefined
  const { client, feed } = answering([
    async (input) => {
      ;({ signal } = input)
      await promise
      return candidates(['menu.browse', 1])
    },
  ])
  const prompted = client.prompt('menu')
  await vi.waitFor(() => expect(signal).toBeDefined())
  const stopped = client.stop()
  expect(signal?.aborted).toBe(true)
  answer(undefined)
  await Promise.all([prompted, stopped])
  expect(feed()).toEqual(['> menu'])
  expect(client.getState()).toMatchObject({ flows: [], status: 'idle', errors: {} })
})

test.each<[string, MatchResult]>([
  ['is sent', eventOf('CONFIRM')],
  ['is changed', eventOf('SET_SIZE', { size: 'large' })],
  ['closes', { type: 'dismiss' }],
])(
  'nothing %s when the user has stopped the answer while the matcher worked',
  async (_, result) => {
    const { promise, answer } = openAnswer()
    const { client, open, shop, flow, inputs, texts } = answering([
      () => promise.then(() => result),
    ])
    await open('order.place')
    const prompted = client.prompt('go on')
    await vi.waitFor(() => expect(inputs).toHaveLength(1))
    const stopped = client.stop()
    answer(undefined)
    await Promise.all([prompted, stopped])
    expect(shop.placed).toEqual([])
    expect(flow('order.place')).toMatchObject({ state: 'review', revision: 1 })
    expect(texts()).toEqual([])
  },
)

test('nothing opens for an answer that was stopped while its Flow waited for a place', async () => {
  const { promise, answer } = openAnswer()
  const { client, open, shop } = answering([candidates(['order.place', 1])])
  shop.confirm = () => promise
  const { instanceId } = await open('order.place')
  const placing = client.send(instanceId, 'CONFIRM')
  // A second order takes the screen of the first, once that has been placed
  const prompted = client.prompt('another latte')
  await settled()
  const stopped = client.stop()
  answer({ event: { type: 'SUCCESS', orderId: 'order-9' } })
  await Promise.all([placing, prompted, stopped])
  expect(client.getState()).toMatchObject({
    flows: [{ instanceId, state: 'confirmed' }],
    errors: {},
  })
})

test('nothing is said about an event that was stopped while it waited behind a press', async () => {
  const { registration, work } = counterRegistration()
  const { client, open } = answering([eventOf('SAVE')], { extraFlows: [registration] })
  const { instanceId } = await open('counter.run')
  const saving = client.send(instanceId, 'SAVE')
  const prompted = client.prompt('save it')
  await settled()
  const stopped = client.stop()
  work.finish()
  await Promise.all([saving, prompted, stopped])
  expect(work.calls).toHaveLength(1)
  expect(client.getState().errors).toEqual({})
})

test('faults go to console.error when nobody listens', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { client } = answering([new Error('down')], { onError: undefined })
  await client.prompt('menu')
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
})
