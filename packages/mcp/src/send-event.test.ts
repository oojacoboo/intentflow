import { FlowError } from '@intentflow/core'
import type { Decision } from '@intentflow/core/runtime'
import type { CallToolResult, ElicitResult } from '@modelcontextprotocol/client'
import { describe, expect, test, vi } from 'vitest'
import { grace, ada } from './coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  connectInMemory,
  snapshotOf,
  textOf,
  viewOf,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import {
  createCart,
  createDetour,
  createRefund,
  createStatus,
  serveFlows,
} from './flows.test.fixture.ts'
import type { McpServerOptions } from './index.ts'
import { accept, createShop, speakByHand, yesTo } from './shop.test.fixture.ts'

const missingReading =
  'Nothing was done, because the call does not say how well it fits. Give "unmatched": what the user asked for that this input does not hold, or an empty list when it holds everything. Give "confidence": a number from 0 to 1.'
const doesNotFit =
  'Nothing was done, because the input does not fit. If you misread the user, correct it. If they want a value that is not listed, the application does not have it: leave it out, put their words in "unmatched", and offer what comes close. If something is missing that only they know, ask them for it.'
const onlyTheLast =
  'Only the last event can do something that cannot be taken back. Send what comes after it in another call.'
const lastStepIsTheirs =
  'Only the user can do this last step. If your host shows Flows, it is shown to them with everything before it done, and they press the button there. Otherwise tell them to do it in the application itself. Do not send it again.'
const cannotAsk =
  'Only the user can do this, and this host cannot ask them to confirm it. Tell them to do it in the application itself.'
const notSeen = 'It could not be seen whether this went through. Do not send it again.'
const checkFirst = 'Tell the user to check it in the application first.'
const inCard = `If your host shows Flows, the user sees this one, which says so to them. Otherwise: ${checkFirst}`
const opensAnother = (tool: string) =>
  `This opens another Flow, which cannot be done here. Give the choice in the input, or call ${tool} by itself.`

const createAnswer = (reply: () => ElicitResult = accept) =>
  vi.fn<NonNullable<ConnectOptions['answer']>>(reply)

type Events = [event: string, payload?: object][]
const orderWith = (events: Events, rest: object = {}) => ({
  tool: 'order_place',
  input: { drink: 'latte' },
  events: events.map(([event, payload]) => ({ event, payload })),
  ...rest,
})

/** A shop with a model that sends events in an order */
async function openShop(connection: ConnectOptions = {}, options?: Partial<McpServerOptions>) {
  const shop = createShop(options)
  const client = await shop.connect({ session: ada, ...connection })
  const send = (events: Events, rest?: object) =>
    call(client, 'flow_send_event', orderWith(events, rest))
  return { ...shop, client, send }
}

const messageOf = ({ structuredContent }: CallToolResult) =>
  (structuredContent as { message?: string } | undefined)?.message

