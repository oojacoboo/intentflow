// @vitest-environment jsdom
import { defineFlow } from '@intentflow/core'
import { createFlowClient, type FlowClient, type FlowRunner } from '@intentflow/core/runtime'
import {
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useFlowDispatch,
  type ClientRegistry,
} from '@intentflow/react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { setup } from 'xstate'
import * as z from 'zod'
import { Button } from '../../components/button.tsx'
import { gestureMilliseconds } from '../../components/second-press.ts'
import { components } from '../../flows/index.ts'
import { browseMenuFlow } from '../../flows/menu/browse/definition.ts'
import { placeOrderFlow } from '../../flows/order/place/definition.ts'
import { openPage, openServer, type OpenServer } from '../../server/testing.ts'
import { MENU } from '../../shop/menu.ts'
import { draftLine, PICKUP_PLACE, type DraftLine } from '../../shop/order.ts'
import { ShopFlow } from './shop-flow.tsx'

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  // jsdom has none
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => {
  vi.useRealTimers()
})

const draw = (client: FlowClient, registry: ClientRegistry = components) =>
  render(
    <IntentFlowProvider client={client} registry={registry} platform="mcp">
      <FlowHost container={ShopFlow} />
    </IntentFlowProvider>,
  )

/** With the Flows of the shop, and nobody at it yet */
async function openCard(intentId: string, entities: Record<string, unknown>) {
  const server = openServer()
  const page = openPage(server)
  await page.open(intentId, entities)
  draw(page.client)
  return { ...page, server }
}

const latte = { lines: [{ item: 'latte', size: 'large' }] }

/** What of the page can be seen and reached, by the names of the Flows */
const shown = () => screen.queryAllByRole('article').map((article) => article.ariaLabel)
/** Without the pointer that comes first in a browser, so that no press has to wait for the one before it */
const press = async (name: string) => {
  const button = await screen.findByRole('button', { name })
  await act(async () => fireEvent.click(button, { detail: 1 }))
}

test('the menu takes the place of the order, which is back with what was open and chosen in it', async () => {
  await openCard('order.place', latte)
  await press('Gift Card')
  await press('Latte Extras: None')
  await press('Add Item')
  const menu = await screen.findByRole('article', { name: 'Menu' })
  expect(shown()).toEqual(['Menu'])
  expect(menu).toBe(document.activeElement)

  await press('Close')
  expect(shown()).toEqual(['Place Order'])
  expect(screen.getByRole('button', { name: 'Add Item' })).toBe(document.activeElement)
  expect(screen.getByRole('button', { name: 'Gift Card', pressed: true })).toBeDefined()
  expect(screen.getByRole('button', { name: 'Honey, free' })).toBeDefined()

  await press('Add Item')
  await press('Choose Cappuccino')
  await press('Add Item: $4.50')
  expect(shown()).toEqual(['Place Order'])
  const items = within(screen.getByRole('list', { name: 'Items' }))
  expect(items.getAllByRole('listitem')).toHaveLength(2)
})

test('the menu stays with the chosen item at work until the order has it', async () => {
  const props = { items: [...MENU], category: 'coffee', isForOrder: true, ordered: [] }
  let answer!: (line: DraftLine) => void
  const isAdded = new Promise<DraftLine>((resolve) => {
    answer = resolve
  })
  const client = createFlowClient({
    registry: [placeOrderFlow, browseMenuFlow],
    session: { userId: 'alex' },
    runner: {
      hydrate: async ({ intentId }) => ({
        props:
          intentId === 'menu.browse'
            ? props
            : {
                lines: [draftLine('latte', 'large')],
                notice: null,
                paymentMethods: [{ id: 'visa', label: 'Visa ending 4242' }],
                pickupPlace: PICKUP_PLACE,
              },
      }),
      // As in the card, where a handler runs in the server
      handles: (_intentId, type) => type === 'done.selected',
      handle: async () => ({ event: { type: 'ITEM_ADDED', line: await isAdded } }),
      isReadOnly: () => false,
    },
  })
  await client.invoke('order.place')
  draw(client)
  await press('Add Item')
  await press('Choose Mocha')
  await press('Add Item: $5.25')
  expect(shown()).toEqual(['Menu'])
  const addItem = screen.getByRole('button', { name: 'Add Item: $5.25' })
  expect(addItem.ariaBusy).toBe('true')
  expect(screen.getByRole('heading', { name: 'Mocha' })).toBeDefined()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Back to Menu' }).disabled).toBe(
    true,
  )
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()

  await act(async () => answer(draftLine('mocha', 'medium')))
  expect(shown()).toEqual(['Place Order'])
  const items = within(screen.getByRole('list', { name: 'Items' }))
  expect(items.getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Add Item' })).toBe(document.activeElement)
})

