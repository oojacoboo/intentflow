import { describe, expect, test } from 'vitest'
import { FlowError, type FlowSnapshot } from '../index.ts'
import {
  createShopClient,
  scriptedAgent,
  type Call,
  type ShopClientOptions,
} from './testing/client.ts'
import { createShopEngine } from './testing/engine.ts'
import { machineFlow, picking, waitsFor } from './testing/machines.ts'
import { counterRegistration, cupRegistration } from './testing/registry.ts'
import { createFeed } from './feed.ts'

/** A shop with cups, whose agent does this for every message */
function cupsWith(run: (call: Call) => unknown, options: ShopClientOptions = {}) {
  const cup = cupRegistration()
  const { agent, verify } = scriptedAgent(async (call, turn) => {
    await run(call)
    turn.write('Done.')
  })
  const shop = createShopClient({
    ...options,
    agent,
    extraFlows: [cup.registration, ...(options.extraFlows ?? [])],
  })
  const prompt = async (text = 'hello') => {
    await shop.client.prompt(text)
    verify()
  }
  /** The ids of the entries of Flows */
  const places = () =>
    shop.client.getState().messages.flatMap(({ id, role }) => (role === 'flow' ? [id] : []))
  return { ...shop, prompt, places }
}

const addMilk = { event: 'ADD', payload: { what: 'milk' } }

describe('the place of a Flow', () => {
  test('words move the Flow to the end of the feed, a press does not', async () => {
    let instanceId = ''
    const { open, send, prompt, feed, client } = cupsWith((call) =>
      call('send_event', { instanceId, ...addMilk }),
    )
    ;({ instanceId } = await open('cup.fill'))
    await open('order.track', { orderId: '7' })
    await send(instanceId, { type: 'ADD', what: 'foam' })
    expect(feed()).toEqual(['[cup.fill filling]', '[order.track viewing]'])
    await prompt('milk')
    expect(feed()).toEqual(['[order.track viewing]', '> milk', '[cup.fill filling]', 'Done.'])
    expect(client.getState().flows.map(({ intentId }) => intentId)).toEqual([
      'order.track',
      'cup.fill',
    ])
    expect(client.getRecords().map(({ intentId }) => intentId)).toEqual(['order.track', 'cup.fill'])
  })

  test('it is the same instance, with a new entry', async () => {
    let instanceId = ''
    const { open, prompt, places, flow } = cupsWith((call) =>
      call('send_event', { instanceId, ...addMilk }),
    )
    ;({ instanceId } = await open('cup.fill'))
    expect(places()).toEqual([instanceId])
    await prompt()
    expect(places()).toEqual([`${instanceId}#2`])
    await prompt()
    expect(places()).toEqual([`${instanceId}#3`])
    expect(flow('cup.fill')).toMatchObject({
      instanceId,
      context: { added: ['milk', 'milk'] },
    })
  })

  test('one that stands at the end already keeps its entry', async () => {
    let instanceId = ''
    const { open, prompt, places } = cupsWith(async (call) => {
      await call('send_event', { instanceId, ...addMilk })
      await call('send_event', { instanceId, ...addMilk })
    })
    ;({ instanceId } = await open('cup.fill'))
    await prompt()
    expect(places()).toEqual([`${instanceId}#2`])
  })

  test('an event in a child moves the Flow at the top', async () => {
    let child = ''
    const { open, prompt, flow, feed, places } = cupsWith(
      (call) => call('send_event', { instanceId: child, event: 'NOTE' }),
      {
        extraFlows: [
          machineFlow('seat.hold', { asking: waitsFor('seat.pick', 'idle'), idle: {} }),
          noteFlow,
        ],
      },
    )
    const parent = await open('seat.hold')
    child = flow('seat.pick').instanceId
    await open('order.track', { orderId: '7' })
    await prompt()
    // The child goes along, and stays below it
    expect(feed()).toEqual([
      '[order.track viewing]',
      '> hello',
      '[seat.hold asking]',
      '[seat.pick picking]',
      'Done.',
    ])
    expect(places().slice(1)).toEqual([`${parent.instanceId}#2`, `${child}#2`])
  })

  test('an overlay does not move', async () => {
    let instanceId = ''
    const { open, prompt, feed } = cupsWith((call) =>
      call('send_event', { instanceId, event: 'SET_SIZE', payload: { size: 'large' } }),
    )
    ;({ instanceId } = await open('order.place'))
    await open('order.track', { orderId: '7' })
    await prompt()
    expect(feed()).toEqual(['[order.track viewing]', '> hello', 'Done.'])
  })

  test('a refused event moves nothing', async () => {
    let instanceId = ''
    const { open, prompt, feed, places } = cupsWith(async (call) => {
      await call('send_event', { instanceId, ...addMilk, unmatched: ['honey'] })
      await call('send_event', { instanceId, event: 'TAKE_BACK' })
      await call('send_event', { instanceId, event: 'ADD', payload: { what: 'honey' } })
    })
    ;({ instanceId } = await open('cup.fill'))
    await prompt()
    expect(feed()).toEqual(['[cup.fill filling]', '> hello', 'Done.'])
    expect(places()).toEqual([instanceId])
  })

  test('a Flow moves when its handler starts, and stays there when it fails', async () => {
    const { registration, work } = counterRegistration()
    let instanceId = ''
    const { open, prompt, feed, client } = cupsWith(
      async (call) => {
        const saving = call('send_event', { instanceId, event: 'SAVE' })
        await Promise.resolve()
        expect(feed()).toEqual(['> hello', '[counter.run counting]'])
        work.fail(new Error('no connection'))
        await saving
      },
      { extraFlows: [registration] },
    )
    ;({ instanceId } = await open('counter.run'))
    await prompt()
    expect(feed()).toEqual(['> hello', '[counter.run counting]', 'Done.'])
    expect(client.getState().errors).toMatchObject({ [instanceId]: { code: 'MUTATION_FAILED' } })
  })

  test('a new one stands before a prompt that still waits, and so does one that moves', async () => {
    let instanceId = ''
    let hasAnswered = false
    const { open, feed, client } = cupsWith(async (call) => {
      if (hasAnswered) return
      hasAnswered = true
      await call('send_event', { instanceId, ...addMilk })
      await call('order_track', { orderId: '7' })
    })
    ;({ instanceId } = await open('cup.fill'))
    const answered = [client.prompt('milk'), client.prompt('and then')]
    await answered[0]
    expect(feed().slice(0, 5)).toEqual([
      '> milk',
      '[cup.fill filling]',
      '[order.track viewing]',
      'Done.',
      '> and then',
    ])
    await Promise.all(answered)
  })

  test('is left when the Flow closes, and an overlay has none', async () => {
    const { open, client, feed } = cupsWith(() => {})
    const { instanceId } = await open('order.track', { orderId: '7' })
    await open('order.place')
    expect(feed()).toEqual(['[order.track viewing]'])
    await client.dismiss(instanceId)
    expect(feed()).toEqual([])
  })
})