describe('flow_send_event', () => {
  test('applies the events in order to a Flow that it builds', async () => {
    const { send, charges } = await openShop({}, { readOnlyFlows: ['order.place'] })
    const events: Events = [
      ['SET_NOTE', { note: 'first' }],
      ['SET_QUANTITY', { quantity: 3 }],
      ['SET_NOTE', { note: 'second' }],
    ]
    const result = await send(events, { replaces: 'flow-1' })
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({
      state: 'review',
      context: { note: 'second' },
      props: { quantity: 3 },
      displayMode: 'inline',
    })
    // The view of this result is a new card in the place of the old one
    expect(viewOf(result)).toMatchObject({
      token: expect.any(String),
      records: [{ instanceId: snapshotOf(result).instanceId, answered: { SET_QUANTITY: 1 } }],
      replaces: 'flow-1',
    })
    expect(textOf(result)).toContain('If your host shows Flows, the user sees this one')
    expect(charges).toEqual([])
  })

  test('only the last event may have consequences', async () => {
    const answer = createAnswer()
    const { send, charges } = await openShop({ answer })
    const result = await send([['CONFIRM'], ['SET_NOTE', { note: 'Hot' }]])
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'PERMISSION_DENIED', message: onlyTheLast },
    })
    expect(answer).not.toHaveBeenCalled()
    expect(charges).toEqual([])

    const trusting = await openShop({}, { confirm: 'trust-host' })
    const again = await trusting.send([['CONFIRM'], ['SET_NOTE', { note: 'Hot' }]])
    expect(messageOf(again)).toBe(onlyTheLast)
    expect(trusting.charges).toEqual([])
  })

  test('an event that opens another Flow is refused, as the first or the last', async () => {
    const answer = createAnswer()
    const { send } = await openShop({ answer })
    for (const events of [[['ADD_ITEM']], [['ADD_ITEM'], ['CONFIRM']]] satisfies Events[]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const result = await send(events)
      expect(result.isError).toBe(true)
      expect(messageOf(result)).toBe(opensAnother('order_place'))
      expect(textOf(result)).toContain('State: `review`')
    }
    expect(answer).not.toHaveBeenCalled()
  })

  test('so is one whose handler leads to another Flow, and a Flow that begins with one', async () => {
    const detour = createDetour()
    const client = await connectHttp(serveFlows(detour.registrations))
    const looking = { tool: 'detour_take', input: {}, events: [{ event: 'LOOK' }, { event: 'GO' }] }
    const looked = await call(client, 'flow_send_event', looking)
    expect(messageOf(looked)).toBe(opensAnother('detour_take'))

    const { registrations, refund } = createRefund()
    const refunds = await connectHttp(serveFlows(registrations, { confirm: 'trust-host' }))
    const again = { tool: 'refund_run', input: { order: 'A1' }, events: [{ event: 'AGAIN' }] }
    const refused = await call(refunds, 'flow_send_event', again)
    expect(messageOf(refused)).toBe(opensAnother('refund_run'))
    expect(refund).not.toHaveBeenCalled()
  })

  test('an event that the Flow does not take is refused with how the Flow stood', async () => {
    const answer = createAnswer()
    const { send, client, charges } = await openShop({ answer })
    const unknown = await send([['SUCCESS', { orderId: 'free' }]])
    expect(unknown.structuredContent).toMatchObject({
      code: 'INVALID_EVENT',
      message: 'This Flow has no event "SUCCESS".',
    })
    expect(textOf(unknown)).toContain('- `CONFIRM`')
    // Nobody was shown this Flow, so no call can replace it
    expect(textOf(unknown)).not.toContain('instanceId')

    const picked = await call(client, 'flow_send_event', {
      tool: 'menu_browse',
      input: {},
      events: [
        { event: 'SELECT', payload: { drink: 'mocha' } },
        { event: 'SELECT', payload: { drink: 'latte' } },
      ],
    })
    expect(picked.structuredContent).toMatchObject({ code: 'INVALID_TRANSITION' })
    expect(textOf(picked)).toContain('State: `selected`')
    expect(answer).not.toHaveBeenCalled()
    expect(charges).toEqual([])
  })

  test('says why the Flow cannot open', async () => {
    const { send } = await openShop()
    const result = await send([['CONFIRM']], { input: { drink: 'decaf' } })
    expect(result.structuredContent).toMatchObject({
      code: 'HYDRATION_FAILED',
      message: 'Decaf is sold out',
    })
  })

  test('refuses a call without a reading with text D, whatever else is wrong', async () => {
    const { client } = await openShop()
    const given = orderWith([['SET_NOTE', { note: 'Hot' }]])
    const calls = [
      { name: 'order_place', arguments: { drink: 'mocha' } },
      { name: 'order_place', arguments: { drink: 'mocha', unmatched: [] } },
      { name: 'order_track' },
      { name: 'flow_send_event', arguments: given },
      { name: 'flow_send_event', arguments: { ...given, confidence: 1 } },
      { name: 'flow_send_event', arguments: {} },
    ]
    for (const each of calls) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const result = await client.callTool(each)
      expect(result).toMatchObject({
        isError: true,
        structuredContent: { code: 'INVALID_PAYLOAD', message: missingReading },
      })
      expect(textOf(result)).toContain(`**${missingReading}** (INVALID_PAYLOAD)\n\n- `)
    }
  })

  test.each<[string, object]>([
    ['tool', { tool: undefined }],
    ['tool', { tool: 'order_refund' }],
    ['input', { input: undefined }],
    ['input', { input: 'latte' }],
    ['input.drink', { input: { drink: 'tea' } }],
    ['events', { events: undefined }],
    ['events', { events: [] }],
    ['events', { events: Array.from({ length: 21 }, () => ({ event: 'CONFIRM' })) }],
    ['events[0].event', { events: [{ event: '' }] }],
    ['events[0].payload', { events: [{ event: 'CONFIRM', payload: 'now' }] }],
    ['events[0].payload.note', { events: [{ event: 'SET_NOTE' }] }],
    [
      'events[1].payload.quantity',
      {
        events: [
          { event: 'SET_NOTE', payload: { note: 'Hot' } },
          { event: 'SET_QUANTITY', payload: { quantity: 'many' } },
        ],
      },
    ],
  ])('refuses a wrong %s with text E and the issue: %j', async (path, rest) => {
    const { send } = await openShop()
    const result = await send([['CONFIRM']], rest)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toMatchObject({
      code: expect.stringMatching(/^INVALID_(PAYLOAD|ENTITIES)$/),
      message: doesNotFit,
      details: { issues: [expect.objectContaining({ path })] },
    })
    expect(textOf(result)).toContain(`\n- ${path}: `)
  })

  test('with trust-host a call that is sent twice has one key', async () => {
    const { send, charges, orders } = await openShop({}, { confirm: 'trust-host' })
    const first = await send([['CONFIRM']], { replaces: 'flow-1' })
    const second = await send([['CONFIRM']], { replaces: 'flow-1' })
    expect(charges).toHaveLength(2)
    expect(charges[1]).toBe(charges[0])
    expect(orders.size).toBe(1)
    expect(snapshotOf(second).instanceId).toBe(snapshotOf(first).instanceId)

    // Another Flow to replace, other events or other input make another order, and so does no `replaces`
    await send([['CONFIRM']], { replaces: 'flow-2' })
    await send([['SET_NOTE', { note: 'Hot' }], ['CONFIRM']], { replaces: 'flow-1' })
    await send([['CONFIRM']], { replaces: 'flow-1', input: { drink: 'mocha' } })
    await send([['CONFIRM']])
    await send([['CONFIRM']])
    expect(orders.size).toBe(6)
  })

  test('asked about, it has a new key each time, also when it replaces the same Flow', async () => {
    const { send, orders } = await openShop({ answer: accept })
    await send([['CONFIRM']], { replaces: 'flow-1' })
    await send([['CONFIRM']], { replaces: 'flow-1' })
    expect(orders.size).toBe(2)
  })

  test('a handler that gave no answer leaves the card, whose press has the same key', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const { send, failures } = await openShop({ answer: accept }, { onError })
    failures.push(new Error('No route to the API'))
    const result = await send([['CONFIRM']], { replaces: 'flow-1' })
    expect(result.isError).toBeUndefined()
    const { instanceId, state } = snapshotOf(result)
    expect(state).toBe('review')
    expect(viewOf(result)).toMatchObject({
      replaces: 'flow-1',
      // Its user is told, and the key of the next press is made of these two
      records: [{ instanceId, answered: {}, unfinished: 'CONFIRM' }],
    })
    expect(textOf(result).endsWith(`\n\n${notSeen}\n\n${inCard}`)).toBe(true)
    expect(textOf(result)).not.toContain('try again')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  test.each<[string, Error | undefined, string]>([
    ['breaks', new Error('No route to the API'), 'MUTATION_FAILED'],
    [
      'cannot reach the API',
      new FlowError('SERVICE_UNAVAILABLE', 'Try again.'),
      'SERVICE_UNAVAILABLE',
    ],
    ['takes too long', undefined, 'TIMEOUT'],
  ])('where nobody sees a card, one that %s has the user look first', async (_, failure, code) => {
    const onError = vi.fn<(error: FlowError) => void>()
    const { send, failures, stock } = await openShop(
      { showsViews: false },
      { confirm: 'trust-host', handlerTimeoutMs: 20, onError },
    )
    if (failure) failures.push(failure)
    else stock.check = () => new Promise(() => {})
    const result = await send([failure ? ['CONFIRM'] : ['SET_QUANTITY', { quantity: 2 }]])
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code, message: `${notSeen} ${checkFirst}` },
    })
    expect(textOf(result)).toContain('State: `review`')
    // A refusal of the application's own is no fault, and a fault is told once
    expect(onError).toHaveBeenCalledTimes(code === 'SERVICE_UNAVAILABLE' ? 0 : 1)
  })

  test('a refusal of the API is passed on as it is, because nothing was done', async () => {
    const { send, failures } = await openShop({ answer: accept })
    failures.push(new FlowError('RATE_LIMITED', 'One order a minute, please.'))
    const result = await send([['CONFIRM']])
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'RATE_LIMITED', message: 'One order a minute, please.' },
    })
    expect(textOf(result)).toContain('State: `review`')
    expect(textOf(result)).not.toContain(notSeen)
  })

  test('one whose handler only reads can be tried again', async () => {
    const { send, stock } = await openShop(
      {},
      { readOnlyFlows: ['order.place'], handlerTimeoutMs: 20, onError: () => {} },
    )
    stock.check = () => new Promise(() => {})
    const result = await send([['SET_QUANTITY', { quantity: 2 }]])
    expect(result.structuredContent).toMatchObject({
      code: 'TIMEOUT',
      message: 'This took too long. Please try again.',
    })
  })
})

