// @vitest-environment jsdom
import { FlowError, type FlowSnapshot } from '@intentflow/core'
import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createGate } from '../coffee.test.fixture.ts'
import { RUN_TOOL } from '../ui-protocol.ts'
import type { FlowViewStripProps } from '../view.ts'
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
    expect(await alertOf(card)).toBe(
      'This can only be done from an open card. If you see one, ask for it again in the chat.',
    )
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

describe('a view that only shows', () => {
  test('without `_meta` the view only shows', async () => {
    const { open, draw, charges } = await startConversation()
    const { _meta, ...result } = await open()
    const { ui, press, host } = await draw(result)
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
    expect(modelContext[0]).toContain('## Place Order')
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
    await waitFor(() => expect(host.modelContext.at(-1)).toContain('Status: finished'))
    await press('Close')
    await waitFor(() => expect(host.modelContext.at(-1)).toContain('Status: closed'))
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
    const { instanceId } = older.structuredContent as unknown as FlowSnapshot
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
    const unreadable = { content: [], structuredContent: { version: 99 } }
    expect(await alertOf(await draw(unreadable))).toBe('This could not be shown.')
    expect(await alertOf(await draw(await open(), { flows: [] }))).toBe('This could not be shown.')
    expect(report).toHaveBeenCalledTimes(2)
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
