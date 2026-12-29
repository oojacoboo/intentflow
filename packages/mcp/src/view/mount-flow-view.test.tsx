// @vitest-environment jsdom
import { FlowError } from '@intentflow/core'
import {
  createClientRegistry,
  useFlowDispatch,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from '@intentflow/react'
import type { CallToolResult } from '@modelcontextprotocol/client'
import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createGate } from '../coffee.test.fixture.ts'
import { snapshotOf } from '../connect.test.fixture.ts'
import { createOrders, orderFlows } from '../orders.test.fixture.ts'
import { FLOW_META_KEY, RUN_TOOL } from '../ui-protocol.ts'
import type { FlowViewOptions, FlowViewStripProps } from '../view.ts'
import {
  aMoment,
  preparePage,
  removeCards,
  startConversation,
  type Card,
  type DrawOptions,
} from './cards.test.fixture.tsx'

beforeEach(preparePage)
afterEach(removeCards)

/** All that views left in the browser, by key */
const storedTexts = () => Object.fromEntries(Object.entries(localStorage)) as Record<string, string>

const alertOf = async ({ ui }: Card) => (await ui.findByRole('alert')).textContent
const noticeOf = async ({ ui }: Card) => (await ui.findByRole('status')).textContent

/** As the server answers a host that did not say it has MCP Apps */
const withoutToken = (result: CallToolResult): CallToolResult => ({
  ...result,
  _meta: { [FLOW_META_KEY]: snapshotOf(result) },
})

const inShort =
  'Speak to them as to a customer, of what they asked for, such as their order or their booking, and never of a card on the screen, a Flow or a tool.'

