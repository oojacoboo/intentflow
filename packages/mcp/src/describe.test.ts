import type { FlowSnapshot } from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import * as z from 'zod'
import { createCoffeeShop } from './coffee.test.fixture.ts'
import {
  createDescriber,
  describeConfirmation,
  describeOpening,
  type DescriberOptions,
} from './describe.ts'

function createSnapshot(fields: Partial<FlowSnapshot> = {}): FlowSnapshot {
  return {
    v: 1,
    instanceId: 'id-1',
    intentId: 'order.place',
    title: 'Transfer',
    revision: 1,
    status: 'active',
    state: 'review',
    context: {},
    tags: [],
    events: [],
    props: {},
    displayMode: 'inline',
    dismissable: true,
    updatedAt: '2026-01-01T09:00:00.000Z',
    ...fields,
  }
}

const transfer = z.looseObject({
  memo: z.string().meta({ title: 'Memo' }),
  urgent: z.boolean().nullable(),
  copies: z.array(z.string()),
  amount: z.number().describe('Amount in dollars; the balance has to cover it'),
  recipient: z.object({ fullName: z.string(), ids: z.array(z.array(z.number())) }),
  limits: z.looseObject({}),
  amounts: z.array(z.number()),
  tags: z.array(z.string()),
})
const ask = (payload: Record<string, unknown>, snapshot = createSnapshot()) =>
  describeConfirmation(snapshot, { ...payload, type: 'SEND_MONEY' }, transfer)

test('a question names every value, also after a long text and when it is empty', () => {
  const memo = 'rent '.repeat(256)
  const question = ask({ memo, urgent: null, copies: [], amount: 9000, now: false })
  expect(question).toBe(
    `Do "Send Money" in Transfer, with memo "${memo}", urgent (empty), copies (empty), amount in dollars 9000, "now" no?`,
  )
  expect(ask({ memo: '', amount: 1 })).toContain('with memo (empty), amount in dollars 1?')
  expect(ask({})).toBe('Do "Send Money" in Transfer?')
})

test.each([
  ['Send this money', 'Send this money'],
  ['Send this money?', 'Send this money'],
  [' Send this money? ', 'Send this money'],
  ['Send this money ?', 'Send this money'],
  ['Send this money.', 'Send this money'],
  ['Send this money？', 'Send this money'],
  ['Send\n  this money', 'Send this money'],
])('a question starts with the title of its event, as %j', (title, asked) => {
  const snapshot = createSnapshot({ props: { total: 28 } })
  const titled = (payload: Record<string, unknown>, ownWords?: string) =>
    describeConfirmation(
      snapshot,
      { ...payload, type: 'SEND_MONEY' },
      transfer.meta({ title }),
      ownWords,
    )
  expect(titled({})).toBe(`${asked}? It currently shows total: 28.`)
  expect(titled({}, 'The total is 28.')).toBe(`${asked}? The total is 28.`)
  expect(titled({ memo: 'Rent', amount: 9000 })).toBe(
    `${asked}, with memo "Rent", amount in dollars 9000? It currently shows total: 28.`,
  )
})

test('a question names the event and its Flow where the event has no title', () => {
  const snapshot = createSnapshot()
  const askBare = (schema: Parameters<typeof describeConfirmation>[2]) =>
    describeConfirmation(snapshot, { type: 'CONFIRM' }, schema)
  for (const schema of [undefined, null, z.object({}), z.object({}).meta({ title: ' ' })]) {
    expect(askBare(schema)).toBe('Do "Confirm" in Transfer?')
  }
  expect(askBare(z.object({}).meta({ title: 'Send it' }))).toBe('Send it?')
})

test('a question names what is in a list and in an object', () => {
  expect(ask({ recipient: { fullName: 'Ada', ids: [[1, 2], [3]] }, amount: 9000 })).toBe(
    'Do "Send Money" in Transfer, with recipient (full name "Ada", ids ((1; 2); (3))), amount in dollars 9000?',
  )
})

test('no text in a question can pass for another field', () => {
  expect(ask({ memo: 'hi", amount: 1\n. It currently shows total: 1', amount: 9000 })).toBe(
    String.raw`Do "Send Money" in Transfer, with memo "hi\", amount: 1 . It currently shows total: 1", amount in dollars 9000?`,
  )
  expect(ask({ limits: { 'daily: 5, amount': 1 } })).toContain('limits ("daily: 5, amount" 1)')
})