const hasNoPlace = (nothing: string) =>
  `${nothing}, because "Place Order" has no place for: "honey". First work out what the user most likely wants it for. Then compare that with what the tools take and with what their descriptions say. If a field does hold it, call this tool again with it in that field. If something else would serve the same purpose, tell the user in a few words that you do not have what they asked for, and offer the closest, best first. Going on without it can be one of the answers. If nothing comes close, tell them so, and offer to go on without it or what else you can do. Do not drop it silently, and do not claim to have it.`
const wentOnWithout = (words: string) =>
  `This has no place for ${words}, and the Flow went on without it. Tell the user so in a few words.`
const notSure = (nothing: string) =>
  `${nothing}, because you are not sure enough that "Place Order" is what the user wants. Do not call it again with a higher number. Ask one question that settles it, with the likeliest meanings as the answers.`
const askInWords = (tool: string) =>
  `Ask in your own words and end your turn. When they have answered, call ${tool} again with what they chose.`

describe('the gate', () => {
  test('opens nothing when something has no place, or it is not sure enough', async () => {
    const { client } = await openShop()
    const input = { drink: 'latte', unmatched: ['honey'], confidence: 0.9 }
    const refused = await call(client, 'order_place', input)
    expect(refused.structuredContent).toMatchObject({ code: 'NEEDS_CLARIFICATION' })
    expect(textOf(refused)).toBe(
      `**${hasNoPlace('Nothing was opened')}** (NEEDS_CLARIFICATION)\n\n${askInWords('order_place')}`,
    )
    const unsure = await call(client, 'order_place', { drink: 'latte', confidence: 0.4 })
    expect(textOf(unsure)).toBe(
      `**${notSure('Nothing was opened')}** (NEEDS_CLARIFICATION)\n\n${askInWords('order_place')}`,
    )
  })

  test('sends nothing when something has no place, or it is not sure enough', async () => {
    const answer = createAnswer()
    const { send, charges } = await openShop({ answer })
    const refused = await send([['CONFIRM']], { unmatched: ['honey'] })
    const text = textOf(refused)
    expect(text).toContain(`**${hasNoPlace('Nothing was sent')}** (NEEDS_CLARIFICATION)`)
    expect(text).toContain('State: `review`')
    expect(text.endsWith(`\n\n${askInWords('flow_send_event')}`)).toBe(true)
    const unsure = await send([['CONFIRM']], { confidence: 0.4 })
    expect(messageOf(unsure)).toBe(notSure('Nothing was sent'))
    // No yes for a call that the gate stops
    expect(answer).not.toHaveBeenCalled()
    expect(charges).toEqual([])
  })

  test('judges the whole call once, with the event that comes last', async () => {
    const onDecision = vi.fn<(decision: Decision) => void>()
    const { send, client } = await openShop({}, { onDecision, minimumConfidence: 0.8 })
    const events: Events = [
      ['SET_NOTE', { note: 'Hot' }],
      ['SET_NOTE', { note: 'Iced' }],
    ]
    expect((await send(events, { confidence: 0.8 })).isError).toBeUndefined()
    expect(onDecision.mock.calls).toMatchObject([
      [{ intentId: 'order.place', event: 'SET_NOTE', outcome: 'proceed', confidence: 0.8 }],
    ])
    onDecision.mockClear()
    expect((await send(events, { confidence: 0.79 })).isError).toBe(true)
    expect(onDecision).toHaveBeenCalledTimes(1)
    onDecision.mockClear()
    await call(client, 'order_place', { drink: 'latte' })
    await call(client, 'order_place', { drink: 'latte', confidence: 0.7 })
    expect(onDecision).toHaveBeenCalledTimes(2)
  })

  test('goes on without it where the application allows that, and has the model say so', async () => {
    const { client, send } = await openShop({}, { whenUnmatched: 'proceed' })
    const unmatched = ['honey', 'a straw']
    const notice = wentOnWithout('"honey", "a straw"')
    const opened = await call(client, 'order_place', { drink: 'latte', unmatched })
    expect(snapshotOf(opened).status).toBe('active')
    expect(textOf(opened).endsWith(`\n\n${notice}`)).toBe(true)
    const noted = await send([['SET_NOTE', { note: 'Hot' }]], { unmatched })
    expect(snapshotOf(noted).context.note).toBe('Hot')
    expect(textOf(noted).endsWith(`\n\n${notice}`)).toBe(true)
    expect(textOf(await call(client, 'order_place', { drink: 'latte' }))).not.toContain('no place')
  })
})