/** A Flow that takes NOTE and stays as it is */
const noteFlow = machineFlow('seat.pick', {
  picking: { on: { ...picking['picking']!.on, NOTE: { actions: () => {} } } },
  picked: { type: 'final' },
})

describe('createFeed', () => {
  test('leaves out a message without text', () => {
    const feed = createFeed()
    feed.write('one', '')
    expect(feed.getContent().messages).toEqual([])
  })

  test('replaces what it changes, and keeps the rest', () => {
    const feed = createFeed()
    feed.write('one', 'Hello')
    feed.write('two', 'And ')
    const before = feed.getContent().messages
    feed.write('two', 'more')
    const after = feed.getContent().messages
    expect(after).not.toBe(before)
    expect(after[0]).toBe(before[0])
    expect(after).toMatchObject([{ text: 'Hello' }, { text: 'And more' }])
  })

  test('has the ends of calls, and those that an answer left open have failed', () => {
    const feed = createFeed()
    const search = { name: 'search', input: {}, messageId: 'one' }
    for (const id of ['a', 'b', 'c']) feed.startCall({ id, ...search })
    feed.endCall('a', ['oat'])
    feed.endCall('b', { error: { code: 'MUTATION_FAILED' } })
    feed.endCalls('another')
    expect(feed.getContent().toolCalls.map(({ status }) => status)).toEqual([
      'done',
      'failed',
      'running',
    ])
    feed.endCalls('one')
    expect(feed.getContent().toolCalls[2]).toEqual({ id: 'c', ...search, status: 'failed' })
  })

  test('shows an error at its Flow while that is there, and else for the whole', async () => {
    const { engine, open } = createShopEngine()
    const { instanceId } = await open('order.place')
    const feed = createFeed()
    const live: FlowSnapshot[] = engine.getSnapshots()
    feed.follow(live)
    const failure = new FlowError('MUTATION_FAILED', 'Declined.')
    feed.fail(failure, instanceId)
    expect(Object.keys(feed.getContent().errors)).toEqual([instanceId])
    feed.follow([])
    expect(feed.getContent().errors).toEqual({})
    feed.fail(failure, instanceId)
    expect(feed.getContent().errors).toEqual({ '': failure.toPayload() })
    feed.beginAct()
    expect(feed.getContent().errors).toEqual({})
  })
})
