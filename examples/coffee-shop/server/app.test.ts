import { expect, test, vi } from 'vitest'
import { createShop } from '../shop/shop.ts'
import { chooseAgent, modelAgent } from './agent.ts'
import { createApp } from './app.ts'
import { createProgramRuns } from './program/runs.ts'
import { scriptedModel } from './scripted-model.ts'
import { connectToShop } from './session.ts'
import { openCoffeeShop, openPage, openServer } from './testing.ts'

const runs = createProgramRuns()
const connection = { connect: connectToShop({ url: '' }), runs, toolsUrl: '' }

/** A request that does not go through a socket has no Host header of its own */
const host = 'localhost:4101'

const openApp = () =>
  createApp({ shop: createShop({ paymentDelay: 0 }), chosen: chooseAgent({}, connection) })

/** The shop with a model behind /agent */
const openAnswering = () => openServer({ model: (connect) => modelAgent(scriptedModel(), connect) })

test('the health route names what answers', async () => {
  const response = await openApp().request('/health', { headers: { host } })
  expect(await response.json()).toEqual({
    status: 'ok',
    agent: 'keywords',
    description: 'keywords, no model (`make configure` connects one)',
  })
})

test('with keywords there is no endpoint of a model, and none for a program', async () => {
  const app = openApp()
  for (const path of ['/agent', '/program-tools']) {
    // oxlint-disable-next-line no-await-in-loop
    const response = await app.request(path, {
      method: 'POST',
      headers: { host, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(response.status).toBe(404)
  }
})

test('the shop is asked at /api, by the page and by the other containers', async () => {
  const app = openApp()
  for (const name of [host, 'server:4101', '127.0.0.1:4101']) {
    // oxlint-disable-next-line no-await-in-loop
    const response = await app.request('/api/customer', { headers: { host: name } })
    expect(response.status).toBe(200)
    // oxlint-disable-next-line no-await-in-loop
    expect(await response.json()).toMatchObject({ id: 'alex', firstName: 'Alex' })
  }
})

test.each(['/agent', '/api/orders'])(
  'a website that the visitor has open cannot send anything to %s',
  async (path) => {
    const { app } = openAnswering()
    const ask = (headers: Record<string, string>) => app.request(path, { method: 'POST', headers })
    expect((await ask({ host: 'rebound.example.com' })).status).toBe(403)
    expect((await ask({ host, origin: 'https://example.com' })).status).toBe(403)
    // What Vite passes on is from the page itself, and only the rest of it is wrong here
    const passedOn = await ask({ host: 'localhost:4100', origin: 'http://localhost:4100' })
    expect(passedOn.status).toBe(path === '/agent' ? 415 : 400)
  },
)

test('an unknown demo customer is not let in', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { client, errorOf } = openPage(openAnswering(), { customerId: 'mallory', hasModel: true })
  await client.prompt('What Is My Usual?')
  expect(errorOf()).toMatchObject({ code: 'AUTH_REQUIRED' })
  report.mockRestore()
})

test.each(['/agent', '/api/orders', '/api/orders/1001/cancellation'])(
  'a body over one megabyte is refused by %s',
  async (path) => {
    const response = await openAnswering().app.request(path, {
      method: 'POST',
      headers: { host, 'content-type': 'application/json', 'idempotency-key': 'first' },
      body: JSON.stringify({ filler: 'x'.repeat(1024 * 1024) }),
    })
    expect(response.status).toBe(413)
  },
)

test('the tools of a program are shown to nobody without its token', async () => {
  const { app } = openServer({ runs })
  const response = await app.request('/program-tools', { method: 'POST', headers: { host } })
  expect(response.status).toBe(401)
})

test('an order that was left open for a day is still there', async () => {
  const { open, send, pass } = openCoffeeShop()
  const { instanceId } = await open('order.place', { lines: [{ item: 'mocha' }] })
  pass(24 * 60 * 60)
  const changed = await send(instanceId, { type: 'CHANGE_QUANTITY', quantity: 2 })
  expect(changed.context).toMatchObject({ lines: [{ quantity: 2 }] })
  expect((await send(instanceId, 'CONFIRM')).state).toBe('confirmed')
})
