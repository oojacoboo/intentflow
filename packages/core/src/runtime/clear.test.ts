import { describe, expect, test, vi } from 'vitest'
import { FlowError } from '../index.ts'
import { createRunner, type AgentTurn, type FlowClient } from '../runtime.ts'
import {
  createShopClient,
  scriptedAgent,
  scriptedMatcher,
  type ShopClientOptions,
} from './testing/client.ts'
import { createShopEngine, openAnswer, settled } from './testing/engine.ts'
import { createOrdersClient, placeOrder } from './testing/orders.ts'
import { counterRegistration, createShopRegistry, customer } from './testing/registry.ts'
import { memory, type Answers } from './testing/storage.ts'

const empty = {
  flows: [],
  messages: [],
  toolCalls: [],
  status: 'idle',
  isAnswering: false,
  errors: {},
  pending: {},
}

const hello = { type: 'reply', text: 'Hello!' } as const

/** Notes each state that a subscriber is told of */
function follow(client: FlowClient) {
  const seen: ReturnType<FlowClient['getState']>[] = []
  client.subscribe(() => seen.push(client.getState()))
  return seen
}

/** Ends what a test held back, and checks that the client and the storage know nothing of it */
async function expectNothingFrom(
  { client, errors }: Pick<ReturnType<typeof createShopClient>, 'client' | 'errors'>,
  texts: ReadonlyMap<string, string>,
  finish: () => unknown,
) {
  const state = client.getState()
  const seen = follow(client)
  await finish()
  await settled()
  await settled()
  expect(client.getState()).toBe(state)
  expect(state).toEqual(empty)
  expect(seen).toEqual([])
  expect(texts.size).toBe(0)
  expect(errors).toEqual([])
}