describe('a press', () => {
  test('without a handler makes no call', async () => {
    const { show } = await startConversation()
    const { ui, press, host } = await show()
    expect(await ui.findByRole('region', { name: 'Order on mcp' })).toBeTruthy()
    await press('Note')
    expect(await ui.findByText('Note: !')).toBeTruthy()
    await press('Note')
    expect(await ui.findByText('Note: !!')).toBeTruthy()
    await press('Close')
    expect(await ui.findByText('This has ended.')).toBeTruthy()
    expect(host.calls).toEqual([])
  })

  test('with one makes one', async () => {
    const { show, charges } = await startConversation()
    const card = await show()
    await card.press('Confirm')
    expect(await card.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(card.host.calls).toHaveLength(1)
    expect(card.host.calls[0]).toMatchObject({
      name: RUN_TOOL,
      arguments: {
        viewToken: expect.any(String),
        type: 'handle',
        intentId: 'order.place',
        instanceId: card.instanceId,
        event: { type: 'CONFIRM' },
      },
    })
    expect(charges).toHaveLength(1)
  })

  test('is shown at once, while its handler runs', async () => {
    const { show } = await startConversation()
    const { ui, press, host } = await show()
    const answer = createGate()
    host.answerCalls(async (call, pass) => {
      await answer.opened
      return pass(call)
    })
    await press('Confirm')
    expect(await ui.findByText('Paying')).toBeTruthy()
    answer.open()
    expect(await ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
  })

  test('in the card of an order whose answer was lost finds that order', async () => {
    const { send, draw, orders, stock, charges } = await startConversation({
      confirm: 'trust-host',
      handlerTimeoutMs: 50,
    })
    const lost = createGate()
    stock.afterOrder = () => lost.opened
    const result = await send('CONFIRM')
    expect(orders.size).toBe(1)
    stock.afterOrder = undefined
    const card = await draw(result)
    expect(await alertOf(card)).toBe(
      'This was interrupted, and we could not see whether it went through. Press again to find out.',
    )
    await card.press('Confirm')
    expect(await card.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(charges[1]).toBe(charges[0])
    expect(orders.size).toBe(1)
  })

  test('that follows another right away counts too', async () => {
    const { show, charges } = await startConversation()
    const { ui, press, host } = await show()
    await ui.findByRole('button', { name: 'More' })
    ui.getByRole('button', { name: 'More' }).click()
    await press('Confirm')
    await ui.findByRole('heading', { name: 'Order A1' })
    expect(host.calls.map((call) => call.arguments?.event)).toEqual([
      { type: 'SET_QUANTITY', quantity: 3 },
      { type: 'CONFIRM' },
    ])
    expect(host.calls[1]?.arguments?.props).toMatchObject({ quantity: 3 })
    expect(charges).toHaveLength(1)
  })
})

describe('a call that goes wrong', () => {
  test('a lost call puts the Flow back and the next press has the same key', async () => {
    const { show, charges, orders } = await startConversation()
    const card = await show()
    card.host.answerCalls(async (call, pass) => {
      await pass(call)
      throw new Error('socket hang up')
    })
    await card.press('Confirm')
    expect(await alertOf(card)).toBe('The service cannot be reached. Please try again.')
    card.host.answerCalls((call, pass) => pass(call))
    await card.press('Confirm')
    expect(await card.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(charges).toHaveLength(2)
    expect(charges[1]).toBe(charges[0])
    expect(orders.size).toBe(1)
  })

  test.each([
    ['refuses', { isError: true, content: [{ type: 'text' as const, text: 'Not allowed' }] }],
    ['answers in its own form', { content: [], structuredContent: { ok: true } }],
  ])('a host that %s has the effect of a lost connection', async (_what, answer) => {
    const { show, charges } = await startConversation()
    const card = await show()
    card.host.answerCalls(async () => answer)
    await card.press('Confirm')
    expect(await alertOf(card)).toBe('The service cannot be reached. Please try again.')
    expect(charges).toEqual([])
  })

  test('shows why a handler failed, and lets the user try again', async () => {
    const { show, failures, charges } = await startConversation()
    const card = await show()
    failures.push(new FlowError('MUTATION_FAILED', 'Your card was declined'))
    await card.press('Confirm')
    expect(await alertOf(card)).toBe('Your card was declined')
    await card.press('Confirm')
    expect(await card.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(charges).toHaveLength(1)
  })

  test('an error with a code of a newer server is shown all the same', async () => {
    const { show } = await startConversation()
    const card = await show()
    const message = 'Come back tomorrow.'
    const error = { code: 'TOO_NEW', message, recoverable: true, category: 'external' }
    card.host.answerCalls(async () => ({ content: [], structuredContent: { error } }))
    await card.press('Confirm')
    expect(await alertOf(card)).toBe(message)
  })

  test('a card from before a restart says what to do', async () => {
    const { open } = await startConversation()
    const result = await open()
    const { draw, charges } = await startConversation()
    const card = await draw(result)
    await card.press('Confirm')
    expect(await alertOf(card)).toBe('This can no longer be used. Ask for it again in the chat.')
    expect(charges).toEqual([])
  })
})

describe('Flows within a view', () => {
  test('shows a child Flow, and what its end did to the parent', async () => {
    const { show } = await startConversation()
    const { ui, press, host } = await show()
    await press('Add Item')
    await press('Take mocha')
    expect(await ui.findByText('2 x <b>latte</b>, mocha for 4.5')).toBeTruthy()
    expect(ui.queryByRole('button', { name: 'Take mocha' })).toBeNull()
    // One to open the menu, one for the handler of its end
    expect(host.calls.map((call) => call.arguments?.type)).toEqual(['hydrate', 'handle'])
  })

  test('opens a follow-up beside the receipt, inline', async () => {
    const { show } = await startConversation()
    const { ui, press } = await show(
      'order_place',
      {},
      {
        container: ({ displayMode, accessibilityLabel, children }) => (
          <article aria-label={`${accessibilityLabel}, ${displayMode}`}>{children}</article>
        ),
      },
    )
    expect(await ui.findByRole('article', { name: 'Place Order, inline' })).toBeTruthy()
    await press('Confirm')
    await press('Track It')
    expect(await ui.findByText('Your order is brewing')).toBeTruthy()
    // It is fullscreen on a page
    await press('Order Another')
    await waitFor(() =>
      expect(ui.getAllByRole('article', { name: 'Place Order, inline' })).toHaveLength(2),
    )
  })

  test('has the time of the server', async () => {
    const { show } = await startConversation()
    const { ui, press, host } = await show()
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2001-01-01T00:00:00Z'))
    host.answerCalls(async (call, pass) => {
      const answer = await pass(call)
      const { result } = answer.structuredContent as { result: object }
      const openedAt = '2030-01-01T00:00:00.000Z'
      return { ...answer, structuredContent: { result: { ...result, openedAt } } }
    })
    await press('Order Another')
    expect(await ui.findByText('1 x <b>mocha</b> for 4.5')).toBeTruthy()
    vi.restoreAllMocks()
    const stored = Object.entries(storedTexts()).find(([key]) => key.includes('neighbours'))
    expect(JSON.parse(String(stored?.[1]))).toMatchObject([
      { openedAt: expect.stringMatching(/^20[^3]/) },
      { openedAt: '2030-01-01T00:00:00.000Z' },
    ])
  })
})

test('hands a prompt to the conversation of the host', async () => {
  const { show } = await startConversation()
  const card = await show()
  await card.press('Ask')
  await waitFor(() =>
    expect(card.host.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'What is a mocha?' }] },
    ]),
  )
  card.host.refuseMessages()
  await card.press('Ask')
  expect(await alertOf(card)).toBe('The message was not sent.')
})

function NewChat() {
  const { clear } = useIntentFlow()
  return <button onClick={() => void clear()}>New Chat</button>
}

test("no component can end the conversation, which is the host's", async () => {
  const registry = createClientRegistry({ 'order.place': NewChat })
  const { open, draw } = await startConversation()
  const result = await open()
  for (const shown of [result, withoutToken(result)]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const { ui, press } = await draw(shown, { registry })
    // oxlint-disable-next-line no-await-in-loop
    await press('New Chat')
    // oxlint-disable-next-line no-await-in-loop
    await aMoment()
    expect(ui.getByRole('button', { name: 'New Chat' })).toBeTruthy()
  }
})

describe('a view that only shows', () => {
  test('without its token the view only shows', async () => {
    const { open, draw, charges } = await startConversation()
    const result = await open()
    const { ui, press, host } = await draw(withoutToken(result))
    const confirm = await ui.findByRole<HTMLButtonElement>('button', { name: 'Confirm' })
    expect(confirm.disabled).toBe(true)
    // Also for a component that does not ask whether it can
    await press('Note')
    await press('More')
    await press('Close')
    await press('Order Another')
    await aMoment()
    expect(ui.getByText('2 x <b>latte</b> for 4.5')).toBeTruthy()
    expect(ui.queryByText('Note: !')).toBeNull()
    expect(host.calls).toEqual([])
    expect(charges).toEqual([])
    // What it says in the chat needs no Flow
    await press('Ask')
    await waitFor(() => expect(host.messages).toHaveLength(1))
  })

  test('a host that says readOnly gets no buttons', async () => {
    const { open, draw } = await startConversation()
    const result = await open()
    const first = await draw(result, { viewState: { maxBytes: 100_000 } })
    await first.press('Note')
    await waitFor(() => expect(first.host.states).toHaveLength(1))
    first.remove()

    const keptState = first.host.states[0] as Record<string, unknown>
    const viewState = { maxBytes: 100_000, readOnly: true }
    const { ui, press, host } = await draw(result, { viewState, keptState })
    // As the user left it
    expect(await ui.findByText('Note: !')).toBeTruthy()
    expect(ui.getByRole<HTMLButtonElement>('button', { name: 'Confirm' }).disabled).toBe(true)
    await press('Note')
    await aMoment()
    expect(ui.getByText('Note: !')).toBeTruthy()
    expect(host.states).toEqual([])
    expect(host.calls).toEqual([])
  })
})

/** Draws a card, has the user choose and order in it, and draws it again */
async function orderAndDrawAgain(
  options: DrawOptions,
  next: (first: Card) => DrawOptions = () => options,
) {
  const conversation = await startConversation()
  const result = await conversation.open()
  const first = await conversation.draw(result, options)
  await first.press('Note')
  await aMoment()
  first.remove()
  const second = await conversation.draw(result, next(first))
  return { ...conversation, result, first, second }
}

const Ended = ({ snapshot: { title, status } }: Pick<FlowViewStripProps, 'snapshot'>) => (
  <p>{`${title} is ${status}`}</p>
)

describe('drawn again it shows what the user chose', () => {
  test('with view state', async () => {
    const viewState = { maxBytes: 100_000 }
    const kept = ({ host }: Card) => ({
      viewState,
      keptState: host.states.at(-1) as Record<string, unknown>,
    })
    const { second, result, draw } = await orderAndDrawAgain({ viewState }, kept)
    expect(await second.ui.findByText('Note: !')).toBeTruthy()
    // The host keeps it, so the browser has no copy
    expect(JSON.stringify(storedTexts())).not.toContain('records')
    await second.press('Confirm')
    await second.ui.findByRole('heading', { name: 'Order A1' })
    // At once: the host takes the view away before the half second is over
    await second.host.bridge.teardownResource({})
    const third = await draw(result, kept(second))
    expect(await third.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
  })

  test('with `localStorage`', async () => {
    const { second, result, draw } = await orderAndDrawAgain({})
    expect(await second.ui.findByText('Note: !')).toBeTruthy()
    await second.press('Confirm')
    await second.ui.findByRole('heading', { name: 'Order A1' })
    second.remove()
    const third = await draw(result)
    expect(await third.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    await third.press('Close')
    expect(await noticeOf(third)).toBe('This has ended.')
    third.remove()
    expect(await noticeOf(await draw(result))).toBe('This has ended.')
  })

  test('also what became of a finished Flow that was closed', async () => {
    const { show, draw } = await startConversation()
    const card = await show('order_place', {}, { ended: Ended })
    await card.press('Confirm')
    await card.ui.findByRole('heading', { name: 'Order A1' })
    await card.press('Close')
    expect(await card.ui.findByText('Place Order is done')).toBeTruthy()
    expect(card.ui.queryByRole('status')).toBeNull()
    card.remove()
    const again = await draw(card.result, { ended: Ended })
    expect(await again.ui.findByText('Place Order is done')).toBeTruthy()

    // One that was closed before it was finished has nothing to say
    const given = await show('order_place', {}, { ended: Ended })
    await given.press('Close')
    expect(await noticeOf(given)).toBe('This has ended.')
  })

  test('with neither it is as it was opened, and a press gets the first answer again', async () => {
    vi.stubGlobal('localStorage', undefined)
    const { second, result, draw, orders, charges } = await orderAndDrawAgain({})
    expect(await second.ui.findByRole('button', { name: 'Confirm' })).toBeTruthy()
    expect(second.ui.queryByText('Note: !')).toBeNull()
    await second.press('Confirm')
    await second.ui.findByRole('heading', { name: 'Order A1' })
    second.remove()
    const third = await draw(result)
    await third.press('Confirm')
    expect(await third.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(charges[1]).toBe(charges[0])
    expect(orders.size).toBe(1)
  })

  test('and a press that was under way can be made again with the same key', async () => {
    const { open, draw, charges, orders } = await startConversation()
    const result = await open()
    const first = await draw(result)
    first.host.answerCalls(async (call, pass) => {
      await pass(call)
      return new Promise(() => {})
    })
    await first.press('Confirm')
    await first.ui.findByText('Paying')
    await aMoment()
    first.remove()
    const second = await draw(result)
    expect(await alertOf(second)).toBe(
      'This was interrupted, and we could not see whether it went through. Press again to find out.',
    )
    await second.press('Confirm')
    expect(await second.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(charges[1]).toBe(charges[0])
    expect(orders.size).toBe(1)
  })
})

test('no view keeps the token', async () => {
  const { open, draw } = await startConversation()
  const result = await open()
  const viewState = { maxBytes: 100_000 }
  const cards = [await draw(result), await draw(result, { viewState })]
  for (const card of cards) {
    // oxlint-disable-next-line no-await-in-loop -- one card after the other
    await card.press('Confirm')
    // oxlint-disable-next-line no-await-in-loop
    await card.ui.findByRole('heading', { name: 'Order A1' })
  }
  await waitFor(() => expect(cards[1]?.host.states).not.toEqual([]))
  await aMoment()
  const token = String(cards[0]?.host.calls[0]?.arguments?.viewToken)
  expect(token.length).toBeGreaterThan(20)
  const kept = JSON.stringify([storedTexts(), cards.map(({ host }) => host.states)])
  expect(kept).toContain('records')
  expect(kept).not.toContain(token)
  expect(JSON.stringify(cards.map(({ host }) => host.modelContext))).not.toContain(token)
})

describe('what the model learns', () => {
  test('tells the model once for several quick changes, and nothing after it closed', async () => {
    const { show, draw, open } = await startConversation()
    const card = await show()
    const { modelContext } = card.host
    await card.press('Note')
    await card.press('Note')
    await card.press('Note')
    await waitFor(() => expect(modelContext).toHaveLength(1))
    expect(modelContext[0]).toContain('The card "Place Order" is open')
    expect(modelContext[0]).toContain('"note": "!!!"')
    expect(modelContext[0]).toContain(card.instanceId)

    // A change that the newer card takes the place of before it was told
    await card.press('Note')
    await draw(await open('order_place', { replaces: card.instanceId }))
    expect(await noticeOf(card)).toBe('There is a newer one below.')
    await aMoment()
    expect(modelContext).toHaveLength(1)
  })

  test('tells it what the user ordered and closed, and what went wrong', async () => {
    const { show, failures } = await startConversation()
    const { press, host, ui } = await show()
    failures.push(new FlowError('MUTATION_FAILED', 'Your card was declined'))
    await press('Confirm')
    await waitFor(() => expect(host.modelContext.at(-1)).toContain('Your card was declined'))
    await press('Confirm')
    await ui.findByRole('heading', { name: 'Order A1' })
    await waitFor(() => expect(host.modelContext.at(-1)).toContain('shows them what came of it.'))
    await press('Close')
    await waitFor(() =>
      expect(host.modelContext.at(-1)).toContain('The card "Place Order" is closed.'),
    )
  })

  test('of a child that has ended and still waits for its parent it learns nothing', async () => {
    const { show } = await startConversation()
    const { press, host, ui } = await show()
    await press('Add Item')
    await waitFor(() => expect(host.modelContext.at(-1)).toContain('The card "Menu" is open'))
    const answer = createGate()
    host.answerCalls(async (call, pass) => {
      await answer.opened
      return pass(call)
    })
    await press('Take mocha')
    await waitFor(() => expect(host.modelContext).toHaveLength(2))
    expect(host.modelContext[1]).toContain('in the state `review`')
    expect(host.modelContext[1]).not.toContain('"Menu"')
    answer.open()
    expect(await ui.findByText('2 x <b>latte</b>, mocha for 4.5')).toBeTruthy()
  })

  test('says nothing when it is only drawn, or the host does not take it', async () => {
    const { open, draw, show } = await startConversation()
    const result = await open()
    const first = await draw(result)
    await first.press('Note')
    await waitFor(() => expect(first.host.modelContext).toHaveLength(1))
    first.remove()
    const again = await draw(result)
    await again.ui.findByText('Note: !')
    const deaf = await show('order_place', {}, { takesModelContext: false })
    await deaf.press('Note')
    await aMoment()
    expect(again.host.modelContext).toEqual([])
    expect(deaf.host.modelContext).toEqual([])
  })
})

const describeForModel: FlowViewOptions['describeForModel'] = (
  { state, context, props },
  { presentation },
) =>
  state === 'placed'
    ? `Order ${String(context['orderId'])} was placed.`
    : `${presentation === 'card' ? 'The order' : 'Not placed'}: ${String(props['quantity'])} lattes.`

const howToChange = (instanceId: string, events: string) =>
  `- instanceId \`${instanceId}\`, open, in the state \`review\`. What they do on it you learn only from what it reports, so it can be further along than this.
- For a change, call \`order_place\` with the whole input as it should be then, and this instanceId in "replaces".
- For a change which that input has no field for, \`flow_send_event\` takes: ${events}.`

describe('how a report tells it', () => {
  const asTheUserSeesIt = `This is how the card stands now, in place of what you read of it before. The user did this on the card and sees it there, so it is no news to them. It is here for what they write next: answer that, and leave the rest of this out. What is finished is done. If they want it changed, say that it is done, and do it once more only if they ask for another one. ${inShort}`
  const onScreen =
    'The card "Place Order" is open on the user\'s screen. It shows them all of this, and they go on there.'

  test('as a result does beside a card, with the words of the application', async () => {
    const { show } = await startConversation({ describeForModel })
    const { press, host, instanceId } = await show('order_place', {}, { describeForModel })
    await press('More')
    await waitFor(() => expect(host.modelContext).toHaveLength(1))
    expect(host.modelContext[0])
      .toBe(`${onScreen} Some steps are theirs alone, with the buttons on the card: from the chat they cannot be taken.

What it holds, for when they write again:

The order: 3 lattes.

${howToChange(instanceId, '`SET_NOTE(note)`')}
- Theirs alone, on the card: \`SET_QUANTITY\`, \`CONFIRM\`.

${asTheUserSeesIt}`)
    await press('Confirm')
    await waitFor(() => expect(host.modelContext).toHaveLength(2))
    expect(host.modelContext[1])
      .toBe(`The card "Place Order" is on the user's screen and shows them what came of it.

What it holds, for when they write again:

Order A1 was placed.

- instanceId \`${instanceId}\`, finished, in the state \`placed\`.

${asTheUserSeesIt}`)
  })

  test('with the last step where the model can send that', async () => {
    const { show } = await startConversation({ confirm: 'trust-host' })
    const { press, host, instanceId } = await show('order_place', {}, { describeForModel })
    await press('More')
    await waitFor(() => expect(host.modelContext).toHaveLength(1))
    const events = '`SET_NOTE(note)`, `SET_QUANTITY(quantity)`, `CONFIRM`'
    expect(host.modelContext[0]).toBe(`${onScreen}

What it holds, for when they write again:

The order: 3 lattes.

${howToChange(instanceId, events)}

${asTheUserSeesIt}`)
  })

  test('with every event of a Flow whose handlers only read, also where the host cannot ask', async () => {
    const { show } = await startConversation({ readOnlyFlows: ['order.track'] })
    const { press, host } = await show('order_track')
    await press('Refresh')
    await waitFor(() => expect(host.modelContext).toHaveLength(1))
    expect(host.modelContext[0]).toContain('"progress": "ready"')
    expect(host.modelContext[0]).toContain('`flow_send_event` takes: `REFRESH`.')
    expect(host.modelContext[0]).not.toContain('alone')
  })

  test('with what the user is to hear as a plain sentence, because they read it there', async () => {
    const { show } = await startConversation()
    const { press, host } = await show(
      'order_place',
      {},
      { describeForModel: () => ({ text: 'No order.', tellUser: 'It was declined.' }) },
    )
    await press('Confirm')
    await waitFor(() => expect(host.modelContext).toHaveLength(1))
    expect(host.modelContext[0]).toContain('\n\nNo order.\n\n- instanceId ')
    expect(host.modelContext[0]?.endsWith(`\n\nIt was declined.\n\n${asTheUserSeesIt}`)).toBe(true)
    expect(host.modelContext[0]).not.toMatch(/Tell (them|the user)/)
  })

  test('with the data where the application says nothing', async () => {
    const { show } = await startConversation()
    const { press, host } = await show()
    await press('Note')
    await waitFor(() => expect(host.modelContext).toHaveLength(1))
    expect(host.modelContext[0]).toContain('Its data:\n')
    expect(host.modelContext[0]?.endsWith(`\n\n${asTheUserSeesIt}`)).toBe(true)
  })

  test('not at all when nothing changed that the model may know of', async () => {
    const { show } = await startConversation()
    const { press, host, ui } = await show('order_place', {}, { describeForModel })
    await press('Note')
    await ui.findByText('Note: !')
    await aMoment()
    expect(host.modelContext).toEqual([])
  })

  test('with the data when the words break, and the card goes on', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = new Error('No label')
    const { show } = await startConversation()
    const { press, host, ui } = await show(
      'order_place',
      {},
      {
        describeForModel() {
          throw broken
        },
      },
    )
    await press('Confirm')
    await ui.findByRole('heading', { name: 'Order A1' })
    await waitFor(() => expect(host.modelContext.at(-1)).toContain('"orderId": "A1"'))
    expect(report).toHaveBeenCalledWith('describeForModel broke', broken)
  })
})

function Strip({ snapshot, isCollapsed, onToggle }: FlowViewStripProps) {
  return (
    <button
      aria-label={`Strip of ${snapshot.title}`}
      aria-expanded={!isCollapsed}
      onClick={onToggle}
    />
  )
}

/** As the user sees the first Flow of a card */
function looksOf({ ui, element }: Card): string {
  const [strip] = ui.queryAllByRole('button', { name: /^Strip of/, hidden: true })
  if (!strip) return element.querySelector('section, p, h2, button') ? 'open' : 'gone'
  return strip.getAttribute('aria-expanded') === 'true' ? 'open with a strip' : 'collapsed'
}

const refuse = () => {
  throw new DOMException('The sandbox has none', 'SecurityError')
}

describe('the cards of one conversation', () => {
  const withStrip = { strip: Strip }

  test('a newer Flow that replaces this one closes it', async () => {
    const { show } = await startConversation()
    const first = await show()
    await first.ui.findByRole('button', { name: 'Confirm' })
    const second = await show('order_place', { quantity: 3, replaces: first.instanceId })
    expect(await noticeOf(first)).toBe('There is a newer one below.')
    expect(first.ui.queryByRole('button')).toBeNull()
    expect(await second.ui.findByText('3 x <b>latte</b> for 4.5')).toBeTruthy()
    expect(second.ui.queryByRole('status')).toBeNull()
  })

  test('it stays closed when it is drawn again, also after the newer one is gone', async () => {
    const { open, draw, show } = await startConversation()
    const result = await open()
    const first = await draw(result)
    await first.ui.findByRole('button', { name: 'Confirm' })
    const second = await show('order_place', { replaces: first.instanceId })
    await noticeOf(first)
    await aMoment()
    first.remove()
    await second.press('Close')
    const again = await draw(result)
    expect(await noticeOf(again)).toBe('This has ended.')
    expect(again.ui.queryByRole('button')).toBeNull()
  })

  test('a receipt does not close', async () => {
    const { show } = await startConversation()
    const first = await show()
    await first.press('Confirm')
    await first.ui.findByRole('heading', { name: 'Order A1' })
    const second = await show('order_place', { replaces: first.instanceId })
    await second.ui.findByRole('button', { name: 'Confirm' })
    await aMoment()
    expect(first.ui.getByRole('heading', { name: 'Order A1' })).toBeTruthy()
    expect(first.ui.queryByRole('status')).toBeNull()
  })

  test('one whose handler is at work shows how it ended', async () => {
    const { show } = await startConversation()
    const first = await show()
    const answer = createGate()
    first.host.answerCalls(async (call, pass) => {
      await answer.opened
      return pass(call)
    })
    await first.press('Confirm')
    await first.ui.findByText('Paying')
    await show('order_place', { replaces: first.instanceId })
    await aMoment()
    expect(first.ui.getByText('Paying')).toBeTruthy()
    answer.open()
    expect(await first.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
  })

  test('and closes when its handler failed, because it is still open then', async () => {
    const { show, failures } = await startConversation()
    const first = await show()
    const answer = createGate()
    first.host.answerCalls(async (call, pass) => {
      await answer.opened
      return pass(call)
    })
    failures.push(new Error('No route to the API'))
    await first.press('Confirm')
    await first.ui.findByText('Paying')
    const second = await show('order_place', { replaces: first.instanceId })
    await second.ui.findByRole('button', { name: 'Confirm' })
    await aMoment()
    expect(first.ui.getByText('Paying')).toBeTruthy()
    answer.open()
    expect(await noticeOf(first)).toBe('There is a newer one below.')
    expect(first.ui.queryByRole('button')).toBeNull()
  })

  test('the older order opens again, with its strip, when the newer one is closed in its card', async () => {
    const { show } = await startConversation()
    const first = await show('order_place', {}, withStrip)
    await first.ui.findByRole('button', { name: 'Confirm' })
    const second = await show('order_place', { drink: 'mocha' }, withStrip)
    await waitFor(() => expect(looksOf(first)).toBe('collapsed'))
    await second.press('Close')
    await waitFor(() => expect(looksOf(first)).toBe('open with a strip'))
  })

  test('another one of the same Flow collapses it, and one of another intent does not', async () => {
    const { show } = await startConversation()
    const first = await show('order_place', {}, withStrip)
    await show('order_track', {}, withStrip)
    await aMoment()
    expect(looksOf(first)).toBe('open')
    const second = await show('order_place', { drink: 'mocha' }, withStrip)
    await waitFor(() => expect(looksOf(first)).toBe('collapsed'))
    expect(looksOf(second)).toBe('open')
    // The Flow is still there, and a press on its strip opens it
    await first.press('Strip of Place Order')
    await waitFor(() => expect(looksOf(first)).toBe('open with a strip'))
    expect(first.ui.getByText('2 x <b>latte</b> for 4.5')).toBeTruthy()
  })

  test('one that collapses on any Flow does so for every newer one', async () => {
    const { show } = await startConversation()
    const menu = await show('menu_browse', {}, withStrip)
    await menu.ui.findByRole('button', { name: 'Take mocha' })
    const track = await show('order_track', {}, withStrip)
    await waitFor(() => expect(looksOf(menu)).toBe('collapsed'))
    await track.ui.findByText('Your order is brewing')
    expect(looksOf(track)).toBe('open')
  })

  test('nothing collapses without a strip', async () => {
    const { show } = await startConversation()
    const first = await show()
    await show('order_place', { drink: 'mocha' })
    await first.press('Order Another')
    await waitFor(() => expect(first.ui.getAllByRole('region')).toHaveLength(2))
    for (const order of first.ui.getAllByRole('region'))
      expect(order.closest('[hidden]')).toBeNull()
  })

  test('a view that is drawn late does not count as newer', async () => {
    const { open, draw } = await startConversation()
    const older = await open()
    const newer = await draw(await open('order_place', { drink: 'mocha' }), withStrip)
    await newer.ui.findByRole('button', { name: 'Confirm' })
    const late = await draw(older, withStrip)
    await waitFor(() => expect(looksOf(late)).toBe('collapsed'))
    await aMoment()
    expect(looksOf(newer)).toBe('open')
  })

  test('a card that is named in replaces closes, whatever the clocks say', async () => {
    const { open, draw } = await startConversation()
    // From a process whose clock is ahead
    const future = await open()
    const { _meta: meta } = future
    const view = meta?.['ing.intentflow/view'] as { records: { openedAt: string }[] }
    const record = view.records[0]!
    record.openedAt = '2090-01-01T00:00:00.000Z'
    const first = await draw(future)
    await first.ui.findByRole('button', { name: 'Confirm' })
    await draw(await open('order_place', { replaces: first.instanceId }))
    expect(await noticeOf(first)).toBe('There is a newer one below.')
  })

  test('a card that was not drawn when it was replaced closes when it is', async () => {
    const { open, draw, show } = await startConversation()
    const older = await open()
    const { instanceId } = snapshotOf(older)
    const newer = await show('order_place', { replaces: instanceId })
    await newer.ui.findByRole('button', { name: 'Confirm' })
    expect(await noticeOf(await draw(older))).toBe('There is a newer one below.')
  })

  test('the cards of another conversation or another server do not count', async () => {
    const { open, draw } = await startConversation()
    const inChat = (chat: string) => open('order_place', {}, { 'openai/session': chat })
    const first = await draw(await inChat('one'), withStrip)
    await first.ui.findByRole('button', { name: 'Confirm' })
    await draw(await inChat('two'), withStrip)
    const other = await startConversation({ name: 'another shop' })
    await other.draw(await other.open('order_place', {}, { 'openai/session': 'one' }), withStrip)
    await aMoment()
    expect(looksOf(first)).toBe('open')
    await draw(await inChat('one'), withStrip)
    await waitFor(() => expect(looksOf(first)).toBe('collapsed'))
  })

  test('without a channel a card that is drawn later knows, and without storage one that is there', async () => {
    const { open, draw } = await startConversation()
    const orders = [await open(), await open()] as const
    vi.stubGlobal('BroadcastChannel', undefined)
    const newer = await draw(orders[1], withStrip)
    await newer.ui.findByRole('button', { name: 'Confirm' })
    const older = await draw(orders[0], withStrip)
    await waitFor(() => expect(looksOf(older)).toBe('collapsed'))
    vi.unstubAllGlobals()
    removeCards()

    preparePage()
    vi.stubGlobal('localStorage', undefined)
    const first = await draw(orders[0], withStrip)
    await first.ui.findByRole('button', { name: 'Confirm' })
    await draw(orders[1], withStrip)
    await waitFor(() => expect(looksOf(first)).toBe('collapsed'))
  })

  test('without storage and without a channel nothing breaks', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse)
    vi.stubGlobal('BroadcastChannel', refuse)
    const { show } = await startConversation()
    const first = await show('order_place', {}, withStrip)
    await first.ui.findByRole('button', { name: 'Confirm' })
    const second = await show('order_place', { replaces: first.instanceId }, withStrip)
    await second.press('Note')
    await aMoment()
    expect(looksOf(first)).toBe('open')
    await first.press('Confirm')
    expect(await first.ui.findByRole('heading', { name: 'Order A1' })).toBeTruthy()
    // Two Flows of one view need neither
    await first.press('Order Another')
    await waitFor(() => expect(looksOf(first)).toBe('collapsed'))
    vi.restoreAllMocks()
  })
})

/** The Flows about an order, one component for all of them, and a conversation with that shop */
async function startOrders() {
  const { registry, orders, readings } = createOrders()
  const conversation = await startConversation({ registry })
  const view = { flows: orderFlows, registry: orderRegistry }
  return {
    ...conversation,
    orders,
    /** What the reader was asked for since the last call of this */
    takeReadings: () => readings.splice(0),
    drawOrder: (result: Card['result'], options?: DrawOptions) =>
      conversation.draw(result, { ...view, ...options }),
    showOrder: async (tool: string, options?: DrawOptions) => {
      const result = await conversation.open(tool, tool === 'order_buy' ? {} : { orderId: '1001' })
      return conversation.draw(result, { ...view, ...options })
    },
  }
}

function OrderCard() {
  const { order } = useFlowProps() as { order?: { id: string; status: string } }
  const { events } = useFlowState()
  const dispatch = useFlowDispatch()
  return (
    <section>
      <p>{order ? `Order ${order.id} is ${order.status}` : 'No order'}</p>
      {events.map((type) => (
        <button key={type} onClick={() => void dispatch({ type } as never)}>
          {type}
        </button>
      ))}
    </section>
  )
}

const orderRegistry = createClientRegistry(
  Object.fromEntries(orderFlows.map(({ intentId }) => [intentId, OrderCard])),
)

const statusOf = ({ element }: Card) => element.querySelector('p')?.textContent

describe('a card about a record', () => {
  test('that is drawn again shows it as it is now', async () => {
    const { open, drawOrder, orders, takeReadings } = await startOrders()
    const result = await open('order_show', { orderId: '1001' })
    const first = await drawOrder(result)
    await waitFor(() => expect(takeReadings()).toEqual(['1001']))
    expect(statusOf(first)).toBe('Order 1001 is received')
    first.remove()

    orders.set('1001', { id: '1001', status: 'ready' })
    const again = await drawOrder(result)
    await waitFor(() => expect(statusOf(again)).toBe('Order 1001 is ready'))
    expect(takeReadings()).toEqual(['1001'])
    // The model hears of it, as of any other change
    await waitFor(() => expect(again.host.modelContext.at(-1)).toContain('ready'))
  })

  test('asks again once a handler has ended in another card, which a look is not', async () => {
    const { showOrder, takeReadings } = await startOrders()
    const show = await showOrder('order_show')
    const follow = await showOrder('order_follow')
    await waitFor(() => expect(statusOf(follow)).toBe('Order 1001 is received'))
    await aMoment()
    takeReadings()

    await follow.press('LOOK')
    await waitFor(() => expect(follow.host.calls.at(-1)?.arguments?.type).toBe('handle'))
    await aMoment()
    // The readings of the cards tell nobody anything either
    expect(takeReadings()).toEqual([])

    await show.press('HURRY')
    await waitFor(() => expect(statusOf(show)).toBe('Order 1001 is preparing'))
    await waitFor(() => expect(statusOf(follow)).toBe('Order 1001 is preparing'))
    await aMoment()
    expect(takeReadings()).toEqual(['1001', '1001'])
  })

  test('asks again when another card about it opens', async () => {
    const { showOrder, orders, takeReadings } = await startOrders()
    const show = await showOrder('order_show')
    await waitFor(() => expect(takeReadings()).toEqual(['1001']))
    await aMoment()
    orders.set('1001', { id: '1001', status: 'ready' })
    await showOrder('order_follow')
    await waitFor(() => expect(statusOf(show)).toBe('Order 1001 is ready'))
  })

  test('asks nothing when another one is only drawn again', async () => {
    const { showOrder, drawOrder, takeReadings } = await startOrders()
    const cards = [
      await showOrder('order_show'),
      await showOrder('order_follow'),
      await showOrder('order_show'),
    ]
    await aMoment()
    for (const card of cards) card.remove()
    takeReadings()
    for (const { result } of cards) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as a host draws them
      const { ui } = await drawOrder(result)
      // oxlint-disable-next-line no-await-in-loop
      await ui.findByText('Order 1001 is received')
    }
    await aMoment()
    expect(takeReadings()).toEqual(['1001', '1001', '1001'])
  })

  test('hears also of the handler of a child, which closes in the same step', async () => {
    const { showOrder } = await startOrders()
    const follow = await showOrder('order_follow')
    const show = await showOrder('order_show')
    await show.press('ASK')
    await show.press('CANCEL')
    await waitFor(() => expect(statusOf(follow)).toBe('Order 1001 is cancelled'))
    await waitFor(() => expect(statusOf(show)).toBe('Order 1001 is cancelled'))
  })

  test('asks nothing when another record changes', async () => {
    const { showOrder, takeReadings } = await startOrders()
    const show = await showOrder('order_show')
    await waitFor(() => expect(statusOf(show)).toBe('Order 1001 is received'))
    await aMoment()
    takeReadings()
    const buy = await showOrder('order_buy')
    await buy.press('BUY')
    await waitFor(() => expect(statusOf(buy)).toBe('Order 1002 is received'))
    await aMoment()
    expect(new Set(takeReadings())).toEqual(new Set(['1002']))
  })

  test('collapses for a newer one about it, also when that is known only later', async () => {
    const { showOrder, orders } = await startOrders()
    const older = await showOrder('order_show', { strip: Strip })
    await older.ui.findByRole('button', { name: 'HURRY' })
    const buy = await showOrder('order_buy', { strip: Strip })
    await aMoment()
    expect(looksOf(older)).toBe('open')
    // The API gives the new order the number of the one that is shown
    orders.clear()
    await buy.press('BUY')
    await waitFor(() => expect(statusOf(buy)).toBe('Order 1001 is received'))
    await waitFor(() => expect(looksOf(older)).toBe('collapsed'))
    expect(looksOf(buy)).toBe('open')
    await showOrder('order_follow')
    await waitFor(() => expect(looksOf(buy)).toBe('collapsed'))
  })

  test('stays as it is with a server that knows no records', async () => {
    const { showOrder, takeReadings } = await startOrders()
    const card = await showOrder('order_show')
    await waitFor(() => expect(takeReadings()).toEqual(['1001']))
    const message = 'This could not be read.'
    const error = { code: 'INVALID_MESSAGE', message, category: 'validation', recoverable: false }
    card.host.answerCalls(async (call, pass) =>
      call.arguments?.type === 'read' ? { content: [], structuredContent: { error } } : pass(call),
    )
    await card.press('HURRY')
    await waitFor(() => expect(card.host.calls.at(-1)?.arguments?.type).toBe('read'))
    await aMoment()
    expect(statusOf(card)).toBe('Order 1001 is received')
    expect(card.ui.queryByRole('alert')).toBeNull()
    await card.press('ASK')
    expect(await card.ui.findByRole('button', { name: 'CANCEL' })).toBeTruthy()
  })
})

const failure = (error: object, _meta?: Record<string, unknown>) => ({
  isError: true,
  content: [{ type: 'text' as const, text: 'Refused' }],
  structuredContent: { recoverable: true, category: 'validation', ...error },
  ...(_meta && { _meta }),
})

describe('a result that shows no Flow', () => {
  test('shows the message of an error that is for the user, and a cancelled call', async () => {
    const { show } = await startConversation()
    const card = await show('order_place', { drink: 'decaf' })
    expect(await alertOf(card)).toBe('Decaf is sold out')
    await card.host.bridge.sendToolCancelled({ reason: 'The user stopped it' })
    expect(await card.ui.findByText('This was cancelled.')).toBeTruthy()
  })

  test('shows an answer of the API, whatever its code is', async () => {
    const { send, draw, failures } = await startConversation({ confirm: 'trust-host' })
    failures.push(new FlowError('INVALID_PAYLOAD', 'The shop does not take this order.'))
    expect(await alertOf(await draw(await send('CONFIRM')))).toBe(
      'The shop does not take this order.',
    )
  })

  test('shows the user nothing that is written for the model', async () => {
    const { client, draw, open } = await startConversation()
    const results = [
      await open('order_place', { unmatched: ['honey'] }),
      await open('order_place', { drink: 'tea' }),
      await client.callTool({ name: 'order_place', arguments: { drink: 'latte' } }),
      await open('flow_send_event', {
        tool: 'order_place',
        input: { drink: 'latte' },
        events: [{ event: 'NO' }],
      }),
      // Where the host drops the `_meta`
      failure({ code: 'NEEDS_CLARIFICATION', message: 'Nothing was opened.' }),
      failure({ code: 'INVALID_ENTITIES', message: 'Nothing was done.' }),
    ]
    for (const result of results) {
      expect(result.isError).toBe(true)
      // oxlint-disable-next-line no-await-in-loop -- one card after the other
      const { ui, element } = await draw(result)
      // oxlint-disable-next-line no-await-in-loop
      await waitFor(() => expect(ui.queryByText('Loading')).toBeNull())
      expect(element.textContent).toBe('')
    }
  })

  test('does not break on a result it cannot read, or a Flow it does not know', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { open, draw } = await startConversation()
    const unreadable = { content: [], _meta: { [FLOW_META_KEY]: { version: 99 } } }
    // The last one is of a host that dropped the `_meta`
    const { _meta, ...bare } = await open()
    const cards = [
      await draw(unreadable),
      await draw(await open(), { flows: [] }),
      await draw(bare),
    ]
    for (const card of cards) {
      // oxlint-disable-next-line no-await-in-loop -- one card after the other
      expect(await alertOf(card)).toBe('This could not be shown.')
      // The result told the model that the user sees it
      // oxlint-disable-next-line no-await-in-loop
      await waitFor(() =>
        expect(card.host.modelContext).toEqual([
          `This card could not be shown, so the user sees nothing of its Flow. Tell them in words what they ask about it. ${inShort}`,
        ]),
      )
    }
    expect(report).toHaveBeenCalledTimes(3)

    const deaf = await draw(unreadable, { takesModelContext: false })
    expect(await alertOf(deaf)).toBe('This could not be shown.')
    expect(deaf.host.modelContext).toEqual([])
    report.mockRestore()
  })
})

test('looks like its host, also when that changes', async () => {
  const { show } = await startConversation()
  const { host, ui } = await show(
    'order_place',
    {},
    {
      context: {
        theme: 'dark',
        styles: { variables: { '--color-text-primary': 'rgb(1, 2, 3)' } as never },
        containerDimensions: { maxHeight: 600, width: 400 },
        safeAreaInsets: { top: 1, right: 2, bottom: 3, left: 4 },
      },
    },
  )
  await ui.findByRole('button', { name: 'Confirm' })
  const { documentElement: page, body } = document
  expect(page.dataset.theme).toBe('dark')
  expect(page.style.getPropertyValue('--color-text-primary')).toBe('rgb(1, 2, 3)')
  expect(page.style).toMatchObject({ maxHeight: '600px', width: '100vw', height: '' })
  expect(body.style.padding).toBe('1px 2px 3px 4px')

  host.bridge.setHostContext({ theme: 'light', containerDimensions: { height: 500 } })
  await waitFor(() => expect(page.dataset.theme).toBe('light'))
  expect(page.style).toMatchObject({ maxHeight: '', width: '', height: '100vh' })
})

test('leaves the page when the host closes the view', async () => {
  const { show } = await startConversation()
  const { host, ui, element } = await show()
  await ui.findByRole('button', { name: 'Confirm' })
  await host.bridge.teardownResource({})
  await waitFor(() => expect(element.childElementCount).toBe(0))
})
