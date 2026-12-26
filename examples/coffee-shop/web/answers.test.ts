import { expect, test } from 'vitest'
import { openCoffeeShop } from '../server/testing.ts'
import { createAsides, placeAsides, type Aside, type AsideStorage } from './answers.ts'

function openShop(storage?: AsideStorage) {
  const { client, flow, network } = openCoffeeShop()
  const asides = createAsides(client, storage)
  asides.subscribe(() => {})
  return {
    client,
    asides,
    network,
    instanceId: (intentId: string) => flow(intentId).instanceId,
    said: () => asides.getState().map(({ from, text }) => ({ from, text })),
    /** The feed as text, with the Flows by intentId in brackets */
    feed: () => {
      const { messages } = client.getState()
      const placed = placeAsides(asides.getState(), messages)
      return messages.flatMap((message) => [
        message.role === 'flow' ? `[${message.instanceId.split(':')[0]}]` : message.text,
        ...(placed.get(message.id) ?? []).map(({ text }) => text),
      ])
    },
  }
}

test('a dialog that closes after a cancellation leaves what it said', async () => {
  const { client, instanceId, said } = openShop()
  await client.prompt('a large latte')
  await client.send(instanceId('order.place'), 'CONFIRM')
  await client.prompt('cancel my order')
  await client.send(instanceId('order.cancel'), 'CONFIRM')
  expect(said()).toEqual([])
  await client.dismiss(instanceId('order.cancel'))
  expect(said()).toEqual([
    {
      from: 'assistant',
      text: 'Order 1001 is cancelled. $5.25 goes back to Visa ending 4242.',
    },
  ])
})

test('an order that is kept leaves nothing', async () => {
  const { client, instanceId, said } = openShop()
  await client.prompt('a large latte')
  await client.send(instanceId('order.place'), 'CONFIRM')
  await client.prompt('cancel my order')
  await client.send(instanceId('order.cancel'), 'KEEP')
  await client.dismiss(instanceId('order.cancel'))
  expect(client.getState().flows.map(({ intentId }) => intentId)).toEqual(['order.place'])
  expect(said()).toEqual([])
})

test('a cancellation in the tracker is said there, and not again', async () => {
  const { client, instanceId, said } = openShop()
  await client.prompt('a large latte')
  await client.send(instanceId('order.place'), 'CONFIRM')
  await client.prompt('where is my order')
  await client.send(instanceId('order.track'), 'CANCEL_ORDER')
  await client.send(instanceId('order.cancel'), 'CONFIRM')
  expect(client.getState().flows.some(({ intentId }) => intentId === 'order.cancel')).toBe(false)
  expect(said()).toEqual([])
})

/** Has the shop ask what to do with an order that has no place for a frappe */
async function askWith(shop: ReturnType<typeof openShop>) {
  await shop.client.prompt('a large latte and a frappe')
  const { clarification, messages } = shop.client.getState()
  return { option: clarification!.options![0]!, question: messages.at(-1)! }
}

test('a pressed answer stands after its question while its Flow is there, and goes with it', async () => {
  const shop = openShop()
  const { option, question } = await askWith(shop)
  const choosing = shop.asides.choose(option)
  // At once, not when the Flow is there
  expect(shop.said()).toEqual([{ from: 'user', text: option.label }])
  await choosing
  const instanceId = shop.instanceId('order.place')
  expect(shop.asides.getState()).toMatchObject([{ after: [question.id], instanceId }])

  await shop.client.prompt('show me the menu')
  expect(shop.said()).toEqual([{ from: 'user', text: option.label }])
  await shop.client.dismiss(instanceId)
  expect(shop.said()).toEqual([])
})

test('an answer whose Flow could not be opened is taken back, as its question can be answered again', async () => {
  const shop = openShop()
  const { option } = await askWith(shop)
  const answer = shop.network.current
  shop.network.current = () => Promise.reject(new TypeError('Failed to fetch'))
  await shop.asides.choose(option)
  expect(shop.said()).toEqual([])
  expect(shop.client.getState().clarification?.options).toContainEqual(option)

  shop.network.current = answer
  await shop.asides.choose(option)
  expect(shop.said()).toEqual([{ from: 'user', text: option.label }])
  expect(shop.client.getState().clarification).toBeUndefined()
})

test('an answer that opens nothing goes out as a message, and stands nowhere else', async () => {
  const { client, asides, said } = openShop()
  await client.prompt('a large latte')
  await asides.choose({ label: 'Make It Small', text: 'make it small' })
  expect(client.getState().messages).toContainEqual(
    expect.objectContaining({ role: 'user', text: 'make it small' }),
  )
  expect(said()).toEqual([])
})

test('what stands after a Flow stays there when that moves or closes', async () => {
  const { client, asides, instanceId, feed } = openShop()
  await client.prompt('a large latte')
  const [, card] = feed()
  asides.noteStop()
  expect(feed()).toEqual(['a large latte', card, 'You stopped the answer.'])
  await client.prompt('make it small')
  expect(feed()).toEqual(['a large latte', 'You stopped the answer.', 'make it small', card])
  asides.noteStop()
  await client.dismiss(instanceId('order.place'))
  expect(feed()).toEqual([
    'a large latte',
    'You stopped the answer.',
    'make it small',
    'You stopped the answer.',
  ])
})

test('nothing is left of what stood in a conversation that is empty again', async () => {
  const { client, asides, instanceId, said } = openShop()
  await client.invoke('menu.browse')
  asides.noteStop()
  expect(said()).toHaveLength(1)
  await client.dismiss(instanceId('menu.browse'))
  expect(said()).toEqual([])
})

test('they are kept, and stand where they were in a conversation that is opened again', async () => {
  let kept: readonly Aside[] = []
  const shop = openShop({ initial: [], keep: (asides) => (kept = asides) })
  const { option } = await askWith(shop)
  await shop.asides.choose(option)
  shop.asides.noteStop()
  expect(kept).toEqual(shop.asides.getState())
  expect(kept).toHaveLength(2)

  const again = createAsides(shop.client, { initial: kept, keep: (asides) => (kept = asides) })
  again.subscribe(() => {})
  expect(again.getState()).toEqual(shop.asides.getState())
  again.noteStop()
  expect(new Set(again.getState().map(({ id }) => id)).size).toBe(3)
  // The answer of a Flow that is gone is not kept either
  await shop.client.dismiss(shop.instanceId('order.place'))
  expect(kept.map(({ text }) => text)).toEqual([
    'You stopped the answer.',
    'You stopped the answer.',
  ])
})