describe.each<Answers>(['at once', 'with a promise'])(
  'clear, with a storage that answers %s',
  (answers) => {
    async function withContent(options: ShopClientOptions = {}) {
      const { storage, texts, written } = memory(answers)
      const shop = createShopClient({
        storage,
        matcher: scriptedMatcher(hello, hello).matcher,
        ...options,
      })
      await settled()
      await shop.client.prompt('hi')
      await shop.open('order.track', { orderId: '7' })
      await shop.open('order.place')
      await shop.client.invoke('no.such')
      await settled()
      expect(texts.size).toBe(1)
      expect(shop.client.getState().errors).toHaveProperty('')
      return { ...shop, storage, texts, written }
    }

    test('leaves nothing, and tells the subscribers once', async () => {
      const { client, texts } = await withContent()
      const seen = follow(client)
      const cleared = client.clear()
      // At once, so that nothing in between is drawn
      expect(client.getState()).toEqual(empty)
      expect(client.getRecords()).toEqual([])
      await cleared
      expect(texts.size).toBe(0)
      await settled()
      expect(seen).toEqual([client.getState()])
    })

    test('leaves a client that starts empty, and one that goes on', async () => {
      const { client, storage, texts, feed, open } = await withContent()
      await client.clear()
      const later = createShopClient({ firstId: 100, storage })
      await settled()
      expect(later.client.getState()).toEqual(empty)

      await client.prompt('hi again')
      await open('order.track', { orderId: '9' })
      await settled()
      expect(feed()).toEqual(['> hi again', 'Hello!', '[order.track viewing]'])
      const kept = JSON.parse(texts.get('intentflow')!)
      expect(kept.records).toEqual(client.getRecords())
      expect(kept.messages).toHaveLength(3)
    })

    test('does not bring back the Flows of the options', async () => {
      const first = createShopClient()
      await first.open('order.track', { orderId: '7' })
      const { storage } = memory(answers)
      const { client } = createShopClient({ storage, records: first.client.getRecords() })
      await settled()
      expect(client.getState().flows).toHaveLength(1)
      await client.clear()
      await settled()
      expect(client.getState()).toEqual(empty)
    })

    test('wins over a write that is under way', async () => {
      const { storage, texts } = memory(answers)
      const { promise, answer } = openAnswer()
      const shop = createShopClient({
        storage: {
          ...storage,
          setItem: async (key, text) => {
            await promise
            await storage.setItem(key, text)
          },
        },
      })
      await settled()
      await shop.open('order.place')
      await settled()
      const cleared = shop.client.clear()
      await expectNothingFrom(shop, texts, () => {
        answer(undefined)
        return cleared
      })
      expect(shop.client.getRecords()).toEqual([])
    })

    test('takes away what could not be read', async () => {
      const { storage, texts } = memory(answers)
      texts.set('intentflow', 'locked')
      const { client } = createShopClient({
        storage: {
          ...storage,
          getItem() {
            if (answers === 'with a promise') return Promise.reject(new Error('locked'))
            throw new Error('locked')
          },
        },
      })
      await settled()
      expect(texts.size).toBe(1)
      await client.clear()
      expect(texts.size).toBe(0)
    })

    test('does not reject when the storage fails, and the next change tries it again', async () => {
      let isBroken = true
      const { storage, texts } = memory(answers)
      const broken = new Error('no access')
      const { client, errors, open } = createShopClient({
        storage: {
          ...storage,
          removeItem(key) {
            if (!isBroken) return storage.removeItem(key)
            if (answers === 'with a promise') return Promise.reject(broken)
            throw broken
          },
        },
      })
      await settled()
      await open('order.track', { orderId: '7' })
      await settled()
      await client.clear()
      expect(client.getState()).toEqual(empty)
      expect(errors).toMatchObject([{ error: { cause: broken }, info: { operation: 'save' } }])
      expect(texts.size).toBe(1)
      isBroken = false
      await client.invoke('no.such')
      await settled()
      expect(texts.size).toBe(0)
    })

    test('tells that the storage fails, also when an earlier write had failed', async () => {
      const { storage, texts } = memory(answers)
      texts.set('intentflow', 'from before')
      const broken = new Error('no access')
      const fail = () => {
        if (answers === 'with a promise') return Promise.reject(broken)
        throw broken
      }
      const { client, errors, open } = createShopClient({
        storage: { ...storage, getItem: () => null, setItem: fail, removeItem: fail },
      })
      await settled()
      await open('order.track', { orderId: '7' })
      await settled()
      await open('order.track', { orderId: '8' })
      await settled()
      expect(errors).toHaveLength(1)
      await client.clear()
      const failure = { error: { cause: broken }, info: { operation: 'save' } }
      expect(errors).toMatchObject([failure, failure])
      expect(texts.size).toBe(1)
    })

    test('does not wait for what the next answer writes', async () => {
      const { storage, texts } = memory(answers)
      let writes = 0
      const { client } = createShopClient({
        matcher: scriptedMatcher(hello, hello).matcher,
        storage: {
          ...storage,
          async setItem(key, text) {
            writes += 1
            // The first one takes the place of what was there, and the answer comes while it is written
            await (writes === 1 ? settled() : openAnswer().promise)
            await storage.setItem(key, text)
          },
        },
      })
      await settled()
      const cleared = client.clear()
      void client.prompt('hi')
      let isCleared = false
      void cleared.then(() => {
        isCleared = true
      })
      await vi.waitFor(() => expect(writes).toBe(2))
      await settled()
      expect(isCleared).toBe(true)
      expect(texts.get('intentflow')).toContain('hi')
    })
  },
)

test('what a slow storage brings after that is not taken in, and what waited for it is not done', async () => {
  const { storage, texts } = memory()
  const before = createShopClient({ storage })
  const { instanceId } = await before.open('order.place')
  await settled()
  const kept = texts.get('intentflow')!
  const reading = openAnswer()
  const inputs: string[] = []
  const shop = createShopClient({
    firstId: 100,
    storage: { ...storage, getItem: () => reading.promise as Promise<string> },
    matcher: {
      async match({ text }) {
        inputs.push(text)
        return hello
      },
    },
  })
  const { client } = shop
  const readMenu = vi.fn<() => unknown>()
  shop.shop.readMenu = readMenu
  const waiting = [
    client.prompt('hi'),
    client.invoke('menu.browse'),
    client.send(instanceId, 'CONFIRM'),
    client.dismiss(instanceId),
  ]
  expect(client.getState().status).toBe('running')
  await client.clear()
  expect(texts.size).toBe(0)
  await expectNothingFrom(shop, texts, () => {
    reading.answer(kept)
    return Promise.all(waiting)
  })
  expect(inputs).toEqual([])
  expect(readMenu).not.toHaveBeenCalled()
  expect(shop.shop.placed).toEqual([])
})