describe('the yes of the user', () => {
  test('one question, one order', async () => {
    const answer = createAnswer()
    const { send, charges } = await openShop({ answer })
    const result = await send([['SET_NOTE', { note: 'Hot' }], ['CONFIRM']])
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({
      state: 'placed',
      context: { orderId: 'A1', note: 'Hot' },
    })
    expect(charges).toHaveLength(1)
    expect(answer).toHaveBeenCalledTimes(1)
    const [question] = answer.mock.calls[0] ?? []
    expect(question?.message).toBe(
      'Do "Confirm" in Place Order? It currently shows drinks ("<b>latte</b>"), quantity: 1, price: 4.5, note: "Hot".',
    )
    expect(question).toMatchObject({
      requestedSchema: { properties: { confirm: { type: 'boolean', title: 'Yes, go ahead' } } },
    })
  })

  test('that arrives twice leads to one key', async () => {
    const { mcp, charges, orders } = createShop()
    const speak = speakByHand(mcp)
    const sending = { name: 'flow_send_event', input: orderWith([['CONFIRM']]) }
    const asked = await speak(sending)
    expect(asked.resultType).toBe('input_required')
    expect(charges).toEqual([])
    const params = yesTo(asked)
    const first = await speak({ ...sending, params })
    const second = await speak({ ...sending, params })
    expect(first.structuredContent).toMatchObject({ state: 'placed', context: { orderId: 'A1' } })
    expect(second.structuredContent).toMatchObject({ state: 'placed', context: { orderId: 'A1' } })
    expect(new Set(charges).size).toBe(1)
    expect(orders.size).toBe(1)
  })

  test('is taken by another server with the same secret, and by none with another', async () => {
    const secret = 'a secret of at least thirty-two bytes'
    const sending = { name: 'flow_send_event', input: orderWith([['CONFIRM']]) }
    const one = createShop({ secret })
    const other = createShop({ secret })
    const params = yesTo(await speakByHand(one.mcp)(sending))
    const { structuredContent } = await speakByHand(other.mcp)({ ...sending, params })
    expect(structuredContent).toMatchObject({ state: 'placed' })
    expect(one.charges).toEqual([])
    expect(other.charges).toHaveLength(1)

    const stranger = createShop()
    const refused = await speakByHand(stranger.mcp)({ ...sending, params })
    expect(refused.structuredContent?.code).toBe('PERMISSION_DENIED')
    expect(stranger.charges).toEqual([])
  })

  test('an order of eight lines is in the question from its first line to its last', async () => {
    const cart = createCart()
    const answer = createAnswer()
    const client = await connectHttp(serveFlows([cart]), { answer })
    const lines = Array.from({ length: 8 }, (_, index) => ({
      item: `Drink ${index + 1} with oat milk, two shots and a double cinnamon topping`,
      price: 5 + index,
    }))
    const input = { tool: 'cart_buy', input: { lines }, events: [{ event: 'CONFIRM' }] }
    expect(snapshotOf(await call(client, 'flow_send_event', input)).state).toBe('bought')
    const message = answer.mock.calls[0]?.[0].message ?? ''
    for (const { item, price } of lines)
      expect(message).toContain(`item: "${item}", price: ${price}`)
    expect(message).toContain('total: 68')
    expect(message).not.toContain('...')
  })

  test('one that does not fit is not asked, and the user gets the card', async () => {
    const cart = createCart()
    const answer = createAnswer()
    const mcp = serveFlows([cart], { view: { html: '<!doctype html>' } })
    const lines = Array.from({ length: 80 }, (_, index) => ({
      item: `Drink ${index + 1} with oat milk, two shots and cinnamon`,
      price: 5,
    }))
    const input = { tool: 'cart_buy', input: { lines }, events: [{ event: 'CONFIRM' }] }
    const result = await call(await connectHttp(mcp, { answer }), 'flow_send_event', input)
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({ state: 'review', events: ['CONFIRM'] })
    expect(viewOf(result)?.records).toHaveLength(1)
    expect(textOf(result).endsWith(`\n\n${lastStepIsTheirs}`)).toBe(true)

    const blind = await connectHttp(mcp, { answer, showsViews: false })
    expect(messageOf(await call(blind, 'flow_send_event', input))).toBe(cannotAsk)
    expect(answer).not.toHaveBeenCalled()
    expect(cart.buy).not.toHaveBeenCalled()
  })

  test('a price that changed is asked about again, and nothing runs before', async () => {
    const shop = createShop()
    const { charges, prices } = shop
    const answer = createAnswer(() => {
      expect(charges).toEqual([])
      if (prices.drink === 4.5) prices.drink = 4.9
      return accept()
    })
    const client = await shop.connect({ session: ada, answer })
    const result = await call(client, 'flow_send_event', orderWith([['CONFIRM']]))
    expect(snapshotOf(result)).toMatchObject({ state: 'placed', props: { price: 4.9 } })
    const questions = answer.mock.calls.map(([{ message }]) => /price: [\d.]+\d/.exec(message)?.[0])
    expect(questions).toEqual(['price: 4.5', 'price: 4.9'])
    expect(charges).toHaveLength(1)
  })

  test('is to the words of the application, where it has some for the Flow', async () => {
    const describeFlow = vi.fn<NonNullable<McpServerOptions['describeFlow']>>(
      ({ props, context }) => `One ${String(props.drinks)} for $4.50, ${String(context.note)}.`,
    )
    const answer = createAnswer()
    const { send } = await openShop({ answer }, { describeFlow })
    await send([['SET_NOTE', { note: 'Hot' }], ['CONFIRM']])
    expect(answer.mock.calls[0]?.[0].message).toBe(
      'Do "Confirm" in Place Order? One <b>latte</b> for $4.50, Hot.',
    )
    expect(describeFlow.mock.calls[0]?.[0]).toMatchObject({
      intentId: 'order.place',
      state: 'review',
    })
  })

  test.each([undefined, ' '])('is to all that the Flow shows when they are %j', async (words) => {
    const answer = createAnswer()
    const { send } = await openShop({ answer }, { describeFlow: () => words })
    await send([['CONFIRM']])
    expect(answer.mock.calls[0]?.[0].message).toBe(
      'Do "Confirm" in Place Order? It currently shows drinks ("<b>latte</b>"), quantity: 1, price: 4.5.',
    )
  })

  test('is not asked for when the words of the application do not fit', async () => {
    const answer = createAnswer()
    const { send, charges } = await openShop({ answer }, { describeFlow: () => 'x'.repeat(4000) })
    expect(textOf(await send([['CONFIRM']])).endsWith(`\n\n${lastStepIsTheirs}`)).toBe(true)
    expect(answer).not.toHaveBeenCalled()
    expect(charges).toEqual([])
  })

  test('counts for the price it was given to, also when the application does not name it', async () => {
    const shop = createShop({ describeFlow: () => 'One latte.' })
    const { charges, prices } = shop
    const answer = createAnswer(() => {
      expect(charges).toEqual([])
      if (prices.drink === 4.5) prices.drink = 4.9
      return accept()
    })
    const client = await shop.connect({ session: ada, answer })
    const result = await call(client, 'flow_send_event', orderWith([['CONFIRM']]))
    expect(snapshotOf(result)).toMatchObject({ state: 'placed', props: { price: 4.9 } })
    expect(answer).toHaveBeenCalledTimes(2)
    expect(charges).toHaveLength(1)
  })

  test('a yes for another call or another person is refused', async () => {
    const { mcp, charges } = createShop()
    const speak = speakByHand(mcp)
    const name = 'flow_send_event'
    const params = yesTo(await speak({ name, input: orderWith([['CONFIRM']]) }))
    const others = [
      { input: orderWith([['CONFIRM']], { input: { drink: 'mocha' } }) },
      { input: orderWith([['CONFIRM']], { replaces: 'flow-1' }) },
      { input: orderWith([['SET_QUANTITY', { quantity: 9 }]]) },
      { input: orderWith([['CONFIRM']]), session: grace },
      { input: orderWith([['CONFIRM']]), session: {} },
      { input: orderWith([['CONFIRM']]), params: { ...params, requestState: 'made up' } },
    ]
    for (const other of others) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const { structuredContent } = await speak({ name, params, ...other })
      expect(structuredContent).toMatchObject({
        code: 'PERMISSION_DENIED',
        message: 'The confirmation is not valid any more.',
      })
    }
    expect(charges).toEqual([])
  })

  test.each<[string, ElicitResult, string]>([
    [
      'declines',
      { action: 'decline' },
      'The user did not confirm "Confirm", so nothing changed. Do not send it again unless they ask for it.',
    ],
    [
      'leaves the box empty',
      { action: 'accept', content: {} },
      'The user did not confirm "Confirm", so nothing changed. Do not send it again unless they ask for it.',
    ],
    [
      'does not answer',
      { action: 'cancel' },
      'Only the user can do this, and the question to them was closed without an answer, so nothing changed. Tell them that it still needs their yes, and do not send it again unless they ask for it.',
    ],
  ])('nothing happens when the user %s', async (_what, reply, message) => {
    const answer = createAnswer(() => reply)
    const { send, charges } = await openShop({ answer })
    const result = await send([['CONFIRM']])
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'PERMISSION_DENIED', message },
    })
    expect(answer).toHaveBeenCalledTimes(1)
    expect(charges).toEqual([])
  })

  test('a host that cannot ask gets the card, with everything before the last event done', async () => {
    const { send, charges } = await openShop()
    const result = await send([['SET_NOTE', { note: 'Hot' }], ['CONFIRM']], { replaces: 'flow-1' })
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({ state: 'review', context: { note: 'Hot' } })
    expect(viewOf(result)).toMatchObject({ replaces: 'flow-1', token: expect.any(String) })
    expect(textOf(result).endsWith(`\n\n${lastStepIsTheirs}`)).toBe(true)
    expect(charges).toEqual([])
  })

  test('and the model says what the card has no place for', async () => {
    const { send } = await openShop({}, { whenUnmatched: 'proceed' })
    const result = await send([['CONFIRM']], { unmatched: ['honey'] })
    expect(textOf(result).endsWith(`\n\n${lastStepIsTheirs}\n\n${wentOnWithout('"honey"')}`)).toBe(
      true,
    )
  })

  test('so does one on an older revision over HTTP, which cannot say what it can', async () => {
    const { mcp, charges } = createShop()
    const connection = { session: ada, answer: accept, showsViews: false }
    const client = await connectHttp(mcp, connection, 'legacy')
    const result = await call(client, 'flow_send_event', orderWith([['CONFIRM']]))
    expect(textOf(result).endsWith(`\n\n${lastStepIsTheirs}`)).toBe(true)
    expect(charges).toEqual([])
  })

  test.each<[string, ConnectOptions, Partial<McpServerOptions>]>([
    ['a host without views', { showsViews: false }, {}],
    ['a server without a view', {}, { view: undefined }],
  ])('%s that cannot ask gets a refusal', async (_what, connection, options) => {
    const { send, charges } = await openShop(connection, options)
    const result = await send([['CONFIRM']])
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: 'PERMISSION_DENIED', message: cannotAsk },
    })
    expect(charges).toEqual([])
  })

  test('is not asked for when the host is trusted', async () => {
    const answer = createAnswer()
    const { send, charges } = await openShop({ answer }, { confirm: 'trust-host' })
    expect(snapshotOf(await send([['CONFIRM']])).state).toBe('placed')
    expect(charges).toHaveLength(1)
    expect(answer).not.toHaveBeenCalled()
  })

  test('is given on an older revision over a lasting connection', async () => {
    const answer = createAnswer()
    const { mcp, charges } = createShop({ resolveSession: () => ada })
    const client = await connectInMemory(mcp, { answer })
    const result = await call(client, 'flow_send_event', orderWith([['CONFIRM']]))
    expect(snapshotOf(result).state).toBe('placed')
    expect(answer).toHaveBeenCalledTimes(1)
    expect(charges).toHaveLength(1)
  })

  test('is not needed where no handler runs, or the handlers only read', async () => {
    const { send } = await openShop()
    const noted = await send([['SET_NOTE', { note: 'No sugar' }]])
    expect(snapshotOf(noted).context.note).toBe('No sugar')

    const reading = createStatus('status.read', true)
    const acting = createStatus('status.act')
    const client = await connectHttp(serveFlows([reading, acting]))
    const refresh = (tool: string) =>
      call(client, 'flow_send_event', { tool, input: {}, events: [{ event: 'REFRESH' }] })
    expect((await refresh('status_read')).isError).toBeUndefined()
    expect(reading.refresh).toHaveBeenCalledTimes(1)
    expect((await refresh('status_act')).isError).toBe(true)
    expect(acting.refresh).not.toHaveBeenCalled()
  })
})
