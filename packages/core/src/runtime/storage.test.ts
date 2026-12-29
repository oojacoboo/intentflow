import { describe, expect, test, vi } from 'vitest'
import { FlowError } from '../index.ts'
import type { MatchResult } from '../runtime.ts'
import { createShopClient, scriptedMatcher, type ShopClientOptions } from './testing/client.ts'
import { openAnswer, settled } from './testing/engine.ts'
import { machineFlow, picking, waitsFor } from './testing/machines.ts'
import { counterRegistration, createShopRegistry, cupRegistration } from './testing/registry.ts'
import { memory, type Answers } from './testing/storage.ts'

const milk = { type: 'event', event: { type: 'ADD', what: 'milk' } } as const
const clarify = {
  message: 'Hot or iced?',
  options: [{ label: 'Hot', intentId: 'cup.fill', entities: { drink: 'chai' } }],
}
const question: MatchResult = { type: 'clarify', clarify }

const wasInterrupted = {
  code: 'SERVICE_UNAVAILABLE',
  message:
    'This was interrupted, and we could not see whether it went through. Press again to find out.',
}

describe.each<Answers>(['at once', 'with a promise'])('a storage that answers %s', (answers) => {
  test('brings back the messages, the Flows and an open question, in their order', async () => {
    const { storage } = memory(answers)
    const extraFlows = [cupRegistration().registration]
    const { matcher } = scriptedMatcher(milk, question)
    const first = createShopClient({ storage, extraFlows, matcher })
    await settled()
    const cup = await first.open('cup.fill')
    await first.client.prompt('milk')
    await first.open('order.track', { orderId: '9' })
    await first.client.prompt('a chai')
    await settled()
    const before = first.client.getState()
    expect(first.feed()).toEqual([
      '> milk',
      '[cup.fill filling]',
      '[order.track viewing]',
      '> a chai',
      'Hot or iced?',
    ])

    const second = createShopClient({ firstId: 100, storage, extraFlows })
    // With an answer at once they are there when createFlowClient returns
    expect(second.client.getState().status).toBe(answers === 'at once' ? 'idle' : 'running')
    expect(second.client.getState().flows).toHaveLength(answers === 'at once' ? 2 : 0)
    if (answers === 'with a promise') await settled()
    expect(second.client.getState()).toEqual(before)
    expect(second.client.getState().status).toBe('idle')
    expect(second.client.getState().clarification).toEqual(clarify)
    expect(second.client.getState().messages[1]).toEqual({
      id: `${cup.instanceId}#2`,
      role: 'flow',
      instanceId: cup.instanceId,
    })
    expect(second.client.getRecords()).toEqual(first.client.getRecords())
    expect(second.errors).toEqual([])
  })

  test('what the user does at once comes after what was kept', async () => {
    const { storage } = memory(answers)
    const first = createShopClient({ storage })
    await settled()
    const { instanceId } = await first.open('order.place')
    await settled()

    const second = createShopClient({ firstId: 100, storage })
    const sent = second.client.send(instanceId, 'CONFIRM')
    await second.client.invoke('order.track', { orderId: '7' })
    await second.client.prompt('hello')
    expect(await sent).toBe(true)
    expect(second.client.getState().flows.map(({ intentId }) => intentId)).toEqual([
      'order.place',
      'order.track',
    ])
    expect(second.feed()).toEqual(['[order.track viewing]', '> hello'])
  })

  test('a handler that was at work leaves its Flow as before, with an error and the same key', async () => {
    const { storage } = memory(answers)
    const first = createShopClient({ storage })
    await settled()
    first.shop.confirm = () => openAnswer().promise
    const { instanceId } = await first.open('order.place')
    void first.client.send(instanceId, 'CONFIRM')
    await settled()
    expect(first.flow('order.place').state).toBe('processing')
    expect(first.shop.placed).toHaveLength(1)

    // The page is loaded again, twice, before the user presses
    createShopClient({ storage })
    await settled()
    const second = createShopClient({ firstId: 100, storage })
    await settled()
    expect(second.flow('order.place').state).toBe('review')
    expect(second.client.getState()).toMatchObject({
      status: 'idle',
      pending: {},
      errors: { [instanceId]: { ...wasInterrupted, instanceId } },
    })
    // The client does not repeat it by itself
    expect(second.shop.placed).toEqual([])
    expect(await second.client.send(instanceId, 'CONFIRM')).toBe(true)
    expect(second.shop.placed[0]!.idempotencyKey).toBe(first.shop.placed[0]!.idempotencyKey)
    expect(second.client.getState().errors).toEqual({})
    expect(second.client.getRecords()[0]).not.toHaveProperty('unfinished')
  })

  test('the end of a child that its parent was taking is taken again, with the same key', async () => {
    const { storage } = memory(answers)
    const first = createShopClient({ storage })
    await settled()
    first.shop.addDrink = () => openAnswer().promise
    const { instanceId } = await first.open('order.place')
    await first.client.send(instanceId, 'ADD_ITEM')
    const choice = { type: 'SELECT', drinkId: 'latte' }
    void first.client.send(first.flow('menu.browse').instanceId, choice)
    await settled()

    const second = createShopClient({ firstId: 100, storage })
    await settled()
    await settled()
    const { flows, pending, errors } = second.client.getState()
    expect(flows).toMatchObject([{ instanceId, state: 'review', props: { drinks: [{}, {}] } }])
    expect([pending, errors]).toEqual([{}, {}])
    expect(second.shop.added).toEqual(first.shop.added)
  })

  test.each<[string, () => unknown]>([
    ['is still opening', () => openAnswer().promise],
    // Safari ends all requests of a page, and lets it go on for a moment
    ['could not open either', () => Promise.reject(new Error('the page is being left'))],
  ])(
    'so is one whose handler failed as the page was left, when the child that opens anew %s',
    async (_, readMenu) => {
      const { storage } = memory(answers)
      const first = createShopClient({ storage })
      await settled()
      const { instanceId } = await first.open('order.place')
      await first.client.send(instanceId, 'ADD_ITEM')
      first.shop.addDrink = () => Promise.reject(new Error('the page is being left'))
      first.shop.readMenu = readMenu
      const choice = { type: 'SELECT', drinkId: 'latte' }
      void first.client.send(first.flow('menu.browse').instanceId, choice)
      await settled()
      await settled()
      expect(first.client.getState().flows).toHaveLength(1)

      const second = createShopClient({ firstId: 100, storage })
      await settled()
      await settled()
      const { flows, pending, errors } = second.client.getState()
      expect(flows).toMatchObject([{ instanceId, state: 'review', props: { drinks: [{}, {}] } }])
      expect([pending, errors]).toEqual([{}, {}])
      expect(second.shop.added).toEqual(first.shop.added)
    },
  )

  test('a handler that gave no answer before the reload says so after it, until an answer came', async () => {
    const { storage } = memory(answers)
    const first = createShopClient({ storage })
    await settled()
    const lost = new FlowError('SERVICE_UNAVAILABLE', 'The shop cannot be reached.')
    first.shop.confirm = () => Promise.reject(lost)
    const { instanceId } = await first.open('order.place')
    expect(await first.client.send(instanceId, 'CONFIRM')).toBe(false)
    expect(first.client.getState().errors[instanceId]).toMatchObject({ message: lost.message })
    await settled()

    const second = createShopClient({ firstId: 100, storage })
    await settled()
    expect(second.flow('order.place').state).toBe('review')
    expect(second.client.getState().errors).toMatchObject({
      [instanceId]: { ...wasInterrupted, instanceId },
    })
    // This says nothing about the first try, so what became of that is still not known
    second.shop.confirm = () =>
      Promise.reject(new FlowError('AUTH_REQUIRED', 'Please sign in again.'))
    expect(await second.client.send(instanceId, 'CONFIRM')).toBe(false)
    expect(second.client.getState().errors[instanceId]).toMatchObject({ code: 'AUTH_REQUIRED' })
    expect(second.shop.placed[0]!.idempotencyKey).toBe(first.shop.placed[0]!.idempotencyKey)
    await settled()

    const third = createShopClient({ firstId: 200, storage })
    await settled()
    expect(third.client.getState().errors).toMatchObject({
      [instanceId]: { ...wasInterrupted, instanceId },
    })
    expect(await third.client.send(instanceId, 'CONFIRM')).toBe(true)
    await settled()

    const fourth = createShopClient({ firstId: 300, storage })
    await settled()
    expect(fourth.flow('order.place').state).toBe('confirmed')
    expect(fourth.client.getState().errors).toEqual({})
  })

  test('a first try that was refused is no reason to say so', async () => {
    const { storage } = memory(answers)
    const first = createShopClient({ storage })
    await settled()
    first.shop.confirm = () =>
      Promise.reject(new FlowError('STATE_CONFLICT', 'The price has changed.'))
    const { instanceId } = await first.open('order.place')
    expect(await first.client.send(instanceId, 'CONFIRM')).toBe(false)
    await settled()
    const second = createShopClient({ firstId: 100, storage })
    await settled()
    expect(second.flow('order.place').state).toBe('review')
    expect(second.client.getState().errors).toEqual({})
  })

  test('a write that fails is reported once, and the client goes on', async () => {
    const { storage, texts } = memory(answers)
    let isFull = true
    const full = new Error('the storage is full')
    const { client, errors, open } = createShopClient({
      storage: {
        ...storage,
        setItem(key, text) {
          if (!isFull) return storage.setItem(key, text)
          if (answers === 'with a promise') return Promise.reject(full)
          throw full
        },
      },
    })
    await settled()
    await open('order.track', { orderId: '7' })
    await settled()
    await open('order.track', { orderId: '8' })
    await settled()
    expect(client.getState().flows).toHaveLength(2)
    expect(client.getState().errors).toEqual({})
    expect(errors).toMatchObject([{ error: { cause: full }, info: { operation: 'save' } }])

    isFull = false
    await open('order.track', { orderId: '9' })
    await settled()
    expect(JSON.parse(texts.get('intentflow')!).records).toHaveLength(3)
    // It is news again when it fails after that
    isFull = true
    await open('order.track', { orderId: '10' })
    await settled()
    expect(errors).toHaveLength(2)
  })

  test('one that cannot be read is reported, and the client starts empty', async () => {
    const broken = new Error('access denied')
    const { client, errors, open } = createShopClient({
      storage: {
        ...memory().storage,
        getItem() {
          if (answers === 'with a promise') return Promise.reject(broken)
          throw broken
        },
      },
    })
    await open('order.track', { orderId: '7' })
    expect(client.getState()).toMatchObject({ status: 'idle', flows: [{}] })
    expect(errors).toMatchObject([{ error: { cause: broken }, info: { operation: 'load' } }])
  })

  test('what could not be read stays until there is something new to keep', async () => {
    const { storage, texts } = memory(answers)
    await createShopClient({ storage }).open('order.track', { orderId: '7' })
    await settled()
    const before = texts.get('intentflow')
    expect(before).toBeDefined()
    const { client, open, errors } = createShopClient({
      firstId: 100,
      storage: {
        ...storage,
        getItem() {
          if (answers === 'with a promise') return Promise.reject(new Error('locked'))
          throw new Error('locked')
        },
      },
    })
    await settled()
    // It changes the state, but nothing of what is kept
    await client.invoke('no.such')
    await settled()
    expect(texts.get('intentflow')).toBe(before)

    await open('order.track', { orderId: '8' })
    await settled()
    expect(JSON.parse(texts.get('intentflow')!).records).toMatchObject([
      { props: { orderId: '8' } },
    ])
    expect(errors).toHaveLength(1)
  })

  test('words do not act on a Flow that was not on the screen when they were written', async () => {
    const { storage } = memory(answers)
    const { instanceId } = await createShopClient({ storage }).open('order.place')
    await settled()
    const confirm = { type: 'event', event: { type: 'CONFIRM' } } as const
    const second = createShopClient({
      storage,
      firstId: 100,
      matcher: scriptedMatcher(confirm, confirm).matcher,
    })
    await second.client.prompt('yes, confirm it')
    // A storage that answers at once had it there from the start
    expect(second.shop.placed).toHaveLength(answers === 'at once' ? 1 : 0)
    if (answers === 'at once') return
    expect(second.texts()).toEqual(['Please look at Place Order and confirm it there.'])
    await second.client.prompt('yes, confirm it')
    expect(second.flow('order.place')).toMatchObject({ instanceId, state: 'confirmed' })
  })
})

