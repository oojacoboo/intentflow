import { expect, test, vi } from 'vitest'
import type { A2uiMessage } from './a2ui.ts'
import { sendA2uiAction, showA2uiSurfaces } from './a2ui/host-example.test-d.ts'
import { acceptedEvents, applyEvent, startMachine } from './index.ts'
import { createShopClient, type ShopApi } from './readme-example-client.test-d.ts'
import { placeOrderFlow } from './readme-example.test-d.ts'

// @ts-expect-error Vite provides it; TypeScript has no type for it here
const texts = import.meta.glob(
  [
    '../README.md',
    './readme-example*.test-d.ts',
    './a2ui/host-example.test-d.ts',
    './runtime/agent/own-agent-example.test-d.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

test.each([
  ['./readme-example.test-d.ts', 'ts [place-order-flow.ts]'],
  ['./readme-example-client.test-d.ts', 'ts [shop-client.ts]'],
  ['./runtime/agent/own-agent-example.test-d.ts', 'ts'],
  ['./a2ui/host-example.test-d.ts', 'ts'],
])('the README shows %s, which is compiled', (path, language) => {
  const shown = texts[path]!.replace(/^\/\* oxlint-disable .*\n/, '')
    // The README gives the first sample a file name of its own
    .replace("'./readme-example.test-d.ts'", "'./place-order-flow.ts'")
  expect(texts['../README.md']).toContain(`\`\`\`${language}\n${shown}\`\`\`\n`)
})

test('the machine of the example runs as the README says', () => {
  let state = startMachine(placeOrderFlow, {
    drink: 'Latte',
    price: 5,
    paymentMethods: [{ id: 'visa', label: 'Visa' }],
  })
  expect(acceptedEvents(placeOrderFlow, state)).toEqual(['SELECT_PAYMENT', 'CONFIRM', 'CANCEL'])
  ;({ state } = applyEvent(placeOrderFlow, state, { type: 'CONFIRM' }))
  expect(state.value).toBe('processing')
})

/** The client of the example over an API and a storage that live here */
function createExample() {
  const placeOrder = vi.fn<ShopApi['placeOrder']>(async () => ({ id: 'order-7' }))
  const api: ShopApi = {
    findDrink: async (name) => (name === 'mocha' ? { name: 'Mocha', price: 5 } : undefined),
    getPaymentMethods: async () => [{ id: 'visa', label: 'Visa' }],
    placeOrder,
  }
  const stored = new Map<string, string>()
  const load = () =>
    createShopClient(api, 'ada', {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, text) => void stored.set(key, text),
      removeItem: (key) => void stored.delete(key),
    })
  return { client: load(), load, placeOrder, stored }
}

test('the client of the example takes an order, and keeps it', async () => {
  const { client, load, placeOrder, stored } = createExample()
  await client.prompt('I would like a mocha')
  const { instanceId, props } = client.getState().flows[0]!
  expect(props).toMatchObject({ drink: 'Mocha', price: 5 })

  placeOrder.mockResolvedValueOnce({ declined: 'The card was declined.' })
  await client.send(instanceId, 'CONFIRM')
  expect(client.getState().flows).toMatchObject([
    { state: 'failed', context: { errorMessage: 'The card was declined.' } },
  ])
  await client.send(instanceId, 'RETRY')
  expect(client.getState().flows).toMatchObject([
    { state: 'confirmed', context: { orderId: 'order-7' } },
  ])
  const [first, second] = placeOrder.mock.calls.map(([{ idempotencyKey }]) => idempotencyKey)
  expect(second).not.toBe(first)

  await vi.waitFor(() => expect([...stored.keys()]).toEqual(['intentflow-ada']))
  expect(load().getState().flows).toEqual(client.getState().flows)
})

test('the A2UI host of the example shows each Flow, takes its presses and removes it', async () => {
  const { client, placeOrder } = createExample()
  const messages: A2uiMessage[] = []
  const end = showA2uiSurfaces(client, 'shop', (more) => messages.push(...more))
  await client.invoke('order.place', { drink: 'mocha' })
  const { instanceId } = client.getState().flows[0]!
  expect(messages).toMatchObject([
    { createSurface: { surfaceId: instanceId, dataModel: { state: 'review' } } },
  ])

  await sendA2uiAction(client, {
    name: 'intentflow.event',
    surfaceId: instanceId,
    context: { event: 'CONFIRM' },
  })
  await sendA2uiAction(client, { name: 'something else' })
  expect(placeOrder).toHaveBeenCalledTimes(1)
  expect(messages.at(-1)).toMatchObject({
    createSurface: { surfaceId: instanceId, dataModel: { state: 'confirmed' } },
  })

  await client.dismiss(instanceId)
  expect(messages.at(-1)).toEqual({ version: '1.0', deleteSurface: { surfaceId: instanceId } })
  end()
  const { length } = messages
  await client.invoke('order.place', { drink: 'mocha' })
  expect(messages).toHaveLength(length)
})