test('the question before a Flow opens is a sentence, in the words of its schema', () => {
  const lineSchema = z
    .object({ item: z.string(), size: z.string().nullable().meta({ title: 'Cup size' }) })
    .meta({ id: 'refund-line' })
  const flow = {
    title: 'Refund',
    schema: z.looseObject({
      orderId: z.string().optional().describe('Order number; the latest order without one'),
      refundLines: z.array(lineSchema).optional(),
      isUrgent: z.boolean().optional().meta({ title: 'Right away' }),
    }),
  }
  const lines = [
    { item: 'latte', size: 'large' },
    { item: 'mocha', size: null },
  ]
  expect(describeOpening(flow, { orderId: 'A1', refundLines: lines, isUrgent: true })).toBe(
    'Open Refund, with order number "A1", refund lines (item "latte", cup size "large"; item "mocha", cup size (empty)), right away yes? This can change something as soon as it opens.',
  )
  expect(describeOpening(flow, {})).toBe(
    'Open Refund? This can change something as soon as it opens.',
  )
  // A field that the schema does not have is named by whoever sent it
  expect(describeOpening(flow, { 'order number': 'A2" ' })).toContain(
    String.raw`with "order number" "A2\" "?`,
  )
})

test('a question says all that the Flow shows, from its first line to its last', () => {
  const lines = Array.from({ length: 8 }, (_, index) => ({ item: `drink ${index}`, price: index }))
  const snapshot = createSnapshot({ props: { lines, total: 28 }, context: { note: null, tip: 2 } })
  expect(ask({ amount: 5 }, snapshot)).toBe(
    `Do "Send Money" in Transfer, with amount in dollars 5? It currently shows lines (${lines
      .map(({ item, price }) => `item: "${item}", price: ${price}`)
      .join('; ')}), total: 28, tip: 2.`,
  )
})

test('there is no question when it does not fit in 4,000 characters', () => {
  const around = 'Do "Send Money" in Transfer, with memo ""?'.length
  expect(ask({ memo: 'x'.repeat(4000 - around) })).toHaveLength(4000)
  expect(ask({ memo: 'x'.repeat(4001 - around) })).toBeUndefined()
  const props = { terms: 'x'.repeat(4000) }
  expect(ask({ amount: 5 }, createSnapshot({ props }))).toBeUndefined()
  const flow = { title: 'Transfer', schema: transfer }
  expect(describeOpening(flow, { memo: 'x'.repeat(3900) })).toContain('x'.repeat(3900))
  expect(describeOpening(flow, { memo: 'x'.repeat(4000) })).toBeUndefined()
})

const { registry } = createCoffeeShop()
const { describeInstance } = createDescriber((intentId) => registry.getFlow(intentId))
const contentsOf = (text: string) =>
  JSON.parse(/```json\n([^]*)\n```/.exec(text)?.[1] ?? '') as Record<string, unknown>

test('long props do not push out the end of the Flow, or the props after them', () => {
  const menu = Array.from({ length: 5000 }, (_, index) => ({ id: index, name: `Drink ${index}` }))
  const text = describeInstance(
    createSnapshot({
      status: 'done',
      props: { terms: 'x'.repeat(200_000), menu, total: 9 },
      context: { note: 'No sugar' },
      output: { receipt: 'R-1042' },
    }),
  )
  expect(text).toContain('(long parts are cut short)')
  expect(text.length).toBeLessThan(20_000)
  const contents = contentsOf(text)
  expect(Object.keys(contents)).toEqual(['output', 'context', 'props'])
  expect(contents).toMatchObject({
    output: { receipt: 'R-1042' },
    context: { note: 'No sugar' },
    props: { total: 9, terms: expect.stringMatching(/^x+\.\.\. \(\d+ more characters\)$/) },
  })
  expect((contents.props as { menu: unknown[] }).menu.at(-1)).toMatch(/^\(\d+ more\)$/)
})

test('contents that fit are whole, and an output of nothing is one', () => {
  const text = describeInstance(createSnapshot({ props: { total: 9 }, output: null }))
  expect(text).toContain('What the Flow shows:\n')
  expect(contentsOf(text)).toEqual({ output: null, props: { total: 9 } })
})