test('the end of a child is taken after a reload, also when all that came after it failed too', async () => {
  const { storage } = memory()
  const ends: string[] = []
  const flowsWith = (isLeaving: () => boolean, page: string) => {
    const act = () => {
      if (isLeaving()) throw new Error('the page is being left')
    }
    return [
      machineFlow(
        'seat.hold',
        { asking: waitsFor('seat.pick', 'idle'), idle: {} },
        {
          onChildEnd() {
            ends.push(page)
            act()
          },
        },
      ),
      machineFlow('seat.pick', picking, { hydrate: act }),
    ]
  }
  let isLeaving = false
  const first = createShopClient({ storage, extraFlows: flowsWith(() => isLeaving, 'first') })
  await first.open('seat.hold')
  isLeaving = true
  await first.client.send(first.flow('seat.pick').instanceId, 'PICK')
  // For the end, and then for the child that could not open anew
  expect(ends).toEqual(['first', 'first'])
  expect(first.client.getRecords()).toMatchObject([
    { intentId: 'seat.hold', unfinished: 'done.picked' },
    { intentId: 'seat.pick', status: 'done' },
  ])
  await settled()

  const second = createShopClient({
    firstId: 100,
    storage,
    extraFlows: flowsWith(() => false, 'second'),
  })
  await settled()
  expect(ends).toEqual(['first', 'first', 'second'])
  expect(second.client.getState()).toMatchObject({ flows: [{ state: 'idle' }] })
  expect(second.client.getState().errors).toEqual({})
  expect(second.client.getRecords()[0]).not.toHaveProperty('unfinished')
})

