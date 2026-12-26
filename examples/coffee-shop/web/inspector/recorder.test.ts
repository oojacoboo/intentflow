import { createAgUiClient } from '@intentflow/react'
import { createLocalAgent, type FlowAgent } from '@intentflow/server'
import { expect, test, vi } from 'vitest'
import { definitions } from '../../flows/index.ts'
import { createCoffeeShopFlows } from '../../server/registry.ts'
import { demoSession } from '../../server/session.ts'
import { createShop } from '../../shop/shop.ts'
import { createRecorder } from './recorder.ts'

function openShop(agent?: FlowAgent) {
  const flows = createCoffeeShopFlows({ agent, shop: createShop({ paymentDelay: 5 }) })
  const transport = createLocalAgent(flows, { session: demoSession() })
  const client = createAgUiClient({ agent: transport, flows: definitions })
  const recorder = createRecorder({ agent: transport, client, definitions })
  const names = (direction: string) =>
    recorder
      .getState()
      .log.filter((entry) => entry.direction === direction)
      .map(({ name, summary }) => [name, summary])
      .toReversed()
  return { client, recorder, transport, names }
}

test('a prompt is recorded with the Flow it matched', async () => {
  const { client, recorder, names } = openShop()
  await client.prompt('Order a large latte')
  expect(recorder.getState().prompt).toEqual({
    text: 'Order a large latte',
    match: {
      intentId: 'order.place',
      confidence: expect.any(Number),
      entities: { lines: [{ item: 'latte', size: 'large' }] },
    },
  })
  expect(recorder.getState().prompt?.match?.confidence).toBeGreaterThan(0.5)
  expect(names('sent')).toEqual([['prompt', 'Order a large latte']])
  expect(names('received')).toContainEqual([
    'ACTIVITY_SNAPSHOT',
    'order.place: reviewing, revision 1',
  ])
})

test.each([
  ['tell me a joke about giraffes', 'Answered in words'],
  ['make it small', 'Acted on Place Order'],
])('"%s" is recorded as: %s', async (text, answer) => {
  const { client, recorder } = openShop()
  await client.prompt('Order a large latte')
  await client.prompt(text)
  expect(recorder.getState().prompt).toEqual({ text, answer })
})

test('a state shown before the server answered is recorded as predicted, once', async () => {
  const { client, names, recorder } = openShop()
  await client.prompt('Order a large latte')
  const [order] = client.getState().flows
  await client.send(order!.instanceId, 'CONFIRM')
  expect(names('predicted')).toEqual([['order.place', 'processing']])
  expect(names('sent').at(-1)).toEqual(['event', 'CONFIRM'])
  expect(recorder.getState().received.get(order!.instanceId)?.state).toBe('confirmed')

  recorder.clear()
  expect(recorder.getState().log).toEqual([])
})

test('an answer that comes in pieces is one entry, and the prompt is marked as an agent’s', async () => {
  const { client, recorder, names } = openShop({
    run: async ({ write }) => {
      for (const piece of ['Good ', 'morning', '.']) write(piece)
    },
  })
  await client.prompt('hello')
  expect(names('received').filter(([name]) => name === 'TEXT_MESSAGE_CONTENT')).toEqual([
    ['TEXT_MESSAGE_CONTENT', 'Good morning.'],
  ])
  expect(recorder.getState().prompt).toMatchObject({ text: 'hello', isAgent: true })
})

test('a press during an answer leaves the record of the prompt alone', async () => {
  let finish: (() => void) | undefined
  const { client, recorder, names } = openShop({
    async run({ write }) {
      write('Good ')
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      write('morning.')
    },
  })
  await client.invoke('order.place', { lines: [{ item: 'latte' }] })
  const answered = client.prompt('hello')
  await vi.waitFor(() => expect(client.getState().messages.at(-1)).toMatchObject({ text: 'Good ' }))
  const [order] = client.getState().flows
  await client.send(order!.instanceId, { type: 'CHANGE_SIZE', size: 'large' })
  finish?.()
  await answered
  expect(recorder.getState().prompt).toMatchObject({ text: 'hello', isAgent: true })
  expect(names('received').filter(([name]) => name === 'TEXT_MESSAGE_CONTENT')).toEqual([
    ['TEXT_MESSAGE_CONTENT', 'Good morning.'],
  ])
  expect(recorder.getState().received.get(order!.instanceId)?.revision).toBe(2)
})

test('a press after an answer leaves the record of the prompt alone', async () => {
  const { client, recorder } = openShop()
  await client.prompt('Order a large latte')
  await client.prompt('tell me a joke about giraffes')
  const before = recorder.getState().prompt
  const [order] = client.getState().flows
  await client.send(order!.instanceId, { type: 'CHANGE_SIZE', size: 'small' })
  expect(recorder.getState().received.get(order!.instanceId)?.revision).toBe(2)
  expect(recorder.getState().prompt).toEqual(before)
})

test('a prompt is recorded with what the visitor had before them, and what was not answered yet', async () => {
  const { client, recorder } = openShop()
  const sentPrompt = () => recorder.getState().log.find(({ name }) => name === 'prompt')?.payload
  await client.prompt('Order a large latte')
  expect(sentPrompt()).toEqual({ text: 'Order a large latte', shownRevisions: {} })
  const { instanceId } = client.getState().flows[0]!
  await Promise.all([
    client.send(instanceId, { type: 'CHANGE_SIZE', size: 'small' }),
    client.prompt('tell me a joke about giraffes'),
  ])
  expect(sentPrompt()).toEqual({
    text: 'tell me a joke about giraffes',
    shownRevisions: { [instanceId]: 1 },
    pendingEventIds: [expect.any(String)],
  })
})

/** Begins an answer, and says nothing until it is stopped */
const silentAgent: FlowAgent = {
  run: ({ signal }) =>
    new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    }),
}

test('an answer that was stopped before its first word is recorded as that', async () => {
  const { client, recorder } = openShop(silentAgent)
  const answered = client.prompt('hello')
  await vi.waitFor(() => expect(recorder.getState().prompt).toMatchObject({ isAgent: true }))
  expect(recorder.getState().prompt).not.toHaveProperty('answer')
  await client.stop()
  await answered
  expect(recorder.getState().prompt).toMatchObject({ answer: 'Stopped before an answer' })
})

test('an answer whose connection broke is not recorded as stopped', async () => {
  const { client, recorder, transport } = openShop(silentAgent)
  vi.spyOn(transport, 'run').mockImplementation(() => {
    throw new TypeError('Failed to fetch')
  })
  await client.prompt('hello')
  expect(recorder.getState().prompt).toMatchObject({ answer: 'Broke off without an answer' })
})
