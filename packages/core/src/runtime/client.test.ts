import { describe, expect, test, vi } from 'vitest'
import { FlowError } from '../index.ts'
import {
  createFlowClient,
  createRunner,
  keywordMatcher,
  type AgentTurn,
  type FlowClientOptions,
  type FlowClientState,
} from '../runtime.ts'
import { createShopClient, scriptedAgent, scriptedMatcher } from './testing/client.ts'
import { openAnswer, settled } from './testing/engine.ts'
import { findsNothing, machineFlow, picking, waitsFor } from './testing/machines.ts'
import {
  browseMenuFlow,
  counterRegistration,
  createShopRegistry,
  customer,
  placeOrderFlow,
} from './testing/registry.ts'

const echo = { run: async ({ text, write }: AgentTurn) => write(`About ${text}`) }

describe('createFlowClient', () => {
  const { registry } = createShopRegistry()
  const runner = createRunner({ registry })

  test('agent and matcher together are refused', () => {
    expect(() => createFlowClient({ registry, agent: echo, matcher: keywordMatcher() })).toThrow(
      'A Flow client takes a matcher or an agent, not both',
    )
  })

  test('definitions without a runner are refused', () => {
    expect(() => createFlowClient({ registry: [placeOrderFlow] })).toThrow('need a runner')
    expect(() => createFlowClient({ registry: [placeOrderFlow], runner })).not.toThrow()
  })

  test('definitions with a matcher are refused, because the intents are not there', () => {
    expect(() =>
      createFlowClient({ registry: [placeOrderFlow], runner, matcher: keywordMatcher() }),
    ).toThrow('A matcher needs the intents')
  })

  test.each<[string, Partial<Record<keyof FlowClientOptions, unknown>>]>([
    ['minimumConfidence', { minimumConfidence: 2 }],
    ['ambiguityMargin', { ambiguityMargin: -0.1 }],
    ['whenUnmatched', { whenUnmatched: 'asks' }],
    ['consequentialEvents', { consequentialEvents: 'sometimes' }],
    ['handlerTimeoutMs', { handlerTimeoutMs: 0 }],
    ['agentTimeoutMs', { agentTimeoutMs: 2 ** 31 }],
    ['maximumToolCalls', { maximumToolCalls: 0 }],
    ['maximumToolCalls', { maximumToolCalls: 1.5 }],
    ['maximumPromptLength', { maximumPromptLength: Number.NaN }],
  ])('a wrong %s is a RangeError that names it', (name, options) => {
    const create = () => createFlowClient({ registry, ...options } as FlowClientOptions)
    expect(create).toThrow(RangeError)
    expect(create).toThrow(name)
  })

  test('takes the ends of the ranges', () => {
    expect(() =>
      createFlowClient({
        registry,
        minimumConfidence: 0,
        ambiguityMargin: 1,
        handlerTimeoutMs: Infinity,
        agentTimeoutMs: Infinity,
        maximumToolCalls: Infinity,
        maximumPromptLength: 1,
      }),
    ).not.toThrow()
  })

  test('starts with the records it is given', async () => {
    const first = createShopClient()
    await first.open('order.place')
    const [record] = first.client.getRecords()
    const { client, flow, feed } = createShopClient({ records: first.client.getRecords() })
    expect(client.getState().flows).toEqual(first.client.getState().flows)
    expect(feed()).toEqual([])
    expect(client.getRecords()).toEqual([record])
    await client.send(record!.instanceId, 'CONFIRM')
    expect(flow('order.place').state).toBe('confirmed')
  })
})