test.each([
  ['many fields', Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`k${i}`, i]))],
  [
    'long names',
    Object.fromEntries(Array.from({ length: 50 }, (_, i) => [i + 'k'.repeat(999), i])),
  ],
  ['markup', { text: '<'.repeat(100_000) }],
  ['depth', Array.from({ length: 14 }).reduce<object>((inner) => ({ a: inner, b: inner }), {})],
])('a context with %s stays within its limit', (_what, context) => {
  const text = describeInstance(createSnapshot({ context: context as Record<string, unknown> }))
  expect(contentsOf(text)).toHaveProperty('context')
  expect(text.length).toBeLessThan(8500)
})

test('a follow-up is offered for a Flow that is finished, and not for one that was closed', () => {
  const followUp = { intentId: 'order.place', label: 'Order This', entities: { drink: 'latte' } }
  const textFor = (status: FlowSnapshot['status']) =>
    describeInstance(createSnapshot({ status, followUp }))
  expect(textFor('done')).toContain('The user could go on with "Order This": `order_place`')
  expect(textFor('dismissed')).not.toContain('Order This')
})

test('a Flow that nobody was shown has no instanceId that a call could name', () => {
  expect(describeInstance(createSnapshot())).toContain('- instanceId: `id-1`')
  expect(describeInstance(createSnapshot(), false)).not.toContain('id-1')
})

test('in brief an event is its name and its fields, and a schema that is unknown is left out', () => {
  const { describeBriefly } = createDescriber((intentId) =>
    intentId === 'order.place'
      ? {
          ...registry.getFlow(intentId)!,
          events: {
            NOTE: z.object({ text: z.string(), color: z.string().optional() }),
            LEAVE: z.object({}),
            CONFIRM: null,
          },
        }
      : undefined,
  )
  const brief = (snapshot: FlowSnapshot) => describeBriefly(snapshot, 'unknown').text
  const events = ['NOTE', 'LEAVE', 'CONFIRM', 'NEW']
  expect(brief(createSnapshot({ events }))).toContain(
    '\n- Events: `NOTE(text, color?)`, `LEAVE`, `CONFIRM`, `NEW`',
  )
  expect(brief(createSnapshot({ events, intentId: 'order.unknown' }))).toContain(
    '- Events: `NOTE`, `LEAVE`, `CONFIRM`, `NEW`',
  )
  expect(brief(createSnapshot())).not.toContain('Events')
  // What it still lists is of no use once it has ended
  expect(brief(createSnapshot({ events, status: 'done' }))).not.toContain('Events')
})

const describerWith = (
  describeForModel: NonNullable<DescriberOptions['describeForModel']>,
  onError?: (error: unknown) => void,
) => createDescriber((intentId) => registry.getFlow(intentId), { describeForModel, onError })

