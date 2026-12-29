import type { RecoveryAction } from '@intentflow/core'
import type { FlowClient, FlowClientState } from '@intentflow/core/runtime'
import { expect, test, vi } from 'vitest'
import { openCoffeeShop, openPage } from '../server/testing.ts'
import type { Order } from '../shop/order.ts'
import { followCancellations } from './after-cancelling.ts'

type Page = Pick<ReturnType<typeof openCoffeeShop>, 'client' | 'send' | 'flow'>

/** What was said, and each Flow with the status of its order */
function feedOf({ client }: Page): string[] {
  const { flows, messages } = client.getState()
  return messages.map((message) => {
    if (message.role !== 'flow') return message.text
    const flow = flows.find(({ instanceId }) => instanceId === message.instanceId)!
    return `[${flow.intentId} ${(flow.props.order as Order | undefined)?.status}]`
  })
}

/** Until nothing is asked of the shop any more */
const settled = () => new Promise<void>((resolve) => void setTimeout(resolve, 20))

/** The page with order 1001 placed */
async function openPlaced() {
  const page = openCoffeeShop()
  const stop = followCancellations(page.client)
  await page.client.prompt('a large latte')
  await page.send(page.flow('order.place').instanceId, 'CONFIRM')
  await settled()
  return { ...page, stop }
}

async function confirm(page: Page) {
  await page.client.send(page.flow('order.cancel').instanceId, 'CONFIRM')
  await settled()
}

async function close(page: Page) {
  await page.client.dismiss(page.flow('order.cancel').instanceId)
  await settled()
}

test('the tracker is the last answer once the dialog has closed', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  await confirm(page)
  // The dialog says it, and the order behind it knows
  expect(feedOf(page)).toEqual(['a large latte', '[order.place cancelled]', 'cancel my order'])
  await close(page)
  expect(feedOf(page)).toEqual([
    'a large latte',
    '[order.place cancelled]',
    'cancel my order',
    '[order.track cancelled]',
  ])
  expect(page.flow('order.track')).toMatchObject({ state: 'finished', status: 'done' })
})

test('what it asks of the shop, one thing at a time', async () => {
  const page = await openPlaced()
  const asked = () =>
    page.requests.splice(0).map(({ method, url }) => `${method} ${new URL(url).pathname}`)
  expect(asked()).toEqual(['GET /api/customer', 'POST /api/orders', 'GET /api/orders/1001'])
  await page.client.prompt('cancel my order')
  await confirm(page)
  await close(page)
  expect(asked()).toEqual([
    'GET /api/orders/latest',
    'POST /api/orders/1001/cancellation',
    'GET /api/orders/1001',
    'GET /api/orders/1001',
  ])
})

test('it takes the place of an older tracker', async () => {
  const page = await openPlaced()
  await page.open('order.track', { orderId: '1001' })
  // As a model does, which can open the question beside the tracker
  await page.open('order.cancel', { orderId: '1001' })
  await confirm(page)
  await close(page)
  expect(feedOf(page)).toEqual([
    'a large latte',
    '[order.place cancelled]',
    '[order.track cancelled]',
  ])
})

test('an order that is kept opens nothing', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  await page.client.send(page.flow('order.cancel').instanceId, 'KEEP')
  await close(page)
  expect(feedOf(page)).toEqual(['a large latte', '[order.place received]', 'cancel my order'])
})

test('neither does an order that was too late', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  page.pass(90)
  await confirm(page)
  await close(page)
  expect(feedOf(page)).toEqual(['a large latte', '[order.place ready]', 'cancel my order'])
})

test('a cancellation in the tracker opens no second one', async () => {
  const page = await openPlaced()
  const { instanceId } = await page.open('order.track', { orderId: '1001' })
  await page.client.send(instanceId, 'CANCEL_ORDER')
  await confirm(page)
  const { flows } = page.client.getState()
  expect(flows.map((flow) => flow.intentId)).toEqual(['order.place', 'order.track'])
  expect(page.flow('order.track')).toMatchObject({ instanceId, state: 'finished' })
  expect(feedOf(page)[1]).toBe('[order.place cancelled]')
})