test('a subscriber may clear when a storage that cannot be read has said so', async () => {
  const { storage, texts } = memory()
  texts.set('intentflow', 'locked')
  const { client } = createShopClient({
    storage: { ...storage, getItem: () => Promise.reject(new Error('locked')) },
  })
  const cleared = new Promise<void>((resolve) => {
    const unsubscribe = client.subscribe(() => {
      unsubscribe()
      resolve(client.clear())
    })
  })
  await cleared
  await settled()
  expect(texts.size).toBe(0)
  expect(client.getState()).toEqual(empty)
})

test('the Flows of the options are not asked for either, when the storage answers after that', async () => {
  const placed = await placeOrder({}, 'order.track')
  const { storage, texts } = memory()
  const reading = openAnswer()
  const orders = createOrdersClient({
    firstId: 100,
    records: placed.client.getRecords(),
    storage: { ...storage, getItem: () => reading.promise as Promise<null> },
  })
  await orders.client.clear()
  await expectNothingFrom(orders, texts, () => reading.answer(null))
  expect(orders.takeRequests()).toEqual([])
})

test.each<[string, (reading: ReturnType<typeof openAnswer>) => void]>([
  ['fails', ({ fail }) => fail(new Error('locked'))],
  ['brings what cannot be read', ({ answer }) => answer('hello')],
])('a slow storage that %s after that is no news', async (_, end) => {
  const { storage, texts } = memory()
  const reading = openAnswer()
  const shop = createShopClient({
    storage: { ...storage, getItem: () => reading.promise as Promise<string> },
  })
  await shop.client.clear()
  await expectNothingFrom(shop, texts, () => end(reading))
  expect(shop.client.getRecords()).toEqual([])
})

