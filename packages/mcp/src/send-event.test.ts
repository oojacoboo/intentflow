import { FlowError } from '@intentflow/core'
import {
  defineHydrator,
  defineIntent,
  type Decision,
  type FlowRegistration,
} from '@intentflow/core/runtime'
import type { ElicitResult } from '@modelcontextprotocol/client'
import { describe, expect, test, vi } from 'vitest'
import { ada, grace, viewHtml } from './coffee.test.fixture.ts'
import {
  call,
  connectHttp,
  connectInMemory,
  errorOf,
  snapshotOf,
  textOf,
  viewOf,
  type ConnectOptions,
} from './connect.test.fixture.ts'
import {
  createCart,
  createDetour,
  createEmpty,
  createRefund,
  createStatus,
  serveFlows,
} from './flows.test.fixture.ts'
import type { McpServerOptions } from './index.ts'
import { accept, createShop, speakByHand, yesTo } from './shop.test.fixture.ts'
import { FOR_MODEL_META_KEY } from './ui-protocol.ts'

const missingReading =
  'Nothing was done, because the call does not say how well it fits. Give "unmatched": what the user asked for that this input does not hold, or an empty list when it holds everything. Give "confidence": a number from 0 to 1.'
const doesNotFit =
  'Nothing was done, because the input does not fit. If you misread the user, correct it. If they want a value that is not listed, the application does not have it: leave it out, put their words in "unmatched", and offer what comes close. If something is missing that only they know, ask them for it.'
const onlyTheLast =
  'Only the last event can do something that cannot be taken back. Send what comes after it in another call.'
const howToChange =
  'When the user asks for a change, call `order_place` again with the whole input as it should be now, and this instanceId in "replaces". For what that input has no field for, send the event with `flow_send_event`. What they do on a card you learn only from what it reports, so it can be further along than this.'
const somethingElse = 'If they asked for something else as well, do or answer that.'
const restOfMessage =
  'Anything else they asked for in the same message is yours to do or answer as usual.'
const oneLine =
  'Under the card, your whole text is one short line, twelve words at most, that tells the user what to do next there, or what came of it when nothing is left to do. It repeats nothing that is shown, asks nothing and offers nothing.'
const userTerms =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text. They do not know it as a card, a Flow or a tool, so never use those words.'
const userTermsForNews =
  'Whatever you write to the user about it, write as to a customer: to them it is what they asked for, such as their order or their booking, and it stands above your text. Never call it a card, a Flow or a tool.'
const inShort =
  'Speak to them as to a customer, of what they asked for, such as their order or their booking, and never of a card on the screen, a Flow or a tool.'
const onlyThat = `${restOfMessage} About the card, your whole text is that one thing, in one sentence. The card has the rest. ${userTermsForNews}`
const onlyThose = `${restOfMessage} About the card, your whole text is those things, in one sentence. The card has the rest. ${userTermsForNews}`
const perhapsOnlyThat = `Where your host shows this as a card, your whole text about it is that, in one sentence. Where your host shows none, or you do not know, tell the user briefly what stands above too. ${inShort} ${somethingElse}`
const areTheirs = '- Theirs alone, on the card: `SET_QUANTITY`, `CONFIRM`.'
const pressTheButton =
  "The last step that you sent is the user's alone, with the button on the card, so it was not taken, and sending it again changes nothing. What you sent before it is in the card. Tell the user that this step is theirs, with the button above, without a name for the button."
const perhapsPressTheButton =
  'Only the user can do this last step: with the button on the card if your host shows one, and otherwise in the application itself. Tell them so, without a name for the button, and do not send it again.'
const tellThem = `Tell the user that in one sentence, and nothing more about it. ${inShort} ${somethingElse}`
const putRight = `Put this right with another call if you can, and write nothing about it then, unless you need something from the user. If you cannot, or if your call leaves out something that they asked for, tell them that in one sentence. ${inShort}`
const notValid =
  'The yes of the user is not valid any more, so nothing was done. Do not send it again unless they ask for it.'
const cannotAsk =
  'Only the user can do this, and this host cannot ask them to confirm it. Tell them to do it in the application itself.'
