import { createAgUiClient } from '@intentflow/react'
import { createLocalAgent, type FlowAgent } from '@intentflow/server'
import { expect, test } from 'vitest'
import { definitions } from '../flows/index.ts'
import { createCoffeeShopFlows } from '../server/registry.ts'
import { demoSession } from '../server/session.ts'
import { createShop } from '../shop/shop.ts'
import { createAnswers } from './answers.ts'

function openShop(flowAgent?: FlowAgent) {
  const flows = createCoffeeShopFlows({ agent: flowAgent, shop: createShop({ paymentDelay: 0 }) })
  const agent = createLocalAgent(flows, { session: demoSession() })
  const client = createAgUiClient({ agent, flows: definitions })
  const answers = createAnswers(client)
  answers.subscribe(() => {})
  const flow = (intentId: string) =>
    client.getState().flows.findLast((other) => other.intentId === intentId)!.instanceId
  return { client, flow, said: () => [...answers.getState().values()] }
}

test('a change in words is answered, and a new Flow or a press speaks for itself', async () => {
  const { client, flow, said } = openShop()
  await client.prompt('a latte')
  expect(said()).toEqual([])
  await client.prompt('make it large')
  await client.send(flow('order.place'), { type: 'CHANGE_QUANTITY', quantity: 2 })
  expect(said()).toEqual(['Your order: 1 × Latte, large. $5.25 in total.'])
  await client.prompt('remove the latte')
  expect(said().at(-1)).toBe('Your order is empty now.')
})

test('an order that is placed and then cancelled in words leaves a line for each', async () => {
  const { client, flow, said } = openShop()
  await client.prompt('a large latte')
  await client.prompt('confirm')
  await client.prompt('cancel my order')
  await client.send(flow('order.cancel'), { type: 'CONFIRM' })
  await client.dismiss(flow('order.cancel'))
  expect(said()).toEqual([
    'Order 1001 was placed.',
    'Order 1001 is cancelled. $5.25 goes back to Visa ending 4242.',
  ])
})

test('a cancellation that is not confirmed leaves nothing', async () => {
  const { client, flow, said } = openShop()
  await client.prompt('a large latte')
  await client.prompt('confirm')
  await client.prompt('cancel my order')
  await client.send(flow('order.cancel'), { type: 'KEEP' })
  expect(said()).toEqual(['Order 1001 was placed.'])
})

test('a press beside an answer that is then stopped is not put into words', async () => {
  const { client, flow, said } = openShop({
    run: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      }),
  })
  await client.invoke('order.place', { lines: [{ item: 'latte' }] })
  const answered = client.prompt('hm')
  await client.send(flow('order.place'), { type: 'CHANGE_SIZE', size: 'large' })
  await client.stop()
  await answered
  await client.send(flow('order.place'), { type: 'CHANGE_QUANTITY', quantity: 2 })
  expect(client.getState().flows[0]).toMatchObject({ context: { lines: [{ quantity: 2 }] } })
  expect(said()).toEqual([])
})