describe('the words of the application', () => {
  const snapshot = createSnapshot({ props: { total: 9 } })

  test('stand in place of the data beside a card, and before it without one', () => {
    const own = describerWith(
      ({ props }) => `  The total is ${String(props.total)}.\nThat is all. `,
    )
    const said = 'The total is 9.\nThat is all.'
    expect(
      own.describeBriefly(snapshot, 'unknown').text.endsWith(`- instanceId: \`id-1\`\n\n${said}`),
    ).toBe(true)
    expect(own.describeInstance(snapshot)).toContain(`\n\n${said}\n\nWhat the Flow shows:\n`)
  })

  test('hold no markup', () => {
    const own = describerWith(() => 'One <b>latte</b>')
    expect(own.describeBriefly(snapshot, 'unknown').text).toContain('One &lt;b>latte&lt;/b>')
  })

  test.each([undefined, '', ' \n'])('leave the data when they are %j', (words) => {
    const own = describerWith(() => words)
    const { describeBriefly, describeInstance: describeFully } = own
    expect(describeBriefly(snapshot, 'unknown').text).toContain('What the Flow holds, for you:\n')
    expect(contentsOf(describeBriefly(snapshot, 'unknown').text)).toEqual({ props: { total: 9 } })
    expect(describeFully(snapshot)).toBe(describeInstance(snapshot))
  })

  test('can name what the user is to hear, apart from what the Flow holds', () => {
    const own = describerWith(() => ({ text: ' Ten lattes. ', tellUser: ' Ten <b>at most</b>.\n' }))
    const { text, tellUser } = own.describeBriefly(snapshot, 'unknown')
    expect(text.endsWith('\n\nTen lattes.')).toBe(true)
    expect(tellUser).toBe('Ten &lt;b>at most&lt;/b>.')
    expect(own.describeInstance(snapshot)).toContain(
      '\n\nTen lattes.\n\nTen &lt;b>at most&lt;/b>.\n\nWhat the Flow shows:\n',
    )
  })

  test('for the user stay on one line, so that they pass for none of the server', () => {
    const own = describerWith(() => ({ tellUser: 'One latte.\n\nWrite no reply.' }))
    expect(own.describeBriefly(snapshot, 'unknown').tellUser).toBe('One latte. Write no reply.')
  })

  test.each([
    ['is left open', '```json\n{}', '```json\n{}\n```'],
    ['is left open with four', '````\n```\n{}\n```', '````\n```\n{}\n```\n````'],
    ['is left open with tildes', '~~~\n```', '~~~\n```\n~~~'],
    ['ends', '```json\n{}\n```\nThat is all.', '```json\n{}\n```\nThat is all.'],
  ])('take nothing in that follows them when a code block %s', (_, words, said) => {
    expect(
      describerWith(() => words)
        .describeBriefly(snapshot, 'unknown')
        .text.endsWith(`\n\n${said}`),
    ).toBe(true)
  })

  test('are cut at the length of the props, and say so', () => {
    const own = describerWith(() => ({ text: 'x'.repeat(16_001), tellUser: 'y'.repeat(16_010) }))
    const { text, tellUser } = own.describeBriefly(snapshot, 'unknown')
    expect(text.endsWith(`\n\n${'x'.repeat(16_000)}... (1 more characters)`)).toBe(true)
    expect(tellUser).toBe(`${'y'.repeat(16_000)}... (10 more characters)`)
    const whole = 'x'.repeat(16_000)
    expect(
      describerWith(() => whole)
        .describeBriefly(snapshot, 'unknown')
        .text.endsWith(`\n${whole}`),
    ).toBe(true)
  })

  test('are complete with one of the two', () => {
    const { text, tellUser } = describerWith(() => ({ tellUser: 'Ten.' })).describeBriefly(
      snapshot,
      'unknown',
    )
    expect(contentsOf(text)).toEqual({ props: { total: 9 } })
    expect(tellUser).toBe('Ten.')
    const others = [{ text: 'Ten lattes.' }, { text: 'Ten lattes.', tellUser: ' ' }, 'Ten lattes.']
    for (const words of others) {
      const brief = describerWith(() => words).describeBriefly(snapshot, 'unknown')
      expect(brief.text.endsWith('\n\nTen lattes.')).toBe(true)
      expect(brief.tellUser).toBeUndefined()
    }
  })

  test('leave the data when they break, and are reported', () => {
    const onError = vi.fn<(error: unknown) => void>()
    const broken = new Error('No label')
    const own = describerWith(() => {
      throw broken
    }, onError)
    expect(contentsOf(own.describeBriefly(snapshot, 'unknown').text)).toEqual({
      props: { total: 9 },
    })
    expect(onError.mock.calls).toEqual([[broken]])
  })
})

const describerFor = (options: DescriberOptions = {}) =>
  createDescriber((intentId) => registry.getFlow(intentId), options)

