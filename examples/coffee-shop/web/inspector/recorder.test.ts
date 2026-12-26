import type { ModelAgent } from '@intentflow/server'
import { expect, test, vi } from 'vitest'
import { modelAgent } from '../../server/agent.ts'
import { scriptedModel } from '../../server/scripted-model.ts'
import { openServer, shopUrl, type CoffeeShopOptions } from '../../server/testing.ts'
import { connectShop } from '../agent.ts'

const scripted: CoffeeShopOptions = { model: (connect) => modelAgent(scriptedModel(), connect) }

function openShop(options: CoffeeShopOptions = {}) {
  const server = openServer(options)
  const { client, recorder } = connectShop({
    url: shopUrl,
    fetch: server.fetch,
    health: {
      status: 'ok',
      agent: options.model ? 'anthropic' : 'keywords',
      description: 'a stand-in',
    },
  })
  const flow = (intentId: string) =>
    client.getState().flows.findLast((other) => other.intentId === intentId)!.instanceId
  return { server, client, recorder, flow, newest: () => recorder.getState()[0]! }
}

test('a press that needs nothing of the shop has a state before and after, and no request', async () => {
  const { client, flow, newest } = openShop()
  await client.invoke('order.place', { lines: [{ item: 'latte' }] })
  await client.send(flow('order.place'), { type: 'CHANGE_SIZE', size: 'large' })
  expect(newest()).toMatchObject({
    kind: 'event',
    name: 'CHANGE_SIZE',
    intentId: 'order.place',
    input: { size: 'large' },
    changes: [{ intentId: 'order.place', before: 'reviewing', after: 'reviewing' }],
    apiRequests: [],
    modelRequests: [],
    isOver: true,
  })
})

test('an order that is placed has its request, with the key and the status', async () => {
  const { client, flow, newest } = openShop()
  await client.invoke('order.place', { lines: [{ item: 'latte' }] })
  expect(newest()).toMatchObject({
    kind: 'opening',
    changes: [{ intentId: 'order.place', after: 'reviewing' }],
    apiRequests: [{ method: 'GET', path: '/api/customer', outcome: 200 }],
  })
  await client.send(flow('order.place'), 'CONFIRM')
  expect(newest()).toMatchObject({
    name: 'CONFIRM',
    // One entry, however many steps it took
    changes: [{ before: 'reviewing', after: 'confirmed' }],
    apiRequests: [
      { method: 'POST', path: '/api/orders', idempotencyKey: expect.any(String), outcome: 201 },
    ],
  })
})

test('a request that nothing answers is lost', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { server, client, flow, newest } = openShop()
  await client.invoke('order.place', { lines: [{ item: 'latte' }] })
  server.network.current = () => Promise.reject(new TypeError('Failed to fetch'))
  await client.send(flow('order.place'), 'CONFIRM')
  expect(newest()).toMatchObject({ apiRequests: [{ outcome: 'lost' }], isOver: true })
})

test('words are judged, and what they say about it is kept with the message', async () => {
  const { client, newest } = openShop()
  await client.prompt('a large latte')
  const { messages } = client.getState()
  expect(newest()).toMatchObject({
    kind: 'message',
    name: 'a large latte',
    messageId: messages[0]!.id,
    judgements: [{ intentId: 'order.place', outcome: 'proceed', unmatched: [] }],
    modelRequests: [],
  })
  await client.prompt('add a mocha and a frappe')
  expect(newest().judgements).toEqual([
    expect.objectContaining({
      intentId: 'order.place',
      event: 'ADD_TO_ORDER',
      outcome: 'ask',
      unmatched: ['frappe'],
    }),
  ])
})

test('each request to the model says which tools it asked for', async () => {
  const { client, newest } = openShop(scripted)
  await client.prompt('Order My Usual, but Large')
  await expect
    .poll(() => newest().modelRequests)
    .toMatchObject([
      { calls: ['find_usual_order', 'order_place'], outcome: 200 },
      { calls: [], outcome: 200 },
    ])
  // The server looked up the usual order by itself, and the page asked only for what the order shows
  expect(newest().apiRequests).toMatchObject([{ path: '/api/customer' }])
})

test('a press beside an answer keeps its own changes and requests', async () => {
  let finish: (() => void) | undefined
  const slow: ModelAgent = {
    run: ({ write }) =>
      new Promise((resolve) => {
        write('Let me think.')
        finish = resolve
      }),
  }
  const { client, recorder, flow } = openShop({ model: () => slow })
  await client.invoke('order.place', { lines: [{ item: 'latte' }] })
  const answered = client.prompt('hm')
  await expect.poll(() => finish).toBeDefined()
  await client.send(flow('order.place'), 'CONFIRM')
  finish?.()
  await answered
  const [press, message] = recorder.getState()
  expect(press).toMatchObject({ name: 'CONFIRM', apiRequests: [{ path: '/api/orders' }] })
  expect(message).toMatchObject({ name: 'hm', changes: [], apiRequests: [], isOver: true })
})

test('a Flow that is closed has no state after it', async () => {
  const { client, flow, newest } = openShop()
  await client.invoke('menu.browse')
  await client.dismiss(flow('menu.browse'))
  expect(newest()).toMatchObject({ kind: 'closing', name: 'menu.browse' })
  expect(newest().changes).toEqual([
    { instanceId: expect.any(String), intentId: 'menu.browse', before: 'browsing' },
  ])
})

test('clearing leaves what is still under way', async () => {
  const { client, recorder } = openShop()
  await client.invoke('menu.browse')
  const opening = client.invoke('order.place', { lines: [{ item: 'latte' }] })
  recorder.clear()
  expect(recorder.getState()).toMatchObject([{ name: 'order.place', isOver: false }])
  await opening
  expect(recorder.getState()).toMatchObject([{ isOver: true, changes: [{ after: 'reviewing' }] }])
})