test('a parent goes on without an error when its handler for the end of the child is gone by then', async () => {
  const { storage } = memory()
  const states = { asking: waitsFor('seat.pick', 'idle'), idle: {} }
  const flowsWith = (handlers?: { onChildEnd: () => void }) => [
    machineFlow('seat.hold', states, handlers),
    machineFlow('seat.pick', picking),
  ]
  const first = createShopClient({
    storage,
    extraFlows: flowsWith({ onChildEnd: () => openAnswer().promise as never }),
  })
  await first.open('seat.hold')
  void first.client.send(first.flow('seat.pick').instanceId, 'PICK')
  await settled()

  const { client } = createShopClient({ firstId: 100, storage, extraFlows: flowsWith() })
  await settled()
  expect(client.getState().flows).toMatchObject([{ intentId: 'seat.hold', state: 'idle' }])
  expect(client.getState().errors).toEqual({})
})

test('a Flow that only reads has no error', async () => {
  const { storage } = memory()
  const { shop, registry } = createShopRegistry()
  shop.refresh = () => openAnswer().promise
  const readOnly = {
    ...registry,
    getRegistration: (intentId: string) => {
      const registration = registry.getRegistration(intentId)
      return registration && { ...registration, isReadOnly: true }
    },
  }
  const first = createShopClient({ storage, registry: readOnly })
  const { instanceId } = await first.open('order.track', { orderId: '7' })
  void first.client.send(instanceId, 'REFRESH')
  await settled()
  expect(first.client.getRecords()).toMatchObject([{ unfinished: 'REFRESH' }])
  const second = createShopClient({ firstId: 100, storage, registry: readOnly })
  expect(second.client.getState()).toMatchObject({ flows: [{ instanceId }], errors: {} })
  expect(second.client.getRecords()[0]).not.toHaveProperty('unfinished')
})