describe('what is under way', () => {
  test.each(['answers', 'fails'])(
    'a handler goes on, and nobody hears that it %s',
    async (ending) => {
      const { storage, texts } = memory()
      const shop = createShopClient({ storage })
      const { promise, answer, fail } = openAnswer()
      shop.shop.confirm = () => promise
      const { instanceId } = await shop.open('order.place')
      const sent = shop.client.send(instanceId, 'CONFIRM')
      const next = shop.client.send(instanceId, 'CONFIRM')
      await settled()
      await shop.client.clear()
      expect(shop.shop.signals[0]!.aborted).toBe(false)
      await expectNothingFrom(shop, texts, () =>
        ending === 'answers'
          ? answer({ event: { type: 'SUCCESS', orderId: '7' } })
          : fail(new FlowError('SERVICE_UNAVAILABLE', 'The shop cannot be reached.')),
      )
      expect(await sent).toBe(false)
      expect(await next).toBe(false)
      expect(shop.shop.placed).toHaveLength(1)
    },
  )

  test('a handler that breaks is told to the application', async () => {
    const { storage, texts } = memory()
    const { client, shop, errors, open } = createShopClient({ storage })
    const { promise, fail } = openAnswer()
    shop.confirm = () => promise
    const { instanceId } = await open('order.place')
    const sent = client.send(instanceId, 'CONFIRM')
    await settled()
    await client.clear()
    const cause = new TypeError('total is undefined')
    fail(cause)
    expect(await sent).toBe(false)
    expect(errors).toMatchObject([
      { error: { cause }, info: { operation: 'send', intentId: 'order.place', instanceId } },
    ])
    expect(client.getState()).toEqual(empty)
    expect(texts.size).toBe(0)
  })

  test('an event that waits for its turn is not sent', async () => {
    const { storage, texts } = memory()
    const { registration, work } = counterRegistration()
    const shop = createShopClient({ storage, extraFlows: [registration] })
    const { instanceId } = await shop.open('counter.run')
    const sent = ['SAVE', 'SAVE'].map((type) => shop.client.send(instanceId, type))
    await settled()
    expect(shop.client.getState().pending).toEqual({ [instanceId]: ['SAVE', 'SAVE'] })
    await shop.client.clear()
    await expectNothingFrom(shop, texts, work.finish)
    expect(await Promise.all(sent)).toEqual([false, false])
    expect(work.calls).toHaveLength(1)
  })

  test('a child that is opening does not open', async () => {
    const { storage, texts } = memory()
    const shop = createShopClient({ storage })
    const { promise, answer } = openAnswer()
    shop.shop.readMenu = () => promise
    const { instanceId } = await shop.open('order.place')
    const sent = shop.client.send(instanceId, 'ADD_ITEM')
    await settled()
    expect(shop.client.getState().status).toBe('running')
    await shop.client.clear()
    await expectNothingFrom(shop, texts, () => {
      answer({ drinks: [] })
      return sent
    })
  })

  test('a Flow that is opening does not open, and its request ends', async () => {
    const { storage, texts } = memory()
    const { promise, answer } = openAnswer()
    const { registry, shop: menu } = createShopRegistry()
    menu.readMenu = () => promise
    const signals: AbortSignal[] = []
    const runner = createRunner({ registry, session: customer })
    const shop = createShopClient({
      storage,
      registry,
      runner: {
        ...runner,
        hydrate(request, signal) {
          signals.push(signal)
          return runner.hydrate(request, signal)
        },
      },
    })
    const invoked = shop.client.invoke('menu.browse')
    await settled()
    await shop.client.clear()
    expect(signals.map(({ aborted }) => aborted)).toEqual([true])
    await expectNothingFrom(shop, texts, () => {
      answer({ drinks: [] })
      return invoked
    })
  })

  test('a Flow whose hydrator has just answered does not open either', async () => {
    const shop = createShopClient()
    const { promise, answer } = openAnswer()
    shop.shop.readMenu = () => promise
    const invoked = shop.client.invoke('menu.browse')
    await settled()
    answer({ drinks: [] })
    // In the middle of what follows on the answer
    for (let step = 0; step < 4; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one step after the other
      await Promise.resolve()
    }
    await shop.client.clear()
    await invoked
    await settled()
    expect(shop.client.getState()).toEqual(empty)
  })

  test('a record that is being read is not taken in, and is not asked for again', async () => {
    const { storage, texts } = memory()
    const orders = await placeOrder({ storage }, 'order.track')
    const reading = openAnswer()
    orders.instead.READ = () => reading.promise
    const refreshed = orders.refresh()
    await settled()
    expect(orders.takeRequests()).toEqual(['READ 1001'])
    const cleared = orders.client.clear()
    // It does not wait for the API
    await refreshed
    await cleared
    await expectNothingFrom(orders, texts, () => reading.answer({ id: '1001', status: 'ready' }))
    expect(orders.takeRequests()).toEqual([])
  })

  test('a handler about a record does not have the API asked for it', async () => {
    const { storage, texts } = memory()
    const orders = await placeOrder({ storage }, 'order.cancel')
    const cancelling = openAnswer()
    orders.instead.CANCEL = () => cancelling.promise
    const sent = orders.client.send(orders.flow('order.cancel').instanceId, 'CONFIRM')
    await settled()
    await orders.client.clear()
    await expectNothingFrom(orders, texts, () => {
      cancelling.answer({ id: '1001', status: 'cancelled' })
      return sent
    })
    expect(orders.takeRequests()).toEqual(['CANCEL 1001'])
  })

  test.each(['answers', 'breaks'])(
    'a Flow of the new conversation has its record as a handler of the old one left it, which %s',
    async (ending) => {
      const orders = await placeOrder({ onError: () => {} }, 'order.cancel')
      const { orders: atTheShop, instead, client, open, statuses, takeRequests } = orders
      const cancelling = openAnswer()
      instead.CANCEL = async () => {
        await cancelling.promise
        atTheShop.set('1001', { id: '1001', status: 'cancelled' })
        if (ending === 'breaks') throw new Error('The connection was lost')
      }
      const sent = client.send(orders.flow('order.cancel').instanceId, 'CONFIRM')
      await settled()
      await client.clear()
      // It ends for the conversation that is there by then
      await client.clear()
      await open('order.track')
      expect(statuses()).toEqual([['order.track', 'received']])
      takeRequests()
      cancelling.answer(undefined)
      await sent
      await settled()
      expect(statuses()).toEqual([['order.track', 'cancelled']])
      expect(takeRequests()).toEqual(['READ 1001'])
    },
  )

  test('a Flow that waits for the place of another one does not open', async () => {
    const { storage, texts } = memory()
    const orders = await placeOrder({ storage }, 'order.cancel')
    const cancelling = openAnswer()
    orders.instead.CANCEL = () => cancelling.promise
    const { client } = orders
    const sent = client.send(orders.flow('order.cancel').instanceId, 'CONFIRM')
    const invoked = client.invoke('order.cancel', { orderId: '1001' })
    await settled()
    expect(orders.takeRequests()).toEqual(['CANCEL 1001', 'GET 1001'])
    await client.clear()
    await expectNothingFrom(orders, texts, () => {
      cancelling.answer(undefined)
      return Promise.all([sent, invoked])
    })
    expect(orders.takeRequests()).toEqual([])
  })

  test('nor in the engine that has ended', async () => {
    const { engine, shop, open, send, errors } = createShopEngine()
    const { promise, answer } = openAnswer()
    shop.confirm = () => promise
    const { instanceId } = await open('order.place')
    const ended = [send(instanceId, 'CONFIRM'), open('order.place')]
    await settled()
    engine.end()
    answer({ event: { type: 'SUCCESS', orderId: '7' } })
    expect((await Promise.allSettled(ended)).map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
    ])
    expect(engine.getRecords()).toEqual([])
    expect(errors).toEqual([])
  })
})