describe('the state', () => {
  test('begins empty, and is the same object until something changes', async () => {
    const { client, open } = createShopClient()
    const empty: FlowClientState = {
      flows: [],
      messages: [],
      toolCalls: [],
      status: 'idle',
      isAnswering: false,
      errors: {},
      pending: {},
    }
    const first = client.getState()
    expect(first).toEqual(empty)
    expect(client.getState()).toBe(first)
    const { instanceId } = await open('order.track', { orderId: '7' })
    const second = client.getState()
    expect(second).not.toBe(first)
    // Refused without a word, so there is nothing new
    expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
    expect(client.getState()).toBe(second)
    await client.prompt('  ')
    await client.stop()
    expect(client.getState()).toBe(second)
  })

  test('keeps the parts that did not change', async () => {
    const { client, open, send } = createShopClient()
    await open('order.track', { orderId: '7' })
    const { instanceId } = await open('order.place')
    const before = client.getState()
    await send(instanceId, { type: 'SET_SIZE', size: 'large' })
    const after = client.getState()
    expect(after.messages).toBe(before.messages)
    expect(after.pending).toBe(before.pending)
    expect(after.flows[0]).toBe(before.flows[0])
    expect(after.flows[1]).not.toBe(before.flows[1])
  })

  test('is running while a hydrator or a handler is at work', async () => {
    const { registration, work } = counterRegistration()
    const { client, open, send, shop } = createShopClient({ extraFlows: [registration] })
    const { promise, answer } = openAnswer()
    shop.readMenu = () => promise
    const invoked = client.invoke('menu.browse')
    expect(client.getState()).toMatchObject({ status: 'running', isAnswering: false })
    answer({ drinks: [] })
    await invoked
    expect(client.getState().status).toBe('idle')

    const { instanceId } = await open('counter.run')
    const saving = send(instanceId, 'SAVE')
    const again = send(instanceId, 'SAVE')
    expect(client.getState()).toMatchObject({
      status: 'running',
      pending: { [instanceId]: ['SAVE', 'SAVE'] },
    })
    // One that only changes the screen is applied when send returns
    void send(instanceId, 'TICK')
    expect(client.getState().flows.at(-1)?.context).toEqual({ ticks: 1 })
    work.finish()
    await saving
    expect(client.getState().pending).toEqual({ [instanceId]: ['SAVE'] })
    work.finish()
    await again
    expect(client.getState()).toMatchObject({ status: 'idle', pending: {} })
  })

  test('is running while a prompt is answered or waits', async () => {
    const { client } = createShopClient({ agent: echo })
    const seen: [string, boolean][] = []
    client.subscribe(() => {
      const { status, isAnswering } = client.getState()
      seen.push([status, isAnswering])
    })
    await Promise.all([client.prompt('one'), client.prompt('two')])
    expect(seen.pop()).toEqual(['idle', false])
    expect(new Set(seen.map(String))).toEqual(new Set(['running,true']))
  })
})