/** The text that a client with a Flow and a message left */
async function leftBy(options: ShopClientOptions = {}) {
  const { storage, texts } = memory()
  const shop = createShopClient({
    storage,
    matcher: scriptedMatcher({ type: 'reply', text: 'Hello!' }).matcher,
    ...options,
  })
  await shop.client.prompt('hi')
  await shop.open('order.track', { orderId: '7' })
  await shop.open('order.place')
  await settled()
  return { storage, texts, text: JSON.parse(texts.get('intentflow')!) as Record<string, unknown> }
}

test.each<[string, (text: Record<string, unknown>) => string]>([
  ['a text of another version', (text) => JSON.stringify({ ...text, v: 2 })],
  ['a text that is no JSON', () => 'hello'],
  ['JSON of something else', () => '[]'],
  ['one with messages that are none', (text) => JSON.stringify({ ...text, messages: [1] })],
])('%s is dropped', async (_, change) => {
  const { storage, texts, text } = await leftBy()
  texts.set('intentflow', change(text))
  const { client, errors } = createShopClient({ storage })
  expect(client.getState()).toMatchObject({ flows: [], messages: [], errors: {} })
  expect(errors).toMatchObject([{ info: { operation: 'load' } }])
  await settled()
  expect(texts.size).toBe(0)
})