async function openQuestion() {
  const card = await openCard('order.place', latte)
  await press('Place Order: $5.25')
  await press('Track Order')
  await press('Cancel Order')
  await screen.findByRole('article', { name: 'Cancel Order' })
  expect(shown()).toEqual(['Place Order', 'Cancel Order'])
  return card
}

/** Keeps the shop from telling how an order is, or from telling it once more, until it is let go */
function holdReads({ network }: OpenServer, { after = 0 } = {}) {
  let reads = 0
  let letGo!: () => void
  const isLetGo = new Promise<void>((resolve) => {
    letGo = resolve
  })
  network.current = async ({ method }, send) => {
    if (method === 'GET') {
      reads += 1
      if (reads > after) await isLetGo
    }
    return send()
  }
  return letGo
}

describe('the question whether to cancel an order', () => {
  test('gives its place back to the tracker when the order is kept', async () => {
    await openQuestion()
    await press('Keep Order')
    expect(shown()).toEqual(['Place Order', 'Track Order'])
    expect(screen.getByRole('button', { name: 'Cancel Order' })).toBe(document.activeElement)
  })

  test('is gone after the yes, and the tracker says what came of it', async () => {
    await openQuestion()
    await press('Cancel Order')
    expect(await screen.findByRole('heading', { name: 'Cancelled' })).toBeDefined()
    expect(shown()).toEqual(['Place Order', 'Track Order'])
    expect(screen.getByRole('button', { name: 'Order Again' })).toBe(document.activeElement)
  })

  test('stays as it was until the tracker has heard of the yes', async () => {
    const { server } = await openQuestion()
    const letGo = holdReads(server)
    await press('Cancel Order')
    const question = screen.getByRole('article', { name: 'Cancel Order' })
    await vi.waitFor(() =>
      expect(within(question).queryByRole('button', { name: 'Close' })).toBeNull(),
    )
    expect(shown()).toEqual(['Place Order', 'Cancel Order'])
    expect(within(question).getByRole('heading', { name: /^Cancel Order \d+\?$/ })).toBeDefined()
    const cancelling = within(question).getByRole('button', { name: 'Cancelling' })
    expect(cancelling.ariaBusy).toBe('true')
    expect(cancelling).toBe(document.activeElement)
    const keep = within(question).getByRole<HTMLButtonElement>('button', { name: 'Keep Order' })
    expect(keep.disabled).toBe(true)

    letGo()
    expect(await screen.findByRole('heading', { name: 'Cancelled' })).toBeDefined()
    expect(shown()).toEqual(['Place Order', 'Track Order'])
    expect(question.isConnected).toBe(false)
    expect(screen.getByRole('button', { name: 'Order Again' })).toBe(document.activeElement)
  })

  test('does not say that it is cancelling when somebody cancelled the order elsewhere', async () => {
    const { client, server, flow } = await openQuestion()
    const { order } = flow('order.cancel').props as { order: { id: string } }
    const elsewhere = openPage(server)
    const { instanceId } = await elsewhere.open('order.cancel', { orderId: order.id })
    await elsewhere.send(instanceId, 'CONFIRM')

    const letGo = holdReads(server, { after: 1 })
    let refreshed!: Promise<void>
    await act(async () => {
      refreshed = client.refresh({ record: 'order', id: order.id })
    })
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull())
    expect(shown()).toEqual(['Place Order', 'Cancel Order'])
    for (const name of ['Keep Order', 'Cancel Order']) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name })
      expect([button.disabled, button.ariaBusy]).toEqual([true, null])
    }
    await act(async () => {
      letGo()
      await refreshed
    })
    expect(await screen.findByRole('heading', { name: 'Cancelled' })).toBeDefined()
  })

  test('is still at work when the page is loaded again before the tracker has heard of the yes', async () => {
    const { client, server } = await openQuestion()
    const letGo = holdReads(server)
    await press('Cancel Order')
    await vi.waitFor(() => expect(client.getRecords().at(-1)?.status).toBe('done'))
    cleanup()
    draw(openPage(server, { records: client.getRecords() }).client)
    expect(shown()).toEqual(['Place Order', 'Cancel Order'])
    expect(screen.getByRole('button', { name: 'Cancelling' }).ariaBusy).toBe('true')
    await act(async () => letGo())
    expect(await screen.findByRole('heading', { name: 'Cancelled' })).toBeDefined()
    expect(shown()).toEqual(['Place Order', 'Track Order'])
  })

  test('stays in the same way when the order is kept', async () => {
    const { server } = await openQuestion()
    const letGo = holdReads(server)
    await press('Keep Order')
    expect(shown()).toEqual(['Place Order', 'Cancel Order'])
    const keep = screen.getByRole('button', { name: 'Keep Order' })
    expect(keep.ariaBusy).toBe('true')
    expect(keep).toBe(document.activeElement)
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel Order' }).disabled).toBe(
      true,
    )

    letGo()
    await vi.waitFor(() => expect(shown()).toEqual(['Place Order', 'Track Order']))
    expect(screen.getByRole('button', { name: 'Cancel Order' })).toBe(document.activeElement)
  })

  test('is gone at once when it is closed, however slow the shop is', async () => {
    const { server } = await openQuestion()
    const letGo = holdReads(server)
    await press('Close')
    expect(shown()).toEqual(['Place Order', 'Track Order'])
    expect(screen.getByRole('button', { name: 'Cancel Order' })).toBeDefined()
    await act(async () => letGo())
  })

  test('leaves focus where it is when it closes by itself', async () => {
    const { client, flow } = await openQuestion()
    const receipt = screen.getByRole('article', { name: 'Place Order' })
    receipt.focus()
    await act(async () => client.send(flow('order.cancel').instanceId, 'KEEP'))
    expect(shown()).toEqual(['Place Order', 'Track Order'])
    expect(receipt).toBe(document.activeElement)
  })

  test('stands there again when the page is loaded again, and focus goes to the tracker after it', async () => {
    const { client, server } = await openQuestion()
    cleanup()
    const page = openPage(server, { records: client.getRecords() })
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    draw(page.client)
    expect(shown()).toEqual(['Place Order', 'Cancel Order'])
    expect(document.body).toBe(document.activeElement)

    // Nobody has pressed a button of the tracker in this page
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    await press('Close')
    expect(shown()).toEqual(['Place Order', 'Track Order'])
    expect(screen.getByRole('article', { name: 'Track Order' })).toBe(document.activeElement)
  })
})

