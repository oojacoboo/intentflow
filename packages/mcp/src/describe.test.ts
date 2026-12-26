import type { FlowSnapshot } from '@intentflow/core'
import { expect, test } from 'vitest'
import * as z from 'zod'
import { createCoffeeShop } from './coffee.test.fixture.ts'
import { createDescriber, describeConfirmation, describeOpening } from './describe.ts'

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
  const describe = (status: FlowSnapshot['status']) =>
    describeInstance(createSnapshot({ status, followUp }))
  expect(describe('done')).toContain('The user could go on with "Order This": `order_place`')
  expect(describe('dismissed')).not.toContain('Order This')
})

test('a Flow that nobody was shown has no instanceId that a call could name', () => {
  expect(describeInstance(createSnapshot())).toContain('- instanceId: `id-1`')
  expect(describeInstance(createSnapshot(), false)).not.toContain('id-1')
})