test('a record that its Flow no longer knows is dropped, and the others stay', async () => {
  const { storage, texts, text } = await leftBy()
  const [track, order] = text['records'] as Record<string, unknown>[]
  const gone = { ...track, instanceId: 'gone', intentId: 'order.gift' }
  const lost = { ...order, instanceId: 'lost', machine: { value: 'no such state' } }
  const cut = { instanceId: 'cut', intentId: 'order.track' }
  const messages = [
    ...(text['messages'] as object[]),
    { id: 'gone', role: 'flow', instanceId: 'gone' },
  ]
  texts.set(
    'intentflow',
    JSON.stringify({ ...text, messages, records: [gone, track, lost, cut, order] }),
  )
  const { client, errors, feed } = createShopClient({ storage })
  expect(client.getState().flows.map(({ intentId }) => intentId)).toEqual([
    'order.track',
    'order.place',
  ])
  expect(feed()).toEqual(['> hi', 'Hello!', '[order.track viewing]'])
  expect(client.getState().errors).toEqual({})
  expect(new Set(errors.map(({ info }) => `${info.operation} ${info.instanceId}`))).toEqual(
    new Set(['load gone', 'load lost', 'load cut']),
  )
})

const versionOf = (version: string | undefined) =>
  machineFlow('seat.hold', { idle: {} }, { version })

describe.each<Answers>(['at once', 'with a promise'])(
  'a Flow of another version, from a storage that answers %s',
  (answers) => {
    async function reopen(before: string | undefined, now: string | undefined) {
      const { storage } = memory(answers)
      const first = createShopClient({ storage, extraFlows: [versionOf(before)] })
      await settled()
      const { instanceId } = await first.open('seat.hold')
      await first.open('order.track', { orderId: '7' })
      await settled()
      const second = createShopClient({ firstId: 100, storage, extraFlows: [versionOf(now)] })
      await settled()
      return { ...second, instanceId }
    }

    test.each<[string | undefined, string | undefined]>([
      ['1', '2'],
      [undefined, '1'],
    ])('is dropped and reported: %s before, %s now', async (before, now) => {
      const { feed, client, errors, instanceId } = await reopen(before, now)
      expect(feed()).toEqual(['[order.track viewing]'])
      expect(client.getState().errors).toEqual({})
      expect(errors).toMatchObject([
        { info: { operation: 'load', intentId: 'seat.hold', instanceId } },
      ])
    })

    test.each<[string | undefined, string | undefined]>([
      ['2', '2'],
      // A definition without a version takes every record
      ['1', undefined],
      [undefined, undefined],
    ])('is there when that is no reason to drop it: %s before, %s now', async (before, now) => {
      const { feed, errors } = await reopen(before, now)
      expect(feed()).toEqual(['[seat.hold idle]', '[order.track viewing]'])
      expect(errors).toEqual([])
    })
  },
)