test('nothing takes focus while the user is in the conversation around the page', async () => {
  const { client, flow } = await openCard('order.place', latte)
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  await act(async () => client.send(flow('order.place').instanceId, 'ADD_ITEM'))
  const menu = await screen.findByRole('article', { name: 'Menu' })
  expect(menu.contains(document.activeElement)).toBe(false)
  await act(async () => client.dismiss(flow('menu.browse').instanceId))
  expect(shown()).toEqual(['Place Order'])
  expect(document.body).toBe(document.activeElement)
})

/** Opens another one as a child, only once where `isOnce` says so */
function step(intentId: string, title: string, childId: string, isOnce = false) {
  const events = { OPEN: null }
  return defineFlow({
    intentId,
    meta: { title, description: title },
    schema: z.object({}),
    events,
    internalEvents: { 'done.dismissed': null },
    machine: setup({
      types: {} as { events: { type: 'OPEN' } | { type: 'done.dismissed' } },
    }).createMachine({
      initial: 'waiting',
      states: {
        waiting: { on: { OPEN: 'open' } },
        open: {
          meta: { child: { intentId: childId } },
          on: { 'done.dismissed': isOnce ? 'used' : 'waiting' },
        },
        used: {},
      },
    }),
  })
}

/** Nothing here asks anybody */
const runner: FlowRunner = {
  hydrate: async () => ({ props: {} }),
  handles: () => false,
  handle: async () => {},
  isReadOnly: () => true,
}