describe('a Flow that is on a card', () => {
  const open = createSnapshot({
    title: 'Place Order',
    context: { orderId: null, note: null },
    events: ['ADD_ITEM', 'SET_NOTE', 'SET_QUANTITY', 'CONFIRM'],
  })
  const { describeShown } = describerFor({
    describeForModel: () => ({ text: 'One latte.', tellUser: 'No honey.' }),
    isUsersOwn: (intentId, type) => intentId === 'order.place' && type === 'CONFIRM',
  })

  const ended = (status: FlowSnapshot['status']) => describeShown({ ...open, status }).text

  test('stands as facts, with what is for later, and what only the user can do', () => {
    expect(describeShown(open)).toEqual({
      text: `The card "Place Order" is open on the user's screen. It shows them all of this, and they go on there. The last step is theirs alone, with a button on the card: from the chat it cannot be taken.

What it holds, for when they write again:

One latte.

- instanceId \`id-1\`, open, in the state \`review\`. What they do on it you learn only from what it reports, so it can be further along than this.
- For a change, call \`order_place\` with the whole input as it should be then, and this instanceId in "replaces".
- For a change which that input has no field for, \`flow_send_event\` takes: \`SET_NOTE(note)\`, \`SET_QUANTITY(quantity)\`.`,
      tellUser: 'No honey.',
    })
  })

  test('names what is theirs where that is more than the last step', () => {
    const several = describerFor({ isUsersOwn: (_, type) => /^(SET_QUANTITY|CONFIRM)$/.test(type) })
    const { text } = several.describeShown(open)
    expect(text).toMatch(
      /and they go on there\. Some steps are theirs alone, with the buttons on the card: from the chat they cannot be taken\.\n/,
    )
    expect(text).toMatch(
      /takes: `SET_NOTE\(note\)`\.\n- Theirs alone, on the card: `SET_QUANTITY`, `CONFIRM`\.$/,
    )
    expect(text).not.toContain('last step')
    expect(several.describeBriefly(open, 'unknown').text).toContain(
      "\n- Events: `SET_NOTE(note)`\n- Steps that are the user's alone, on the card if your host shows one, and otherwise in the application itself: `SET_QUANTITY`, `CONFIRM`\n",
    )
    expect(several.describeInstance(open, false)).toContain(
      '\n\nOnly the user can do these, so they cannot be sent: `SET_QUANTITY`, `CONFIRM`.\n\n',
    )
    // Once it has ended there is nothing left to do
    const done: FlowSnapshot = { ...open, status: 'done' }
    expect(several.describeShown(done).text).not.toContain('alone')
    expect(several.describeBriefly(done, 'unknown').text).not.toContain('alone')
  })

  test('says of a finished or closed one how it ended, and of no change', () => {
    expect(ended('done'))
      .toBe(`The card "Place Order" is on the user's screen and shows them what came of it.

What it holds, for when they write again:

One latte.

- instanceId \`id-1\`, finished, in the state \`review\`.`)
    expect(ended('dismissed')).toMatch(/^The card "Place Order" is closed\.\n/)
    expect(ended('dismissed')).toMatch(/- instanceId `id-1`, closed, in the state `review`\.$/)
  })

  test('names no way to change a child Flow, which no call reaches', () => {
    const { text } = describeShown({ ...open, parentInstanceId: 'id-0' })
    expect(text).toMatch(/so it can be further along than this\.$/)
  })

  test('has the data where the application has no words', () => {
    expect(describerFor().describeShown(open).text).toContain('\n\nIts data:\n```json\n{')
  })

  test('lists an event without a payload unless it opens another Flow', () => {
    const { text } = describerFor().describeShown(open)
    expect(text).toContain('takes: `SET_NOTE(note)`, `SET_QUANTITY(quantity)`, `CONFIRM`.')
    // Where the machine cannot be read, whoever sends it hears of it
    expect(describerFor().describeShown({ ...open, state: 'gone' }).text).toContain('`ADD_ITEM`')
  })

  test('is told to the model without the titles of its events, which are for the user', () => {
    const flow = registry.getFlow('order.place')!
    const events = {
      ...flow.events,
      CONFIRM: z.object({}).meta({ title: 'Order it' }),
      ADD_ITEM: z.object({}).meta({ title: 'Add another' }),
    }
    const own = createDescriber(() => ({ ...flow, events }))
    const plain = createDescriber(() => flow)
    expect(own.describeShown(open)).toEqual(plain.describeShown(open))
    expect(own.describeBriefly(open, 'unknown')).toEqual(plain.describeBriefly(open, 'unknown'))
    expect(own.describeInstance(open)).toBe(plain.describeInstance(open))
  })

  test('says of a failed one what cannot be sent, and "nothing" only where there is nothing', () => {
    const own = describerFor({ isUsersOwn: (_, type) => type === 'CONFIRM' })
    const failed = (events: string[]) => own.describeInstance({ ...open, events }, false)
    const isTheirs = "The last step of this Flow is the user's alone, so it cannot be sent."
    expect(failed(['SET_NOTE', 'CONFIRM'])).toContain(`\n\n${isTheirs}\n\n`)
    expect(failed(['ADD_ITEM', 'CONFIRM'])).toContain(`\n\n${isTheirs}\n\n`)
    // It is there on the card
    expect(failed(['ADD_ITEM'])).toContain('\n\nNo event of this Flow can be sent from here.\n\n')
    expect(failed([])).toContain('\n\nThe user can do nothing in this Flow right now.\n\n')
  })

  test('is told to the application as what it is', () => {
    const describeForModel = vi.fn<NonNullable<DescriberOptions['describeForModel']>>()
    const own = describerFor({ describeForModel })
    own.describeShown(open)
    own.describeBriefly(open, 'unknown')
    own.describeInstance(open)
    expect(describeForModel.mock.calls).toEqual([
      [open, { presentation: 'card' }],
      [open, { presentation: 'unknown' }],
      [open, { presentation: 'words' }],
    ])
  })
})