describe('what is kept', () => {
  test('is one text, written after each change, and the last state wins', async () => {
    const answers: (() => void)[] = []
    const { texts, storage } = memory()
    const { client, open } = createShopClient({
      storage: {
        ...storage,
        setItem: (key, text) =>
          new Promise((resolve) => {
            answers.push(() => {
              texts.set(key, text)
              resolve()
            })
          }),
      },
      storageKey: 'intentflow-ada',
    })
    const { instanceId } = await open('order.place')
    await settled()
    // The first one is still being written
    await client.send(instanceId, { type: 'SET_SIZE', size: 'small' })
    await client.send(instanceId, { type: 'SET_SIZE', size: 'large' })
    await settled()
    expect(answers).toHaveLength(1)
    answers[0]!()
    await settled()
    expect(answers).toHaveLength(2)
    answers[1]!()
    await settled()
    expect(answers).toHaveLength(2)
    expect([...texts.keys()]).toEqual(['intentflow-ada'])
    const { v, records } = JSON.parse(texts.get('intentflow-ada')!)
    expect(v).toBe(1)
    expect(records).toEqual(client.getRecords())
  })

  test('is not written again when what changed is not kept', async () => {
    const { storage, written } = memory()
    const { client, open, lastError } = createShopClient({ storage })
    await open('order.place')
    await settled()
    const { length } = written
    await client.invoke('no.such')
    await settled()
    expect(lastError()?.code).toBe('FLOW_NOT_FOUND')
    expect(written).toHaveLength(length)
  })

  test('goes when nothing is left', async () => {
    const { storage, texts, written } = memory()
    const { client, open } = createShopClient({ storage })
    await settled()
    expect(written).toEqual([])
    const { instanceId } = await open('order.place')
    await settled()
    expect(texts.size).toBe(1)
    await client.dismiss(instanceId)
    await settled()
    expect(texts.size).toBe(0)
  })

  test('has no error in it, and no answer that was being written', async () => {
    const { storage } = memory()
    const { promise } = openAnswer()
    const first = createShopClient({
      storage,
      agent: {
        async run({ write, runTool }) {
          write('One mo')
          await runTool('search', {}, () => promise)
        },
      },
    })
    await first.client.invoke('no.such')
    void first.client.prompt('hello')
    await settled()
    const second = createShopClient({ firstId: 100, storage })
    expect(second.feed()).toEqual(['> hello', 'One mo'])
    expect(second.client.getState()).toMatchObject({
      status: 'idle',
      isAnswering: false,
      errors: {},
      toolCalls: [{ name: 'search', status: 'failed' }],
    })
  })

  test('comes before the records of the options, and is not there twice', async () => {
    const { storage } = await leftBy()
    const other = createShopClient({ generateId: () => 'other' })
    await other.open('order.track', { orderId: '9' })
    const stored = createShopClient({ storage }).client.getRecords()
    const { client } = createShopClient({
      storage,
      records: [
        { ...stored[0]!, props: { orderId: 'old', status: 'old' } },
        ...other.client.getRecords(),
      ],
    })
    expect(client.getState().flows.map(({ props }) => props['orderId'])).toEqual([
      '7',
      undefined,
      '9',
    ])
  })
})

test('a parent whose child was not kept opens it again', async () => {
  const { storage, texts } = memory()
  const extraFlows = [
    machineFlow('seat.hold', { asking: waitsFor('seat.pick', 'idle'), idle: {} }),
    machineFlow('seat.pick', picking),
  ]
  const first = createShopClient({ storage, extraFlows })
  await first.open('seat.hold')
  await settled()
  const text = JSON.parse(texts.get('intentflow')!)
  texts.set('intentflow', JSON.stringify({ ...text, records: [text.records[0]] }))
  const second = createShopClient({ firstId: 100, storage, extraFlows })
  expect(second.client.getState().status).toBe('running')
  await vi.waitFor(() =>
    expect(second.feed()).toEqual(['[seat.hold asking]', '[seat.pick picking]']),
  )
  expect(second.client.getState().status).toBe('idle')
})

test('a Flow that was changed while its handler worked has that after a reload too', async () => {
  const { storage } = memory()
  const { registration } = counterRegistration()
  const first = createShopClient({ storage, extraFlows: [registration] })
  const { instanceId } = await first.open('counter.run')
  void first.client.send(instanceId, 'SAVE')
  await first.client.send(instanceId, 'TICK')
  await settled()
  const { flow } = createShopClient({ storage, extraFlows: [registration] })
  expect(flow('counter.run').context).toEqual({ ticks: 1 })
})