const notSeen = 'It could not be seen whether this went through. Do not send it again.'
const checkFirst = 'Tell the user to check it in the application first.'
const inCard = 'Tell the user so, and that they can find out above.'
const perhapsInCard =
  'Tell the user so. If your host shows a card, they can find out there. Otherwise they check it in the application first.'
const openInCard = `Your part of this is done, and theirs is on the card. ${restOfMessage} ${oneLine} ${userTerms}`
const finishedInCard = `Your part of this is done. ${restOfMessage} ${oneLine} ${userTerms}`
const perhapsFinishedInCard = `Where your host shows this as a card, your part of this is done. ${oneLine} Where your host shows none, or you do not know, tell the user briefly what came of it. ${inShort} ${somethingElse}`
const wentAheadUnsure =
  'You were not sure that this is what the user wants, and it went ahead all the same. Tell them what you took them to mean.'
const cameOfIt = 'The user does not see this. Tell them what came of it.'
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
    expect(textOf(result).endsWith(`\n\n${openInCard}`)).toBe(true)
    // Nothing in it changes anything, so no step is the user's alone
    expect(textOf(result)).not.toContain('alone')
    expect(textOf(result)).toContain(
      'takes: `SET_NOTE(note)`, `SET_QUANTITY(quantity)`, `CONFIRM`.',
    )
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
    // The model put it in the wrong order, so the user hears nothing of it
    expect(textOf(result).endsWith(`\n\n${putRight}`)).toBe(true)
    expect(answer).not.toHaveBeenCalled()
    expect(charges).toEqual([])

    const trusting = await openShop({}, { confirm: 'trust-host' })
    const again = await trusting.send([['CONFIRM'], ['SET_NOTE', { note: 'Hot' }]])
    expect(errorOf(again).message).toBe(onlyTheLast)
    expect(trusting.charges).toEqual([])
  })

  test('an event that opens another Flow is refused, as the first or the last', async () => {
    const answer = createAnswer()
    const { send } = await openShop({ answer })
    for (const events of [[['ADD_ITEM']], [['ADD_ITEM'], ['CONFIRM']]] satisfies Events[]) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const result = await send(events)
      expect(result.isError).toBe(true)
      expect(errorOf(result).message).toBe(opensAnother('order_place'))
      expect(textOf(result)).toContain('State: `review`')
    }
    expect(answer).not.toHaveBeenCalled()
  })

  test('so is one whose handler leads to another Flow, and a Flow that begins with one', async () => {
    const detour = createDetour()
    const client = await connectHttp(serveFlows(detour.registrations))
    const looking = { tool: 'detour_take', input: {}, events: [{ event: 'LOOK' }, { event: 'GO' }] }
    const looked = await call(client, 'flow_send_event', looking)
    expect(errorOf(looked).message).toBe(opensAnother('detour_take'))

    const { registrations, refund } = createRefund()
    const refunds = await connectHttp(serveFlows(registrations, { confirm: 'trust-host' }))
    const again = { tool: 'refund_run', input: { order: 'A1' }, events: [{ event: 'AGAIN' }] }
    const refused = await call(refunds, 'flow_send_event', again)
    expect(errorOf(refused).message).toBe(opensAnother('refund_run'))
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
    expect(textOf(unknown)).not.toContain('ADD_ITEM')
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
    expect(textOf(result).endsWith(`\n\n${notSeen} ${inCard}\n\n${onlyThat}`)).toBe(true)
    expect(textOf(result)).not.toContain('try again')
    expect(onError).toHaveBeenCalledTimes(1)
  })

  test('where the host does not tell, the model has a sentence for each case', async () => {
    const { mcp, failures } = createShop({ confirm: 'trust-host', onError: () => {} })
    failures.push(new Error('No route to the API'))
    const client = await connectHttp(mcp, { showsViews: false }, 'legacy')
    const result = await call(client, 'flow_send_event', orderWith([['CONFIRM']]))
    expect(textOf(result).endsWith(`\n\n${notSeen} ${perhapsInCard}\n\n${perhapsOnlyThat}`)).toBe(
      true,
    )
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
    expect(result.isError).toBe(true)
    expect(errorOf(result)).toEqual({ code, message: `${notSeen} ${checkFirst}` })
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

  test.each(['INVALID_PAYLOAD', 'NEEDS_CLARIFICATION'] as const)(
    'one that comes as %s after a yes is for the user, and not a mistake of the model',
    async (code) => {
      const answer = createAnswer()
      const { send, failures } = await openShop({ answer })
      failures.push(new FlowError(code, 'The shop does not take this order.'))
      const result = await send([['CONFIRM']])
      expect(answer).toHaveBeenCalledTimes(1)
      expect(errorOf(result)).toEqual({ code, message: 'The shop does not take this order.' })
      expect(textOf(result).endsWith(`\n\n${tellThem}`)).toBe(true)
      expect(result).toMatchObject({ _meta: { [FOR_MODEL_META_KEY]: false } })
    },
  )

  test('so is one of the API while the Flow is built', async () => {
    const { flow } = createEmpty('hours.show')
    const hydrator = defineHydrator({
      flow,
      hydrate() {
        throw new FlowError('INVALID_PAYLOAD', 'The shop does not take this request.')
      },
    })
    const intent = defineIntent({ flow, examples: ['Open?'] })
    const mcp = serveFlows([{ flow, intent, hydrator }], { view: { html: viewHtml } })
    const result = await call(await connectHttp(mcp), 'hours_show')
    expect(textOf(result).endsWith(`\n\n${tellThem}`)).toBe(true)
    expect(result).toMatchObject({ _meta: { [FOR_MODEL_META_KEY]: false } })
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

describe('a Flow that a call has finished', () => {
  const placing = orderWith([['CONFIRM']])
  const head = '## Place Order\n\n- Status: finished\n- State: `placed`\n- instanceId: `'
  const onScreen = `The card "Place Order" is on the user's screen and shows them what came of it.

What it holds, for when they write again:

Its data:`

  test.each<[string, boolean, 'auto' | 'legacy', string, string]>([
    ['shows cards', true, 'auto', onScreen, finishedInCard],
    ['does not tell', false, 'legacy', head, perhapsFinishedInCard],
    ['shows none', false, 'auto', head, cameOfIt],
  ])('is told as that in a host that %s', async (_, showsViews, mode, beginning, advice) => {
    const { mcp } = createShop({ confirm: 'trust-host' })
    const client = await connectHttp(mcp, { showsViews }, mode)
    const text = textOf(await call(client, 'flow_send_event', placing))
    expect(text.startsWith(beginning)).toBe(true)
    expect(text).toContain('"orderId": "A1"')
    expect(text.endsWith(`\n\n${advice}`)).toBe(true)
    // Nothing in it can be changed any more
    for (const words of ['replaces', '`CONFIRM`', 'alone']) expect(text).not.toContain(words)
    // An offer, which the card makes by itself
    expect(text.includes('The user could go on with "Track It"')).toBe(advice === cameOfIt)
  })

  test('is not an error because the words of the application broke', async () => {
    const onError = vi.fn<(error: FlowError) => void>()
    const broken = new Error('No label for this order')
    const describeForModel = vi.fn<NonNullable<McpServerOptions['describeForModel']>>(() => {
      throw broken
    })
    const { send, charges } = await openShop({ answer: accept }, { describeForModel, onError })
    const result = await send([['CONFIRM']])
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({ status: 'done', context: { orderId: 'A1' } })
    expect(charges).toHaveLength(1)
    expect(textOf(result)).toContain('Its data:')
    expect(textOf(result)).toContain('"orderId": "A1"')
    expect(textOf(result)).not.toContain(broken.message)
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ code: 'INTERNAL_ERROR', cause: broken })
  })
})

const canBeSent = (names: string[]) =>
  names.map((name) => expect.stringMatching(new RegExp(`^- \\\`${name}\\\``)))
const listed = (text: string) => text.split('\n').filter((line) => line.startsWith('- `'))

describe('a call that failed, of a Flow with a last step', () => {
  const unknownEvent: Events = [['SUCCESS', { orderId: 'free' }]]
  const areTheUsers =
    'Only the user can do these, so they cannot be sent: `SET_QUANTITY`, `CONFIRM`.'

  test.each<[string, ConnectOptions, 'auto' | 'legacy']>([
    ['shows cards', {}, 'auto'],
    ['does not tell', { showsViews: false }, 'legacy'],
  ])('leaves that out in a host that %s and cannot ask', async (_, connection, mode) => {
    const client = await connectHttp(createShop().mcp, connection, mode)
    const text = textOf(await call(client, 'flow_send_event', orderWith(unknownEvent)))
    expect(listed(text)).toEqual(canBeSent(['SET_NOTE']))
    expect(text).toContain(`\n\n${areTheUsers}\n\n`)
  })

  test('has it where the host can ask, and where no card would have it', async () => {
    for (const connection of [{ answer: accept }, { showsViews: false }]) {
      // oxlint-disable-next-line no-await-in-loop -- one host after the other
      const { send } = await openShop(connection)
      // oxlint-disable-next-line no-await-in-loop
      const text = textOf(await send(unknownEvent))
      expect(listed(text)).toEqual(canBeSent(['SET_NOTE', 'SET_QUANTITY', 'CONFIRM']))
      expect(text).not.toContain(areTheUsers)
    }
  })

  test('has only that to say where nothing else can be sent', async () => {
    const client = await connectHttp(serveFlows([createCart()], { view: { html: viewHtml } }))
    const input = { tool: 'cart_buy', input: { lines: [] }, events: [{ event: 'SHIP' }] }
    const text = textOf(await call(client, 'flow_send_event', input))
    expect(text).toContain(
      "\n\nThe last step of this Flow is the user's alone, so it cannot be sent.\n\n",
    )
    expect(text).not.toContain('can do')
  })

  test('is described to the application as one that nobody sees', async () => {
    const describeForModel = vi.fn<NonNullable<McpServerOptions['describeForModel']>>()
    const { send } = await openShop({}, { describeForModel })
    await send(unknownEvent)
    expect(describeForModel.mock.calls.map(([, about]) => about)).toEqual([
      { presentation: 'words' },
    ])
  })
})

test('a payload that does not fit brings the whole schema, in any host', async () => {
  for (const showsViews of [true, false]) {
    // oxlint-disable-next-line no-await-in-loop -- one host after the other
    const { send } = await openShop({ showsViews })
    // oxlint-disable-next-line no-await-in-loop
    const text = textOf(await send([['SET_NOTE', { text: 'Hot' }]]))
    expect(text).toContain('- events[0].payload.note: ')
    expect(text).toContain(
      '- `SET_NOTE` with the payload `{"type":"object","properties":{"note":{"type":"string"}},"required":["note"]}`',
    )
  }
})

const hasNoPlace = (nothing: string) =>
  `${nothing}, because "Place Order" has no place for: "honey". First work out what the user most likely wants it for. Then compare that with what the tools take and with what their descriptions say. If a field does hold it, call this tool again with it in that field. If something else would serve the same purpose, tell the user in a few words that you do not have what they asked for, and offer the closest, best first. Going on without it can be one of the answers. If nothing comes close, tell them so, and offer to go on without it or what else you can do. Do not drop it silently, and do not claim to have it.`
const wentOnWithout = (words: string) =>
  `This has no place for ${words}, and the Flow went on without it. Tell the user so in a few words.`
const notSure = (nothing: string) =>
  `${nothing}, because you are not sure enough that "Place Order" is what the user wants. Do not call it again with a higher number. Ask one question that settles it, with the likeliest meanings as the answers.`
const askInOneSentence = (tool: string) =>
  `If the user asked for something else as well, do that first. Then ask in one sentence of your own, write nothing else, and end your turn. ${inShort} When they have answered, call ${tool} again with what they chose.`

describe('the gate', () => {
  test('opens nothing when something has no place, or it is not sure enough', async () => {
    const { client } = await openShop()
    const input = { drink: 'latte', unmatched: ['honey'], confidence: 0.9 }
    const refused = await call(client, 'order_place', input)
    expect(refused.structuredContent).toMatchObject({ code: 'NEEDS_CLARIFICATION' })
    expect(textOf(refused)).toBe(
      `**${hasNoPlace('Nothing was opened')}** (NEEDS_CLARIFICATION)\n\n${askInOneSentence('order_place')}`,
    )
    const unsure = await call(client, 'order_place', { drink: 'latte', confidence: 0.4 })
    expect(textOf(unsure)).toBe(
      `**${notSure('Nothing was opened')}** (NEEDS_CLARIFICATION)\n\n${askInOneSentence('order_place')}`,
    )
  })

  test('sends nothing when something has no place, or it is not sure enough', async () => {
    const answer = createAnswer()
    const { send, charges } = await openShop({ answer })
    const refused = await send([['CONFIRM']], { unmatched: ['honey'] })
    const text = textOf(refused)
    expect(text).toContain(`**${hasNoPlace('Nothing was sent')}** (NEEDS_CLARIFICATION)`)
    expect(text).toContain('State: `review`')
    expect(text.endsWith(`\n\n${askInOneSentence('flow_send_event')}`)).toBe(true)
    const unsure = await send([['CONFIRM']], { confidence: 0.4 })
    expect(errorOf(unsure).message).toBe(notSure('Nothing was sent'))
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
    expect(textOf(opened).endsWith(`\n\n${notice}\n\n${onlyThat}`)).toBe(true)
    const noted = await send([['SET_NOTE', { note: 'Hot' }]], { unmatched })
    expect(snapshotOf(noted).context.note).toBe('Hot')
    expect(textOf(noted).endsWith(`\n\n${notice}\n\n${onlyThat}`)).toBe(true)
    expect(textOf(await call(client, 'order_place', { drink: 'latte' }))).not.toContain('no place')
  })

  test.each<[string, Partial<McpServerOptions>, number, number, boolean]>([
    ['the default of the server', {}, 0.2, 0.4, true],
    ['the default of the server', {}, 0.2, 0.5, false],
    ['a limit of the server', { minimumConfidence: 0.7 }, 0.5, 0.6, true],
    ['a limit of the server', { minimumConfidence: 0.7 }, 0.5, 0.7, false],
  ])(
    'below %s (%j), an intent from %d on opens at %d, and what it was taken for is news: %j',
    async (_, limits, own, confidence, isNews) => {
      const { flow } = createEmpty('hours.show')
      const intent = defineIntent({ flow, examples: ['Open?'], minimumConfidence: own })
      const mcp = serveFlows([{ flow, intent }], { view: { html: viewHtml }, ...limits })
      const opened = textOf(await call(await connectHttp(mcp), 'hours_show', { confidence }))
      expect(opened.endsWith(`\n\n${wentAheadUnsure}\n\n${onlyThat}`)).toBe(isNews)
      expect(opened.includes(oneLine)).toBe(!isNews)
      // Without a card the model tells them all of it anyway
      const blind = await connectHttp(mcp, { showsViews: false })
      expect(textOf(await call(blind, 'hours_show', { confidence }))).not.toContain(wentAheadUnsure)
    },
  )

  test('that it was not sure is no news to a user who said yes to it', async () => {
    const { registrations, refund } = createRefund()
    const [{ flow, ...running }, ...others] = registrations as [FlowRegistration, FlowRegistration]
    const intent = defineIntent({ flow, examples: ['Refund it'], minimumConfidence: 0.2 })
    const mcp = serveFlows([{ ...running, flow, intent }, ...others], { view: { html: viewHtml } })
    const client = await connectHttp(mcp, { answer: accept })
    const opened = await call(client, 'refund_run', { order: 'A1', confidence: 0.4 })
    expect(snapshotOf(opened).state).toBe('refunded')
    expect(refund).toHaveBeenCalledTimes(1)
    expect(textOf(opened)).not.toContain(wentAheadUnsure)
    expect(textOf(opened)).toContain(oneLine)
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
    expect(snapshotOf(first)).toMatchObject({ state: 'placed', context: { orderId: 'A1' } })
    expect(snapshotOf(second)).toMatchObject({ state: 'placed', context: { orderId: 'A1' } })
    expect(new Set(charges).size).toBe(1)
    expect(orders.size).toBe(1)
  })

  test('is taken by another server with the same secret, and by none with another', async () => {
    const secret = 'a secret of at least thirty-two bytes'
    const sending = { name: 'flow_send_event', input: orderWith([['CONFIRM']]) }
    const one = createShop({ secret })
    const other = createShop({ secret })
    const params = yesTo(await speakByHand(one.mcp)(sending))
    const placed = await speakByHand(other.mcp)({ ...sending, params })
    expect(snapshotOf(placed).state).toBe('placed')
    expect(one.charges).toEqual([])
    expect(other.charges).toHaveLength(1)

    const stranger = createShop()
    const refused = await speakByHand(stranger.mcp)({ ...sending, params })
    expect(errorOf(refused).code).toBe('PERMISSION_DENIED')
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
    expect(textOf(result).endsWith(`\n\n${pressTheButton}\n\n${onlyThat}`)).toBe(true)

    const blind = await connectHttp(mcp, { answer, showsViews: false })
    expect(errorOf(await call(blind, 'flow_send_event', input)).message).toBe(cannotAsk)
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
    expect(textOf(await send([['CONFIRM']])).endsWith(`\n\n${pressTheButton}\n\n${onlyThat}`)).toBe(
      true,
    )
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
      const refused = await speak({ name, params, ...other })
      expect(errorOf(refused)).toEqual({
        code: 'PERMISSION_DENIED',
        message: notValid,
      })
    }
    expect(charges).toEqual([])
  })

  test('that came too late is told to the user, who takes it for done', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { send, charges } = await openShop({
        answer() {
          vi.setSystemTime(Date.now() + 11 * 60 * 1000)
          return accept()
        },
      })
      const result = await send([['CONFIRM']])
      expect(textOf(result)).toBe(`**${notValid}** (PERMISSION_DENIED)\n\n${tellThem}`)
      expect(charges).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  test.each<[string, ElicitResult, string]>([
    [
      'declines',
      { action: 'decline' },
      'The user did not confirm this, so nothing changed. Do not send it again unless they ask for it.',
    ],
    [
      'leaves the box empty',
      { action: 'accept', content: {} },
      'The user did not confirm this, so nothing changed. Do not send it again unless they ask for it.',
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
    expect(textOf(result)).toBe(`**${message}** (PERMISSION_DENIED)\n\n${tellThem}`)
    expect(charges).toEqual([])
  })

  test('a host that cannot ask gets the card, with everything before the last event done', async () => {
    const { send, charges } = await openShop()
    const result = await send([['SET_NOTE', { note: 'Hot' }], ['CONFIRM']], { replaces: 'flow-1' })
    expect(result.isError).toBeUndefined()
    expect(snapshotOf(result)).toMatchObject({ state: 'review', context: { note: 'Hot' } })
    expect(viewOf(result)).toMatchObject({ replaces: 'flow-1', token: expect.any(String) })
    expect(textOf(result).endsWith(`\n\n${pressTheButton}\n\n${onlyThat}`)).toBe(true)
    // It is told before the call too, and none of its events is offered for it
    expect(textOf(result)).toContain(`takes: \`SET_NOTE(note)\`.\n${areTheirs}\n`)
    expect(charges).toEqual([])
  })

  test('and the model says what the card has no place for', async () => {
    const { send } = await openShop({}, { whenUnmatched: 'proceed' })
    const result = await send([['CONFIRM']], { unmatched: ['honey'] })
    expect(
      textOf(result).endsWith(
        `\n\n${pressTheButton}\n\n${wentOnWithout('"honey"')}\n\n${onlyThose}`,
      ),
    ).toBe(true)
  })

  test('so does one on an older revision over HTTP, which cannot say what it can', async () => {
    const { mcp, charges } = createShop()
    const connection = { session: ada, answer: accept, showsViews: false }
    const client = await connectHttp(mcp, connection, 'legacy')
    const result = await call(client, 'flow_send_event', orderWith([['CONFIRM']]))
    expect(
      textOf(result).endsWith(
        `\n\n${howToChange}\n\n${perhapsPressTheButton}\n\n${perhapsOnlyThat}`,
      ),
    ).toBe(true)
    expect(charges).toEqual([])
  })

  test.each<[string, ConnectOptions, Partial<McpServerOptions>]>([
    ['a host without views', { showsViews: false }, {}],
    ['a server without a view', {}, { view: undefined }],
  ])('%s that cannot ask gets a refusal', async (_what, connection, options) => {
    const { send, charges } = await openShop(connection, options)
    const result = await send([['CONFIRM']])
    expect(result.isError).toBe(true)
    expect(errorOf(result)).toEqual({ code: 'PERMISSION_DENIED', message: cannotAsk })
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
