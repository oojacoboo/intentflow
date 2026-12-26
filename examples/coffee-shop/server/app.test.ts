import { createAgUiClient } from '@intentflow/react'
import { expect, test } from 'vitest'
import { createShop } from '../shop/shop.ts'
import { chooseAgent } from './agent.ts'
import { createApp } from './app.ts'
import { createProgramRuns } from './program/runs.ts'
import { createCoffeeShopFlows } from './registry.ts'
import { lastSnapshot, openCoffeeShop } from './testing.ts'

const keywords = chooseAgent({}, { runs: createProgramRuns(), mcpUrl: '' })

/** A request that does not go through a socket has no Host header of its own */
const host = 'localhost:4101'

function openServer() {
  const flows = createCoffeeShopFlows({ shop: createShop({ paymentDelay: 0 }) })
  const app = createApp({ flows, chosen: keywords })
  const connect = (headers?: Record<string, string>) =>
    createAgUiClient({
      url: `http://${host}/agent`,
      headers: { host, ...headers },
      threadId: 'shared-thread',
      fetch: async (url, init) => app.request(url, init),
    })
  return { app, connect }
}

test('the health route names what answers', async () => {
  const response = await openServer().app.request('/health', { headers: { host } })
  expect(await response.json()).toEqual({
    status: 'ok',
    agent: 'keywords',
    description: 'keywords, no model (`make configure` connects one)',
  })
})

test('a website that the visitor has open cannot send a message', async () => {
  const { app } = openServer()
  const ask = (headers: Record<string, string>) =>
    app.request('/agent', { method: 'POST', headers })
  expect((await ask({ host: 'rebound.example.com' })).status).toBe(403)
  expect((await ask({ host, origin: 'https://example.com' })).status).toBe(403)
  // What Vite passes on is from the page itself, and only its body is wrong here
  expect((await ask({ host: 'localhost:4100', origin: 'http://localhost:4100' })).status).toBe(415)
})

test('a client orders over HTTP, and finds the order again after a reload', async () => {
  const { connect } = openServer()
  const client = connect()
  await client.prompt('Order a large latte')
  const [order] = client.getState().flows
  expect(await client.send(order!.instanceId, 'CONFIRM')).toBe(true)

  const reloaded = connect()
  await reloaded.sync()
  expect(reloaded.getState().flows).toMatchObject([
    { instanceId: order!.instanceId, state: 'confirmed' },
  ])
})

test('an order that was left open for a day is still there', async () => {
  const { invoke, send, pass } = openCoffeeShop()
  const { instanceId } = lastSnapshot(await invoke('order.place', { lines: [{ item: 'mocha' }] }))
  pass(24 * 60 * 60)
  const changed = await send(instanceId, { type: 'CHANGE_QUANTITY', quantity: 2 })
  expect(lastSnapshot(changed).context).toMatchObject({ lines: [{ quantity: 2 }] })
})

test('another demo customer sees nothing of it', async () => {
  const { connect } = openServer()
  await connect().prompt('Order a large latte')
  const sam = connect({ 'x-demo-user': 'sam' })
  await sam.sync()
  expect(sam.getState().flows).toEqual([])
})

test('an unknown demo customer is not let in', async () => {
  const client = openServer().connect({ 'x-demo-user': 'mallory' })
  await client.prompt('Show me the menu')
  expect(client.getState().errors['']).toMatchObject({ code: 'AUTH_REQUIRED' })
})

test('a body over one megabyte is refused', async () => {
  const response = await openServer().app.request('/agent', {
    method: 'POST',
    headers: { host, 'content-type': 'application/json' },
    body: JSON.stringify({ filler: 'x'.repeat(1024 * 1024) }),
  })
  expect(response.status).toBe(413)
})