test('a child of a child takes the place of both, and gives it back one by one', async () => {
  const steps = [
    step('step.first', 'First', 'step.second', true),
    step('step.second', 'Second', 'step.third'),
    step('step.third', 'Third', 'step.first'),
  ]
  function Step() {
    const dispatch = useFlowDispatch()
    const { flows } = client.getState()
    return (
      <Button disabled={flows[0]?.state === 'used'} onClick={() => void dispatch('OPEN')}>
        Open
      </Button>
    )
  }
  const client = createFlowClient({ registry: steps, runner })
  await client.invoke('step.first')
  draw(
    client,
    createClientRegistry({ 'step.first': Step, 'step.second': Step, 'step.third': Step }),
  )
  await press('Open')
  await screen.findByRole('article', { name: 'Second' })
  await press('Open')
  await screen.findByRole('article', { name: 'Third' })
  expect(shown()).toEqual(['Third'])
  await press('Close')
  expect(shown()).toEqual(['Second'])
  expect(screen.getByRole('button', { name: 'Open' })).toBe(document.activeElement)
  await press('Close')
  expect(shown()).toEqual(['First'])
  // Its button is disabled by now
  expect(screen.getByRole('article', { name: 'First' })).toBe(document.activeElement)
})

/** Puts focus on its button by itself, before anything else can */
function FocusedStep() {
  const buttonRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => buttonRef.current!.focus(), [])
  return (
    <button ref={buttonRef} type="button">
      Open
    </button>
  )
}

test('focus goes back to a button that had it from the first moment', async () => {
  const steps = [step('step.first', 'First', 'step.second'), step('step.second', 'Second', '')]
  const client = createFlowClient({ registry: steps, runner })
  await client.invoke('step.first')
  draw(client, createClientRegistry({ 'step.first': FocusedStep, 'step.second': () => null }))
  const [first] = client.getState().flows
  await act(async () => client.send(first!.instanceId, 'OPEN'))
  expect(screen.getByRole('article', { name: 'Second' })).toBe(document.activeElement)
  await press('Close')
  expect(screen.getByRole('button', { name: 'Open' })).toBe(document.activeElement)
})

const pass = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds))

test('what takes the place of another is out of reach until the presses before it are over', async () => {
  const { client, flow } = await openCard('order.place', latte)
  const order = screen.getByRole('article', { name: 'Place Order' })
  expect(order.style.pointerEvents).toBe('')
  vi.useFakeTimers()

  fireEvent.pointerDown(screen.getByRole('button', { name: 'Add Item' }))
  await act(async () => client.send(flow('order.place').instanceId, 'ADD_ITEM'))
  await pass(100)
  const menu = screen.getByRole('article', { name: 'Menu' })
  expect(menu.style.pointerEvents).toBe('none')

  // The second half of a double press. It leaves focus where it is
  fireEvent.pointerDown(document.body)
  expect(fireEvent.mouseDown(document.body)).toBe(false)
  await pass(gestureMilliseconds - 1)
  expect(menu.style.pointerEvents).toBe('none')
  await pass(1)
  expect(menu.style.pointerEvents).toBe('')
  expect(fireEvent.mouseDown(document.body)).toBe(true)

  // The same for the order, whose button to pay can be under the one that closed the menu
  fireEvent.pointerDown(menu)
  await act(async () => client.dismiss(flow('menu.browse').instanceId))
  expect(shown()).toEqual(['Place Order'])
  expect(order.style.pointerEvents).toBe('none')
  await pass(gestureMilliseconds)
  expect(order.style.pointerEvents).toBe('')

  // One that was slow to come, or came during a long press, can stand there just before the next press
  fireEvent.pointerDown(order)
  await pass(gestureMilliseconds + 100)
  await act(async () => client.send(flow('order.place').instanceId, 'ADD_ITEM'))
  const slowMenu = screen.getByRole('article', { name: 'Menu' })
  expect(slowMenu.style.pointerEvents).toBe('none')
  await pass(gestureMilliseconds)
  expect(slowMenu.style.pointerEvents).toBe('')
})