describe('a subscriber', () => {
  test('is called once for each change, and not when nothing changed', async () => {
    const { client, open, send } = createShopClient()
    const { instanceId } = await open('order.place')
    const listener = vi.fn<() => void>()
    client.subscribe(listener)
    await send(instanceId, { type: 'SET_SIZE', size: 'large' })
    expect(listener).toHaveBeenCalledTimes(1)
    await send(instanceId, 'RETRY')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('that throws disturbs neither the client nor the others', async () => {
    const report = vi.fn<(error: unknown) => void>()
    vi.stubGlobal('reportError', report)
    const { client, open } = createShopClient()
    const other = vi.fn<() => void>()
    client.subscribe(() => {
      throw new Error('broken screen')
    })
    client.subscribe(other)
    await open('order.track', { orderId: '7' })
    expect(other).toHaveBeenCalled()
    expect(report).toHaveBeenCalledWith(new Error('broken screen'))
    vi.unstubAllGlobals()
  })

  test('may listen twice, and leave while it is called', async () => {
    const { client, open } = createShopClient()
    const listener = vi.fn<() => void>()
    const leave = [client.subscribe(listener), client.subscribe(listener)]
    const once = client.subscribe(() => once())
    leave[0]!()
    await open('order.track', { orderId: '7' })
    expect(listener).toHaveBeenCalled()
    listener.mockClear()
    leave[1]!()
    await open('order.track', { orderId: '8' })
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('send', () => {
  test('is true when the Flow took the event, and its handler did not fail', async () => {
    const { client, open, shop } = createShopClient()
    const { instanceId } = await open('order.place')
    expect(await client.send(instanceId, 'CONFIRM')).toBe(true)
    expect(shop.placed).toEqual([{ paymentId: 'visa', idempotencyKey: `${instanceId}:CONFIRM:0` }])
  })

  test('is false without a word when the Flow is gone or does not take it now', async () => {
    const { client, open, errors } = createShopClient()
    const { instanceId } = await open('order.place')
    expect(await client.send(instanceId, 'RETRY')).toBe(false)
    expect(await client.send('nowhere', 'CONFIRM')).toBe(false)
    expect(client.getState().errors).toEqual({})
    expect(errors).toEqual([])
  })

  test.each(['SUCCESS', 'TYPO', 'done.selected'])(
    'tells the application when a component sends %s, which is no event of the user',
    async (type) => {
      const { client, open, errors } = createShopClient()
      const { instanceId } = await open('order.place')
      expect(await client.send(instanceId, { type, orderId: 'free' })).toBe(false)
      expect(client.getState().errors).toEqual({})
      expect(errors).toMatchObject([
        {
          error: {
            code: 'INVALID_EVENT',
            cause: new Error(`Flow "order.place" has no event "${type}" for the user`),
          },
          info: { operation: 'send', intentId: 'order.place', instanceId },
        },
      ])
    },
  )

  test('shows at the Flow what is wrong with a payload', async () => {
    const { client, open } = createShopClient()
    const { instanceId } = await open('order.place')
    expect(await client.send(instanceId, { type: 'SET_SIZE', size: 'huge' })).toBe(false)
    expect(client.getState().errors).toMatchObject({
      [instanceId]: { code: 'INVALID_PAYLOAD', details: { issues: [{ path: 'size' }] } },
    })
  })

  test('shows at the Flow why a handler failed, until its next event', async () => {
    const { client, open, shop, errors, flow } = createShopClient()
    const { instanceId } = await open('order.place')
    shop.confirm = () => {
      throw new Error('card 4000 declined')
    }
    expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
    expect(flow('order.place').state).toBe('review')
    expect(client.getState().errors).toEqual({
      [instanceId]: {
        code: 'MUTATION_FAILED',
        message: 'Something went wrong. Please try again.',
        category: 'external',
        recoverable: true,
        instanceId,
      },
    })
    expect(errors).toHaveLength(1)
    // What the user does elsewhere has nothing to do with it
    await open('order.track', { orderId: '7' })
    expect(Object.keys(client.getState().errors)).toEqual([instanceId])
    await client.send(instanceId, { type: 'SET_SIZE', size: 'large' })
    expect(client.getState().errors).toEqual({})
  })

  test.each([
    'INVALID_TRANSITION',
    'INVALID_EVENT',
    'STATE_CONFLICT',
    'INSTANCE_NOT_FOUND',
  ] as const)(
    'shows what a handler says with %s, although the engine refuses with that code too',
    async (code) => {
      const { client, open, shop, errors } = createShopClient()
      const { instanceId } = await open('order.place')
      shop.confirm = () => {
        throw new FlowError(code, 'This order was placed on another device.')
      }
      expect(await client.send(instanceId, 'CONFIRM')).toBe(false)
      expect(client.getState().errors).toMatchObject({
        [instanceId]: { code, message: 'This order was placed on another device.' },
      })
      expect(errors.map(({ error }) => String(error.cause))).not.toContainEqual(
        expect.stringContaining('has no event'),
      )
    },
  )

  test('is false for what waited behind a failed one, whose error stays', async () => {
    const { registration, work } = counterRegistration()
    const { client, open } = createShopClient({ extraFlows: [registration] })
    const { instanceId } = await open('counter.run')
    const both = [client.send(instanceId, 'SAVE'), client.send(instanceId, 'SAVE')]
    work.fail(new FlowError('MUTATION_FAILED', 'Not saved.'))
    expect(await Promise.all(both)).toEqual([false, false])
    expect(work.calls).toHaveLength(1)
    expect(client.getState().errors).toMatchObject({ [instanceId]: { message: 'Not saved.' } })
  })

  test('shows at the parent why a child could not open, although that goes on', async () => {
    const { client, open, flow, errors } = createShopClient({
      extraFlows: [
        machineFlow('box.make', {
          idle: { on: { PICK: 'asking' } },
          asking: waitsFor('gift.choose', 'idle'),
        }),
        machineFlow('gift.choose', picking, { hydrate: findsNothing }),
      ],
    })
    const { instanceId } = await open('box.make')
    await client.send(instanceId, 'PICK')
    expect(flow('box.make').state).toBe('idle')
    expect(client.getState().errors).toMatchObject({ [instanceId]: { code: 'HYDRATION_FAILED' } })
    expect(errors).toHaveLength(1)
  })

  test('two presses at once place one order', async () => {
    const { client, open, shop } = createShopClient()
    const { instanceId } = await open('order.place')
    const both = [client.send(instanceId, 'CONFIRM'), client.send(instanceId, 'CONFIRM')]
    expect(await Promise.all(both)).toEqual([true, false])
    expect(shop.placed).toHaveLength(1)
    expect(client.getState().errors).toEqual({})
  })
})

describe('invoke and dismiss', () => {
  test('open and close a Flow', async () => {
    const { client, open } = createShopClient()
    const { instanceId } = await open('menu.browse', undefined, { displayMode: 'sheet' })
    expect(client.getState().flows).toMatchObject([{ instanceId, displayMode: 'sheet' }])
    await client.dismiss(instanceId, 'timeout')
    expect(client.getState().flows).toEqual([])
    // Nothing is left to close, which is what the user wanted
    await client.dismiss(instanceId)
    expect(client.getState().errors).toEqual({})
  })

  test.each<[string, object, string]>([
    ['no.such', {}, 'FLOW_NOT_FOUND'],
    ['order.track', {}, 'INVALID_ENTITIES'],
  ])('%s with %o ends in an error, until the user goes on', async (intentId, entities, code) => {
    const { client, lastError, open } = createShopClient()
    await client.invoke(intentId, entities)
    expect(lastError()?.code).toBe(code)
    await open('menu.browse')
    expect(lastError()).toBeUndefined()
  })

  test('a Flow that needs another role is refused, and the application can offer a sign-in', async () => {
    const { client, lastError } = createShopClient({ session: {} })
    await client.invoke('order.place')
    expect(lastError()).toMatchObject({
      code: 'AUTH_REQUIRED',
      message: 'Please sign in to continue.',
    })
  })

  test('one that may not close yet says so', async () => {
    const { client, open } = createShopClient()
    const { instanceId } = await open('order.rush')
    await client.dismiss(instanceId)
    expect(client.getState()).toMatchObject({
      flows: [{ instanceId }],
      errors: { [instanceId]: { message: 'This cannot be closed before it is finished.' } },
    })
  })

  test('what cannot run at all lands in the state as well', async () => {
    const { client, lastError } = createShopClient({
      generateId: () => {
        throw new Error('no randomness')
      },
    })
    await expect(client.invoke('menu.browse')).resolves.toBeUndefined()
    expect(lastError()?.code).toBe('INTERNAL_ERROR')
  })
})

describe('a prompt', () => {
  test('without an agent and a matcher a prompt ends in an error', async () => {
    const { client, feed, errors } = createShopClient()
    await client.prompt('hello')
    expect(feed()).toEqual(['> hello'])
    expect(client.getState()).toMatchObject({
      status: 'idle',
      errors: {
        '': { code: 'SERVICE_UNAVAILABLE', message: 'Nothing here can answer a message.' },
      },
    })
    expect(errors).toEqual([])
  })

  test('that cannot get an id ends in an error, not in a rejection', async () => {
    const { client, lastError, errors } = createShopClient({
      generateId: () => {
        throw new Error('no randomness')
      },
    })
    await expect(client.prompt('hello')).resolves.toBeUndefined()
    expect(lastError()?.code).toBe('INTERNAL_ERROR')
    expect(errors).toMatchObject([{ info: { operation: 'prompt' } }])
    expect(client.getState()).toMatchObject({ messages: [], status: 'idle', isAnswering: false })
  })

  test('that is too long is refused before anything else, and not put into the feed', async () => {
    const { client, feed, texts, lastError } = createShopClient({ agent: echo })
    await client.prompt('a'.repeat(4001))
    expect(feed()).toEqual([])
    expect(lastError()).toMatchObject({
      code: 'INVALID_MESSAGE',
      message: 'Please write a shorter message, of at most 4000 characters.',
    })
    // What is around it does not count
    await client.prompt(` ${'a'.repeat(4000)} `)
    expect(texts()).toHaveLength(1)
    expect(lastError()).toBeUndefined()

    const short = createShopClient({ agent: echo, maximumPromptLength: 10 })
    await short.client.prompt('show me the menu')
    expect(short.lastError()?.message).toBe(
      'Please write a shorter message, of at most 10 characters.',
    )
  })

  test('gives an agent that has the definitions alone no tools, but how the Flows stand', async () => {
    const { registry, shop } = createShopRegistry()
    const turns: AgentTurn[] = []
    const { client, open, texts } = createShopClient({
      registry: [placeOrderFlow, browseMenuFlow],
      runner: createRunner({ registry, session: customer }),
      agent: {
        async run(turn) {
          turns.push(turn)
          turn.write('Please confirm it.')
        },
      },
    })
    const { instanceId } = await open('order.place')
    await client.prompt('confirm')
    expect(turns[0]?.tools).toEqual([])
    expect(turns[0]?.flows).toMatchObject([{ title: 'Place Order', status: 'open' }])
    expect(turns[0]?.flows[0]?.events?.every(({ onlyUser }) => onlyUser)).toBe(true)
    expect(texts()).toEqual(['Please confirm it.'])

    // Of the menu that has ended it hears nothing while the order takes the choice
    await client.send(instanceId, 'ADD_ITEM')
    const answer = openAnswer()
    shop.addDrink = () => answer.promise
    const { instanceId: menuId } = client.getState().flows[1]!
    const chosen = client.send(menuId, { type: 'SELECT', drinkId: 'latte' })
    await settled()
    expect(client.getState().flows).toHaveLength(2)
    await client.prompt('confirm')
    expect(turns[1]?.flows.map(({ title }) => title)).toEqual(['Place Order'])
    answer.answer(undefined)
    await chosen
  })

  test('each has its answer below it, and hears what was said before', async () => {
    const histories: string[][] = []
    const { client, feed } = createShopClient({
      agent: {
        async run({ text, messages, write }) {
          histories.push(messages.map(({ role, content }) => `${role}: ${content}`))
          await settled()
          write(`About ${text}`)
        },
      },
    })
    await Promise.all([client.prompt('one'), client.prompt('two')])
    expect(feed()).toEqual(['> one', 'About one', '> two', 'About two'])
    // Not what the user wrote after it
    expect(histories).toEqual([[], ['user: one', 'assistant: About one']])
  })

  test('are answered one at a time', async () => {
    let running = 0
    let most = 0
    const { client } = createShopClient({
      agent: {
        async run({ write }) {
          running += 1
          most = Math.max(most, running)
          await settled()
          write('Done.')
          running -= 1
        },
      },
    })
    await Promise.all(['one', 'two', 'three'].map((text) => client.prompt(text)))
    expect(most).toBe(1)
  })

  test('a press does not wait for its answer, and the agent sees what it did', async () => {
    let size: unknown
    const { promise, answer } = openAnswer()
    const { agent, verify } = scriptedAgent(async (call, { flows, write }) => {
      await promise
      const { instanceId } = flows[0]!
      const { flow } = await call('send_event', {
        instanceId,
        event: 'SELECT_PAYMENT',
        payload: { id: 'cash' },
      })
      ;({ size } = (flow!.data as { context: Record<string, unknown> }).context)
      write('Cash it is.')
    })
    const { client, open } = createShopClient({ agent })
    const { instanceId } = await open('order.place')
    const prompted = client.prompt('pay cash')
    await settled()
    expect(await client.send(instanceId, { type: 'SET_SIZE', size: 'large' })).toBe(true)
    expect(client.getState().isAnswering).toBe(true)
    answer(undefined)
    await prompted
    verify()
    expect(size).toBe('large')
  })
})

const asking = () => scriptedMatcher({ type: 'clarify', clarify: { message: 'Which one?' } })

describe('a question', () => {
  test.each<[string, (shop: ReturnType<typeof createShopClient>, id: string) => unknown]>([
    ['writes', ({ client }) => void client.prompt('the first')],
    ['opens a Flow', ({ client }) => client.invoke('menu.browse')],
    ['presses something', ({ client }, id) => client.send(id, 'REFRESH')],
    ['closes a Flow', ({ client }, id) => client.dismiss(id)],
  ])('stays until the user %s, and its words stay after that', async (_, act) => {
    const shop = createShopClient({ matcher: asking().matcher })
    const { instanceId } = await shop.open('order.track', { orderId: '7' })
    await shop.client.prompt('coffee')
    expect(shop.client.getState().clarification).toEqual({ message: 'Which one?' })
    await act(shop, instanceId)
    expect(shop.client.getState().clarification).toBeUndefined()
    expect(shop.feed()).toContain('Which one?')
  })

  test('is offered again when the answer to it could not open its Flow', async () => {
    const { client, shop, feed, lastError } = createShopClient({ matcher: asking().matcher })
    await client.prompt('coffee')
    shop.readMenu = () => {
      throw new FlowError('SERVICE_UNAVAILABLE', 'The shop cannot be reached.')
    }
    const opening = client.invoke('menu.browse')
    expect(client.getState().clarification).toBeUndefined()
    await opening
    expect(client.getState().clarification).toEqual({ message: 'Which one?' })
    expect(lastError()?.message).toBe('The shop cannot be reached.')
    expect(feed()).toEqual(['> coffee', 'Which one?'])

    shop.readMenu = undefined
    await client.invoke('menu.browse')
    expect(client.getState().clarification).toBeUndefined()
    expect(lastError()).toBeUndefined()
  })

  test('stays away when pressing again cannot help, or the user went on meanwhile', async () => {
    const { client, shop } = createShopClient({
      matcher: scriptedMatcher(
        { type: 'clarify', clarify: { message: 'Which one?' } },
        { type: 'clarify', clarify: { message: 'Which one?' } },
        { type: 'reply', text: 'Fine.' },
      ).matcher,
    })
    await client.prompt('coffee')
    await client.invoke('no.such')
    expect(client.getState().clarification).toBeUndefined()

    await client.prompt('coffee')
    const { promise, answer } = openAnswer()
    shop.readMenu = async () => {
      await promise
      throw new FlowError('SERVICE_UNAVAILABLE', 'The shop cannot be reached.')
    }
    const opening = client.invoke('menu.browse')
    await client.prompt('forget it')
    answer(undefined)
    await opening
    expect(client.getState().clarification).toBeUndefined()
  })

  test('that the user has already moved on from is not asked', async () => {
    const { client, feed } = createShopClient({
      matcher: scriptedMatcher(
        { type: 'clarify', clarify: { message: 'Which one?' } },
        { type: 'reply', text: 'Fine.' },
      ).matcher,
    })
    await Promise.all([client.prompt('coffee'), client.prompt('forget it')])
    expect(client.getState().clarification).toBeUndefined()
    expect(feed()).toEqual(['> coffee', 'Which one?', '> forget it', 'Fine.'])
  })

  test('is still asked when the user only pressed something while it was on its way', async () => {
    const { promise, answer } = openAnswer()
    const { client, open } = createShopClient({
      matcher: scriptedMatcher(async () => {
        await promise
        return { type: 'clarify', clarify: { message: 'Which one?' } }
      }).matcher,
    })
    const { instanceId } = await open('order.track', { orderId: '7' })
    const prompted = client.prompt('coffee')
    await client.send(instanceId, 'REFRESH')
    answer(undefined)
    await prompted
    expect(client.getState().clarification).toEqual({ message: 'Which one?' })
  })
})

/** An agent that has said something and goes on until the test ends it */
function talking() {
  const { promise, answer } = openAnswer()
  const signals: AbortSignal[] = []
  const agent = {
    async run({ text, write, signal }: AgentTurn) {
      signals.push(signal)
      write(`About ${text}`)
      if (text === 'one') await promise
      write(', and more')
    },
  }
  return { ...createShopClient({ agent }), signals, finish: () => answer(undefined) }
}

describe('stopping an answer', () => {
  test('keeps what was said, and nothing comes after it', async () => {
    const { client, feed, signals, finish, errors } = talking()
    const prompted = client.prompt('one')
    await settled()
    const stopped = client.stop()
    expect(client.getState()).toMatchObject({ status: 'idle', isAnswering: false })
    await Promise.all([prompted, stopped])
    expect(signals[0]?.aborted).toBe(true)
    finish()
    await settled()
    expect(feed()).toEqual(['> one', 'About one'])
    expect(client.getState().errors).toEqual({})
    expect(errors).toEqual([])
  })

  test('gives the next prompt its turn', async () => {
    const { client, feed, signals } = talking()
    const first = client.prompt('one')
    const second = client.prompt('two')
    await settled()
    await client.stop()
    await Promise.all([first, second])
    expect(feed()).toEqual(['> one', 'About one', '> two', 'About two, and more'])
    expect(signals[1]?.aborted).toBe(false)
  })

  test('does not ask the agent about a prompt that is stopped before its turn', async () => {
    const { client, feed, signals, finish } = talking()
    const answered = ['one', 'two', 'three'].map((text) => client.prompt(text))
    await settled()
    // The first is over with that, so the second one is the oldest
    const stopped = [client.stop(), client.stop()]
    await Promise.all([...stopped, ...answered])
    finish()
    expect(signals).toHaveLength(2)
    expect(feed()).toEqual(['> one', 'About one', '> two', '> three', 'About three, and more'])
    expect(client.getState()).toMatchObject({ status: 'idle', isAnswering: false })
  })

  test('waits for an order that is being placed, and shows it', async () => {
    const { promise, answer } = openAnswer()
    const { agent } = scriptedAgent(async (call, { flows }) => {
      await call('send_event', { instanceId: flows[0]!.instanceId, event: 'CONFIRM' })
      await call('menu_browse')
    })
    const { client, open, shop, flow, errors, find } = createShopClient({ agent })
    shop.confirm = () => promise
    await open('order.place')
    const prompted = client.prompt('confirm it')
    await settled()
    let hasStopped = false
    const stopped = client.stop().then(() => {
      hasStopped = true
    })
    await prompted
    await settled()
    // The answer is over, but the order is not
    expect(hasStopped).toBe(false)
    expect(client.getState()).toMatchObject({ status: 'running', isAnswering: false })
    answer({ event: { type: 'SUCCESS', orderId: 'order-9' } })
    await stopped
    expect(flow('order.place').state).toBe('confirmed')
    expect(find('menu.browse')).toBeUndefined()
    expect(client.getState()).toMatchObject({
      status: 'idle',
      errors: {},
      toolCalls: [{ name: 'send_event', status: 'done' }],
    })
    expect(errors).toEqual([])
  })

  test.each(['send_event', 'dismiss_flow'])(
    'does not start a %s that waits behind a press',
    async (name) => {
      const { registration, work } = counterRegistration()
      let counter = ''
      const { agent } = scriptedAgent((call) =>
        call(name, { instanceId: counter, ...(name === 'send_event' && { event: 'SAVE' }) }),
      )
      const { client, open, send, results, find } = createShopClient({
        agent,
        extraFlows: [registration],
      })
      counter = (await open('counter.run')).instanceId
      const saving = send(counter, 'SAVE')
      const prompted = client.prompt('save it, then close it')
      await settled()
      const stopped = client.stop()
      work.finish()
      await Promise.all([saving, prompted, stopped])
      expect(results()).toMatchObject([{ error: { code: 'SERVICE_UNAVAILABLE' } }])
      expect(work.calls).toHaveLength(1)
      expect(find('counter.run')).toBeDefined()
      expect(client.getState().errors).toEqual({})
    },
  )

  test('leaves what the user pressed beside it alone', async () => {
    const { client, open, shop, flow, signals, finish } = talking()
    const { promise, answer } = openAnswer()
    shop.confirm = () => promise
    const { instanceId } = await open('order.place')
    const prompted = client.prompt('one')
    const sent = client.send(instanceId, 'CONFIRM')
    await settled()
    await client.stop()
    await prompted
    finish()
    expect(signals[0]?.aborted).toBe(true)
    expect(shop.signals[0]?.aborted).toBe(false)
    answer({ event: { type: 'SUCCESS', orderId: 'order-9' } })
    expect(await sent).toBe(true)
    expect(flow('order.place').state).toBe('confirmed')
  })
})