test('nor while its question stays until the tracker has heard of the yes', async () => {
  const page = await openPlaced()
  const { instanceId } = await page.open('order.track', { orderId: '1001' })
  await page.client.send(instanceId, 'CANCEL_ORDER')
  let answer!: () => void
  const isAnswered = new Promise<void>((resolve) => {
    answer = resolve
  })
  page.network.current = async ({ method }, send) => {
    if (method === 'GET') await isAnswered
    return send()
  }
  const { instanceId: questionId } = page.flow('order.cancel')
  const cancelling = page.client.send(questionId, 'CONFIRM')
  await settled()
  expect(page.get(questionId)).toMatchObject({ state: 'cancelled', status: 'done' })
  answer()
  await cancelling
  await settled()
  const { flows } = page.client.getState()
  expect(flows.map((flow) => flow.intentId)).toEqual(['order.place', 'order.track'])
  expect(page.flow('order.track')).toMatchObject({ instanceId, state: 'finished' })
})

test('a dialog that was open before a reload still does', async () => {
  const before = await openPlaced()
  await before.client.prompt('cancel my order')
  await confirm(before)
  before.stop()

  const page = openPage(before, { records: before.client.getRecords() })
  followCancellations(page.client)
  await close(page)
  expect(page.flow('order.track').state).toBe('finished')
})

test('without a connection the feed says so', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  await confirm(page)
  page.network.current = () => Promise.reject(new TypeError('Failed to fetch'))
  await close(page)
  expect(page.client.getState().flows).toHaveLength(1)
  const { message, recovery } = page.errorOf()!
  expect(message).toBe('The shop cannot be reached. Please try again.')
  // And has a button for it
  page.network.current = (_request, send) => send()
  const [{ label, intentId, entities }] = recovery as [RecoveryAction]
  expect(label).toBe('Try Again')
  await page.client.invoke(intentId!, entities)
  expect(page.flow('order.track')).toMatchObject({
    state: 'finished',
    props: { order: { id: '1001' } },
  })
})

test('it waits for an answer that is still being written, to come after it', async () => {
  const { client, flow } = await openPlaced()
  await client.prompt('cancel my order')
  await client.send(flow('order.cancel').instanceId, 'CONFIRM')
  const listeners = new Set<() => void>()
  let state: FlowClientState = { ...client.getState(), isAnswering: true }
  const change = (next: Partial<FlowClientState>) => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }
  const invoke = vi.fn<FlowClient['invoke']>(async () => {})
  followCancellations({
    ...client,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    invoke,
  })
  change({ flows: state.flows.filter(({ intentId }) => intentId !== 'order.cancel') })
  await settled()
  expect(invoke).not.toHaveBeenCalled()
  change({ isAnswering: false })
  await settled()
  expect(invoke.mock.calls).toEqual([['order.track', { orderId: '1001' }]])
})

test('once it has ended it opens nothing', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  await confirm(page)
  page.stop()
  await close(page)
  expect(page.client.getState().flows).toHaveLength(1)
})

test('a new chat takes the dialog away, and opens nothing', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  await confirm(page)
  await page.client.clear()
  await settled()
  expect(page.client.getState()).toMatchObject({ flows: [], messages: [] })
})

test('neither does a cancellation that waited for an answer when the new chat began', async () => {
  const page = await openPlaced()
  await page.client.prompt('cancel my order')
  await confirm(page)
  page.stop()
  let isAnswering = true
  followCancellations({
    ...page.client,
    getState: () => ({ ...page.client.getState(), isAnswering }),
  })
  await close(page)
  isAnswering = false
  await page.client.clear()
  await page.client.prompt('show me the menu')
  await settled()
  expect(feedOf(page)).toEqual(['show me the menu', '[menu.browse undefined]'])
})