describe('an answer', () => {
  test('is stopped, and what it still says and does lands nowhere', async () => {
    const { storage, texts } = memory()
    const { promise, answer } = openAnswer()
    const signals: AbortSignal[] = []
    const results: unknown[] = []
    const { agent, verify } = scriptedAgent(async (call, { signal, write, runTool }: AgentTurn) => {
      signals.push(signal)
      write('One mo')
      await runTool('search', {}, () => promise)
      write('ment')
      results.push(await call('order_track', { orderId: '7' }))
    })
    const shop = createShopClient({ storage, agent })
    const prompts = [shop.client.prompt('hello'), shop.client.prompt('and then?')]
    await settled()
    expect(shop.client.getState()).toMatchObject({ isAnswering: true, status: 'running' })
    const cleared = shop.client.clear()
    expect(signals[0]!.aborted).toBe(true)
    // Neither waits for the agent
    await Promise.all(prompts)
    await cleared
    await expectNothingFrom(shop, texts, () => answer(undefined))
    // The second one never began, and the tool of the first opened nothing
    expect(signals).toHaveLength(1)
    expect(results).toMatchObject([{ error: {} }])
    verify()
  })

  test('to the next message knows nothing of what was said before', async () => {
    const turns: Pick<AgentTurn, 'text' | 'messages' | 'flows' | 'conversation'>[] = []
    const { agent } = scriptedAgent((_, { text, messages, flows, conversation, write }) => {
      turns.push({ text, messages, flows, conversation })
      write('Sure.')
    })
    const { client, open } = createShopClient({ agent })
    await client.prompt('a latte')
    await open('order.track', { orderId: '7' })
    await client.prompt('and a cake')
    expect(turns.map(({ conversation }) => conversation)).toEqual([1, 1])
    expect(turns[1]).toMatchObject({ messages: [{}, {}], flows: [{}] })
    await client.clear()
    await client.prompt('good morning')
    expect(turns[2]).toEqual({ text: 'good morning', messages: [], flows: [], conversation: 2 })
  })

  test('to a message after that does not wait for one before it', async () => {
    const { agent } = scriptedAgent(async (_, { text, write }) => {
      if (text === 'hello') await openAnswer().promise
      write('Hi!')
    })
    const { client, feed } = createShopClient({ agent })
    void client.prompt('hello')
    await settled()
    await client.clear()
    await client.prompt('anyone?')
    expect(feed()).toEqual(['> anyone?', 'Hi!'])
    expect(client.getState().status).toBe('idle')
  })
})

test('a subscriber may clear, and the others see the empty state', async () => {
  const { client } = createShopClient()
  const clearOnce = vi.fn<() => void>(() => {
    if (client.getState().flows.length > 0) void client.clear()
  })
  client.subscribe(clearOnce)
  const seen = follow(client)
  await client.invoke('order.track', { orderId: '7' })
  await settled()
  expect(seen.at(-1)).toEqual(empty)
  expect(client.getState()).toEqual(empty)
})
