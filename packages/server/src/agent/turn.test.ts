import { defineFlow, FlowError, type Session } from '@intentflow/core'
import { describe, expect, test, vi } from 'vitest'
import { assign, createMachine, enqueueActions } from 'xstate'
import * as z from 'zod'
import {
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  keywordMatcher,
  type AgentToolResult,
  type AgentTurn,
  type FlowAgent,
  type FlowOutput,
  type FlowRegistration,
  type FlowServerOptions,
  type PromptInput,
} from '../index.ts'
import {
  browseMenuFlow,
  collect,
  counterRegistration,
  createShopServer,
  customer,
  deferred,
  errorsIn,
  lastSnapshot,
  snapshotsIn,
  thread,
} from '../testing/fixtures.ts'
import { ownAgent } from './own-agent-example.test-d.ts'

const session = customer
const threadId = thread

type Call = (name: string, input?: unknown) => Promise<AgentToolResult>

/** A shop whose agent does what the test says */
function shopWith(
  run: (call: Call, turn: AgentTurn) => unknown,
  {
    agent,
    ...options
  }: { agent?: Partial<FlowAgent>; extraFlows?: FlowRegistration[] } & Partial<
    Omit<FlowServerOptions, 'agent'>
  > = {},
) {
  /** Checks that failed while the agent was at work, which would else be one more agent that failed */
  const failedChecks: unknown[] = []
  const server = createShopServer({
    ...options,
    agent: {
      ...agent,
      async run(turn) {
        const call: Call = async (name, input = {}) => {
          const tool = turn.tools.find((candidate) => candidate.name === name)
          if (!tool) throw new Error(`There is no tool ${name}`)
          return tool.execute(input)
        }
        try {
          await run(call, turn)
        } catch (thrown) {
          if ((thrown as Error).name === 'AssertionError') failedChecks.push(thrown)
          throw thrown
        }
      },
    },
  })
  const prompt = async (text = 'hello', more: Partial<PromptInput> = {}) => {
    const shownRevisions = server.shownRevisions()
    const input = { text, session, threadId, shownRevisions, ...more }
    const outputs = server.show(await collect(server.flows.prompt(input)))
    if (failedChecks.length > 0) throw failedChecks[0]
    return outputs
  }
  return { ...server, prompt }
}

const typesOf = (outputs: FlowOutput[]) =>
  outputs.map((output) => (output.type === 'step' ? `${output.name} ${output.phase}` : output.type))
const resultsIn = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'toolResult' ? [output.result] : []))
const textsIn = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'text' ? [output.text] : []))

describe('the tools of a turn', () => {
  test('open a Flow, act in it, and close it', async () => {
    const { prompt, flows } = shopWith(async (call) => {
      const opened = await call('order_place', { drink: 'latte', quantity: null })
      const { instanceId } = opened.flow!
      await call('send_event', { instanceId, event: 'SET_SIZE', payload: { size: 'large' } })
      await call('dismiss_flow', { instanceId })
    })
    const outputs = await prompt()
    const [opened, sized, closed] = resultsIn(outputs) as AgentToolResult[]
    expect(opened).toEqual({
      flow: {
        instanceId: expect.any(String),
        title: 'Place Order',
        tool: 'order_place',
        status: 'open',
        state: 'review',
        events: [
          {
            type: 'SELECT_PAYMENT',
            payload: expect.objectContaining({ required: ['id'] }),
          },
          { type: 'SET_SIZE', payload: expect.anything() },
          { type: 'ADD_ITEM', onlyUser: true },
          { type: 'CONFIRM', onlyUser: true },
          { type: 'CANCEL' },
        ],
        data: {
          props: expect.objectContaining({ quantity: 1 }),
          context: expect.objectContaining({ size: 'medium' }),
        },
      },
    })
    expect(sized).toMatchObject({ flow: { data: { context: { size: 'large' } } } })
    expect(closed).toEqual({
      flow: expect.objectContaining({ status: 'closed', instanceId: opened!.flow!.instanceId }),
    })
    expect(closed!.flow).not.toHaveProperty('data')
    const { status } = await flows.get({
      instanceId: opened!.flow!.instanceId,
      session,
      threadId,
    })
    expect(status).toBe('dismissed')
  })

  test('are one for each Flow the user may start, and those that act on them', async () => {
    let names: string[] = []
    const { flows } = shopWith((_, turn) => {
      names = turn.tools.map(({ name }) => name)
    })
    const ask = async (asking: Session) => {
      await collect(flows.prompt({ text: 'hello', session: asking, threadId }))
      return names
    }
    const always = ['send_event', 'dismiss_flow', 'ask_clarification']
    expect(await ask(session)).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
      'order_rush',
      ...always,
    ])
    expect(await ask({})).toEqual(['menu_browse', 'order_track', 'order_rush', ...always])
  })

  test('refuse input that a schema does not take, and accept the second try', async () => {
    const { prompt, errors } = shopWith(async (call) => {
      await call('order_track', {})
      const { flow } = await call('order_place', { drink: 'latte' })
      const { instanceId } = flow!
      await call('send_event', { instanceId, event: 'SET_SIZE', payload: { size: 'huge' } })
      await call('send_event', { instanceId, event: 'SET_SIZE', payload: { size: 'small' } })
      await call('order_place', 'not an object')
    })
    const outputs = await prompt()
    const [untracked, , huge, small] = resultsIn(outputs)
    expect(untracked).toEqual({
      error: {
        code: 'INVALID_ENTITIES',
        message: expect.any(String),
        issues: [expect.objectContaining({ path: 'orderId' })],
      },
    })
    expect(huge).toMatchObject({
      error: { code: 'INVALID_PAYLOAD', issues: [{ path: 'size' }] },
      flow: { state: 'review' },
    })
    expect(small).toMatchObject({ flow: { data: { context: { size: 'small' } } } })
    // These are between the agent and its tools
    expect(errorsIn(outputs)).toEqual([])
    expect(errors).toEqual([])
  })

  test('tell what is possible when a Flow or an event is not', async () => {
    const { prompt } = shopWith(async (call) => {
      const { flow } = await call('order_place')
      const { instanceId } = flow!
      await call('send_event', { instanceId, event: 'RETRY' })
      await call('send_event', { instanceId, event: 'SUCCESS', payload: { orderId: 'free' } })
      await call('send_event', { instanceId: 'nowhere', event: 'CONFIRM' })
      await call('dismiss_flow', {})
    })
    const [, early, internal, unknown, unnamed] = resultsIn(await prompt())
    expect(early).toMatchObject({
      error: {
        code: 'INVALID_TRANSITION',
        message: expect.stringContaining('SELECT_PAYMENT, SET_SIZE, ADD_ITEM, CONFIRM, CANCEL'),
      },
      flow: { state: 'review' },
    })
    expect(internal).toMatchObject({ error: { code: 'INVALID_EVENT' }, flow: { state: 'review' } })
    for (const result of [unknown, unnamed]) {
      expect(result).toMatchObject({
        error: { code: 'INSTANCE_NOT_FOUND' },
        otherFlows: [{ tool: 'order_place', status: 'open' }],
      })
    }
  })

  test('cannot reach a Flow of another user or thread', async () => {
    let foreign = ''
    const { prompt, open, shop } = shopWith(
      async (call) => {
        await call('send_event', { instanceId: foreign, event: 'CONFIRM' })
        await call('dismiss_flow', { instanceId: foreign })
      },
      { agent: { consequentialEvents: 'always' } },
    )
    foreign = (await open('order.place')).instanceId
    const results = resultsIn(await prompt('hello', { threadId: 'thread-2' }))
    expect(results).toEqual([
      { error: expect.anything(), otherFlows: [] },
      { error: expect.anything(), otherFlows: [] },
    ])
    expect(shop.placed).toEqual([])
  })

  test('open a Flow that needs another one only beside it', async () => {
    const { prompt } = shopWith(async (call) => {
      await call('order_rush')
      await call('order_place')
      await call('order_rush')
    })
    const [alone, , beside] = resultsIn(await prompt())
    expect(alone).toEqual({
      error: {
        code: 'INVALID_TRANSITION',
        message: 'This is possible only while "Place Order" is open.',
      },
    })
    expect(beside).toMatchObject({ flow: { tool: 'order_rush', status: 'open' } })
  })

  test('ask the user, which is the end of what the agent can do', async () => {
    const { prompt } = shopWith(async (call, turn) => {
      const asked = await call('ask_clarification', {
        message: 'Order or track?',
        options: [
          { label: 'Order', tool: 'order_place', input: { drink: 'latte' } },
          { label: 'Neither', tool: 'nothing_like_it' },
        ],
      })
      expect(asked).toEqual({ endsTurn: true })
      turn.write('I will wait.')
      expect(await call('order_place')).toMatchObject({ endsTurn: true, error: expect.anything() })
    })
    const outputs = await prompt()
    expect(outputs.find(({ type }) => type === 'clarify')).toEqual({
      type: 'clarify',
      clarify: {
        message: 'Order or track?',
        options: [
          { label: 'Order', intentId: 'order.place', entities: { drink: 'latte' } },
          { label: 'Neither', text: 'Neither' },
        ],
      },
    })
    expect(snapshotsIn(outputs)).toEqual([])
    expect(outputs.some(({ type }) => type === 'textDelta')).toBe(false)
  })

  test('a question without words is refused, and the turn goes on', async () => {
    const { prompt } = shopWith(async (call) => {
      expect(await call('ask_clarification')).toMatchObject({ error: { code: 'INVALID_PAYLOAD' } })
      expect(await call('menu_browse')).toHaveProperty('flow')
    })
    expect(resultsIn(await prompt())).toHaveLength(2)
  })

  test('run one at a time, in the order of the calls', async () => {
    const { prompt } = shopWith(async (call) => {
      await Promise.all([call('order_place'), call('menu_browse'), call('order_track')])
    })
    expect(typesOf(await prompt()).filter((type) => type.startsWith('tool'))).toEqual(
      Array.from({ length: 3 }, () => ['toolCall', 'toolResult']).flat(),
    )
  })

  test('a Flow that cannot be opened is a result, reported and not shown', async () => {
    const { prompt, shop, errors } = shopWith(async (call, turn) => {
      await call('menu_browse')
      turn.write('There is no menu just now.')
    })
    shop.readMenu = () => {
      throw new Error('the menu service is down')
    }
    const outputs = await prompt()
    expect(resultsIn(outputs)).toEqual([
      { error: { code: 'HYDRATION_FAILED', message: expect.any(String) } },
    ])
    expect(JSON.stringify(outputs)).not.toContain('menu service')
    expect(errorsIn(outputs)).toEqual([])
    expect(errors).toHaveLength(1)
  })
})

/** Places the order that is open, or one that it opens itself */
const confirm = async (call: Call, turn: AgentTurn) => {
  const flow = turn.flows.find(({ tool }) => tool === 'order_place')
  const { instanceId } = flow ?? (await call('order_place')).flow!
  await call('send_event', { instanceId, event: 'CONFIRM' })
}

/** Takes a drink from the menu that an order has opened */
const choose = async (call: Call, turn: AgentTurn) => {
  const { instanceId } = turn.flows.find(({ tool }) => tool === 'menu_browse')!
  const payload = { drinkId: 'espresso' }
  await call('send_event', { instanceId, event: 'SELECT', payload })
}

describe('an event with consequences', () => {
  test('reaches a Flow that is as the user saw it', async () => {
    const { prompt, open, shop } = shopWith(confirm)
    await open('order.place')
    const outputs = await prompt('confirm it')
    expect(shop.placed).toHaveLength(1)
    expect(resultsIn(outputs)).toEqual([
      {
        flow: expect.objectContaining({
          status: 'finished',
          state: 'confirmed',
          output: { orderId: 'order-1' },
          followUp: {
            tool: 'order_track',
            label: 'Track Order',
            input: { orderId: 'order-1' },
          },
        }),
      },
    ])
  })

  test('does not reach one that the agent opened itself', async () => {
    const { prompt, shop } = shopWith(confirm)
    const [, refused] = resultsIn(await prompt('order a latte and pay')) as AgentToolResult[]
    expect(refused).toMatchObject({
      error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('confirm') },
      flow: { state: 'review' },
    })
    expect(refused!.flow!.events).toContainEqual({ type: 'CONFIRM', onlyUser: true })
    expect(shop.placed).toEqual([])
  })

  test('does not reach one that has changed since, whoever changed it', async () => {
    const { prompt, open, send, shop, clock } = shopWith(async (call, turn) => {
      const [track, order] = turn.flows
      expect(order!.events).toContainEqual({ type: 'CONFIRM' })
      expect(track!.events).toEqual([{ type: 'REFRESH' }])
      const size = { event: 'SET_SIZE', payload: { size: 'large' } }
      await call('send_event', { instanceId: order!.instanceId, ...size })
      await call('send_event', { instanceId: order!.instanceId, event: 'CONFIRM' })
      await send(track!.instanceId, 'REFRESH')
      await call('send_event', { instanceId: track!.instanceId, event: 'REFRESH' })
    })
    await open('order.place')
    clock.time += 1000
    await open('order.track', { orderId: '7' })
    const [, byAgent, byUser] = resultsIn(await prompt())
    expect(byAgent).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect(byUser).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect(shop.placed).toEqual([])
  })

  test('reaches nothing when the client does not say what the user saw', async () => {
    const { prompt, open, shop } = shopWith(confirm)
    await open('order.place')
    const outputs = await prompt('confirm it', { shownRevisions: undefined })
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
    expect(shop.placed).toEqual([])

    await prompt('confirm it')
    expect(shop.placed).toHaveLength(1)
  })

  test('does not reach one that was changed before the message arrived', async () => {
    const { prompt, open, send, shownRevisions, shop } = shopWith(confirm)
    const { instanceId } = await open('order.place')
    const seen = shownRevisions()
    await send(instanceId, { type: 'SET_SIZE', size: 'large' })
    const outputs = await prompt('confirm it', { shownRevisions: seen })
    expect(resultsIn(outputs)).toMatchObject([
      { error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('has not seen') } },
    ])
    expect(shop.placed).toEqual([])
  })

  test('reaches one that only the user has changed since, with what they had not been answered yet', async () => {
    const { prompt, open, send, shownRevisions, shop } = shopWith(confirm)
    const { instanceId } = await open('order.place')
    const seen = shownRevisions()
    await send(instanceId, { type: 'SET_SIZE', size: 'large' }, 'size')
    let flows: AgentTurn['flows'] = []
    const looking = shopWith((_, turn) => {
      flows = turn.flows
    })
    await prompt('confirm it', { shownRevisions: seen, pendingEventIds: ['size'] })
    expect(shop.placed).toHaveLength(1)

    // What the agent is told agrees with that
    const other = await looking.open('order.place')
    const shown = looking.shownRevisions()
    await looking.send(other.instanceId, { type: 'SET_SIZE', size: 'large' }, 'size')
    await looking.prompt('hello', { shownRevisions: shown, pendingEventIds: ['size'] })
    expect(flows[0]!.events).toContainEqual({ type: 'CONFIRM' })
    await looking.prompt('hello', { shownRevisions: shown })
    expect(flows[0]!.events).toContainEqual({ type: 'CONFIRM', onlyUser: true })
  })

  test('does not reach one in which something that the user did has failed', async () => {
    const { prompt, open, send, shownRevisions, shop } = shopWith(confirm)
    const { instanceId } = await open('order.place')
    const seen = shownRevisions()
    shop.confirm = () => {
      throw new Error('declined')
    }
    await send(instanceId, 'CONFIRM', 'pay')
    shop.confirm = undefined
    const outputs = await prompt('and pay', { shownRevisions: seen, pendingEventIds: ['pay'] })
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
    expect(shop.placed).toHaveLength(1)
  })

  test('that ends a child needs its parent to have been seen as well', async () => {
    const { prompt, open, send, shownRevisions, shop } = shopWith(choose)
    const { instanceId } = await open('order.place')
    await send(instanceId, 'ADD_ITEM')
    const { [instanceId]: _order, ...childOnly } = shownRevisions()
    expect(Object.keys(childOnly)).toHaveLength(1)
    const outputs = await prompt('an espresso', { shownRevisions: childOnly })
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
    expect(shop.added).toEqual([])

    await prompt('an espresso')
    expect(shop.added).toHaveLength(1)
  })

  test('does not reach one that the server changed while the user wrote', async () => {
    const { prompt, open, send, store, shop, clock } = shopWith(confirm)
    const { instanceId } = await open('order.place')
    const child = lastSnapshot(await send(instanceId, 'ADD_ITEM'), 'menu.browse')
    // Lost, so the order goes back to its review, which the user has not seen
    await store.delete(child.instanceId)
    clock.time += 5 * 60_000
    const outputs = await prompt('confirm')
    expect(lastSnapshot(outputs, 'order.place').state).toBe('review')
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
    expect(shop.placed).toEqual([])
  })

  test('is left to the user with "never", and to the agent with "always"', async () => {
    const never = shopWith(confirm, { agent: { consequentialEvents: 'never' } })
    await never.open('order.place')
    expect(resultsIn(await never.prompt('confirm'))).toMatchObject([
      { error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('Only the user') } },
    ])
    expect(never.shop.placed).toEqual([])

    const always = shopWith(confirm, { agent: { consequentialEvents: 'always' } })
    await always.prompt('order a latte and pay')
    expect(always.shop.placed).toHaveLength(1)
  })

  test('covers a child whose end its parent acts on, and closing it', async () => {
    const { prompt, open, send, shop } = shopWith(
      async (call, turn) => {
        expect(turn.flows.map(({ tool, status }) => [tool, status])).toEqual([
          ['menu_browse', 'open'],
          ['order_place', 'waiting'],
        ])
        const { instanceId } = turn.flows[0]!
        const payload = { drinkId: 'espresso' }
        await call('send_event', { instanceId, event: 'SELECT', payload })
        await call('dismiss_flow', { instanceId })
      },
      { agent: { consequentialEvents: 'never' } },
    )
    const { instanceId } = await open('order.place')
    await send(instanceId, 'ADD_ITEM')
    expect(resultsIn(await prompt())).toMatchObject([
      { error: { code: 'PERMISSION_DENIED' } },
      { error: { code: 'PERMISSION_DENIED' } },
    ])
    expect(shop.added).toEqual([])
  })

  test('covers opening a Flow that would take the place of such a child', async () => {
    const flow = defineFlow({
      ...browseMenuFlow,
      intentId: 'gift.choose',
      meta: { title: 'Choose Gift', description: 'Add a gift', displayMode: 'modal' },
    })
    const gift = {
      flow,
      intent: defineIntent({ flow, examples: ['A gift'] }),
      hydrator: defineHydrator({ flow, hydrate: () => ({ drinks: [] }) }),
    }
    const { prompt, open, send } = shopWith((call) => call('gift_choose'), {
      agent: { consequentialEvents: 'never' },
      extraFlows: [gift],
    })
    const { instanceId } = await open('order.place')
    expect(resultsIn(await prompt())).toMatchObject([{ flow: { tool: 'gift_choose' } }])
    await send(instanceId, 'ADD_ITEM')
    const outputs = await prompt()
    expect(resultsIn(outputs)).toMatchObject([
      { error: { code: 'PERMISSION_DENIED' }, flow: { tool: 'menu_browse', status: 'open' } },
    ])
    expect(snapshotsIn(outputs)).toEqual([])
  })

  test('that fails shows its error in the Flow, and tells the agent', async () => {
    const { prompt, open, shop, errors } = shopWith(confirm)
    shop.confirm = () => {
      throw new Error('card declined: 4000')
    }
    await open('order.place')
    const outputs = await prompt('confirm')
    const [result] = resultsIn(outputs)
    expect(result).toMatchObject({ error: { code: 'MUTATION_FAILED' }, flow: { state: 'review' } })
    expect(errorsIn(outputs)).toMatchObject([{ code: 'MUTATION_FAILED' }])
    expect(JSON.stringify(outputs)).not.toContain('4000')
    expect(errors).toHaveLength(1)
  })
})

type States = NonNullable<Parameters<typeof createMachine>[0]['states']>

/** A Flow whose machine is all that counts, with a handler for each way in which a child of it ends */
function machineFlow(
  intentId: string,
  states: States,
  {
    onChildEnd,
    fails = false,
    displayMode,
    entities,
  }: {
    onChildEnd?: () => void
    fails?: boolean
    displayMode?: 'modal'
    entities?: z.ZodObject
  } = {},
): FlowRegistration {
  const flow = defineFlow({
    intentId,
    meta: { title: intentId, description: intentId, displayMode },
    entities,
    schema: z.object({}),
    events: JSON.stringify(states).includes('"PICK"') ? { PICK: null } : {},
    machine: createMachine({ initial: Object.keys(states)[0]!, states }) as never,
  })
  return {
    flow,
    intent: defineIntent({ flow, examples: [intentId] }),
    ...(fails && {
      hydrator: defineHydrator({
        flow,
        hydrate: () => {
          throw new Error('nothing there')
        },
      }),
    }),
    ...(onChildEnd && {
      handlers: defineEventHandlers({ flow, handlers: { 'done.*': onChildEnd } as never }),
    }),
  } as FlowRegistration
}

/** A state that waits for a child, and then goes on */
const waitsFor = (intentId: string, next: string): States[string] => ({
  meta: { child: { intentId } },
  on: { 'done.*': next },
})

const picking: States = { picking: { on: { PICK: 'picked' } }, picked: { type: 'final' } }

describe('a handler that the agent would reach through another Flow', () => {
  const held = ['never', 'shown'] as const

  test.each(held)('is not run by a Flow whose first child cannot open, with "%s"', async (rule) => {
    const refund = vi.fn<() => void>()
    const extraFlows = [
      machineFlow(
        'refund.run',
        { asking: waitsFor('reason.ask', 'idle'), idle: {} },
        { onChildEnd: refund },
      ),
      machineFlow('reason.ask', picking, { fails: true }),
    ]
    const options = { agent: { consequentialEvents: rule }, extraFlows }
    const { prompt } = shopWith((call) => call('refund_run'), options)
    const outputs = await prompt('hello')
    expect(resultsIn(outputs)).toMatchObject([
      {
        error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('ask_clarification') },
      },
    ])
    expect(snapshotsIn(outputs)).toEqual([])
    expect(refund).not.toHaveBeenCalled()

    const free = shopWith((call) => call('refund_run'), {
      ...options,
      agent: { consequentialEvents: 'always' },
    })
    await free.prompt('hello')
    expect(refund).toHaveBeenCalledTimes(1)
  })

  test.each(held)(
    'is not run by an inline Flow that starts with a modal, with "%s"',
    async (rule) => {
      const release = vi.fn<() => void>()
      const seat = machineFlow(
        'seat.hold',
        { asking: waitsFor('seat.pick', 'idle'), idle: {} },
        { onChildEnd: release },
      )
      const extraFlows = [
        seat,
        machineFlow('seat.pick', picking, { displayMode: 'modal' }),
        machineFlow('box.make', { asking: waitsFor('gift.choose', 'idle'), idle: {} }),
        machineFlow('gift.choose', picking, { displayMode: 'modal' }),
      ]
      const { prompt, open } = shopWith((call) => call('box_make'), {
        agent: { consequentialEvents: rule },
        extraFlows,
      })
      await open('seat.hold')
      // The user has not seen it, so 'shown' holds back as much as 'never'
      const outputs = await prompt('a gift box', { shownRevisions: {} })
      expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
      expect(release).not.toHaveBeenCalled()

      // The user can open it, and then the handler runs
      await open('box.make')
      expect(release).toHaveBeenCalledTimes(1)
    },
  )

  test.each(['send_event', 'dismiss_flow'])(
    'is not run by the next step of a parent, after %s',
    async (tool) => {
      const release = vi.fn<() => void>()
      const extraFlows = [
        machineFlow(
          'seat.hold',
          { asking: waitsFor('seat.pick', 'idle'), idle: {} },
          { onChildEnd: release },
        ),
        machineFlow('seat.pick', picking, { displayMode: 'modal' }),
        machineFlow('wizard.run', {
          first: waitsFor('first.pick', 'second'),
          second: waitsFor('gift.choose', 'idle'),
          idle: {},
        }),
        machineFlow('first.pick', picking),
        machineFlow('gift.choose', picking, { displayMode: 'modal' }),
      ]
      const { prompt, open } = shopWith(
        (call, turn) => {
          const { instanceId } = turn.flows.find((flow) => flow.tool === 'first_pick')!
          return call(tool, { instanceId, event: 'PICK' })
        },
        { agent: { consequentialEvents: 'never' }, extraFlows },
      )
      await open('seat.hold')
      await open('wizard.run')
      expect(resultsIn(await prompt())).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
      expect(release).not.toHaveBeenCalled()
    },
  )
})

describe('a Flow whose place a child takes', () => {
  /** A seat that is given back when the modal in which it is chosen closes, and a box that opens a modal */
  function seatAndBox(
    release: () => void,
    { seatStates = picking }: { seatStates?: States } = {},
  ): FlowRegistration[] {
    return [
      machineFlow(
        'seat.hold',
        { asking: waitsFor('seat.pick', 'idle'), idle: {} },
        { onChildEnd: release },
      ),
      machineFlow('seat.pick', seatStates, { displayMode: 'modal' }),
      machineFlow('row.pick', picking),
      machineFlow('box.make', {
        idle: { on: { PICK: 'asking' } },
        asking: waitsFor('gift.choose', 'done'),
        done: {},
      }),
      machineFlow('gift.choose', picking, { displayMode: 'modal' }),
    ]
  }
  const waiting: States = { asking: waitsFor('row.pick', 'idle'), idle: {} }

  test.each<[string, States | undefined]>([
    ['open', undefined],
    ['waiting for a child of its own', waiting],
  ])('is closed only when the user has seen it, while it is %s', async (_, seatStates) => {
    const release = vi.fn<() => void>()
    const { prompt, open, shownRevisions, flows } = shopWith(
      async (call, turn) => {
        const { instanceId } = turn.flows.find(({ tool }) => tool === 'box_make')!
        await call('send_event', { instanceId, event: 'PICK' })
      },
      { extraFlows: seatAndBox(release, { seatStates }) },
    )
    await open('box.make')
    const boxOnly = shownRevisions()
    await open('seat.hold')
    const outputs = await prompt('a gift', { shownRevisions: boxOnly })
    expect(resultsIn(outputs)).toMatchObject([
      {
        error: {
          code: 'PERMISSION_DENIED',
          message: expect.stringContaining('it can close "seat.pick", which the user has not seen'),
        },
        flow: { tool: 'seat_pick' },
      },
    ])
    expect(snapshotsIn(outputs)).toEqual([])
    expect(release).not.toHaveBeenCalled()

    // Now they have all of them before them
    const all = snapshotsIn(await collect(flows.sync({ session, threadId })))
    const seen = Object.fromEntries(all.map((flow) => [flow.instanceId, flow.revision]))
    const allowed = await prompt('a gift', { shownRevisions: seen })
    expect(lastSnapshot(allowed, 'gift.choose').status).toBe('active')
    expect(release).toHaveBeenCalledTimes(1)
  })

  test.each<[string, States | undefined]>([
    ['open', undefined],
    ['waiting for a child of its own', waiting],
  ])('is not closed for a Flow that the agent opens, while it is %s', async (_, seatStates) => {
    const release = vi.fn<() => void>()
    const { prompt, open } = shopWith((call) => call('gift_choose'), {
      agent: { consequentialEvents: 'never' },
      extraFlows: seatAndBox(release, { seatStates }),
    })
    await open('seat.hold')
    expect(resultsIn(await prompt())).toMatchObject([
      {
        error: {
          code: 'PERMISSION_DENIED',
          message: expect.stringContaining('it can close "seat.pick"'),
        },
      },
    ])
    expect(release).not.toHaveBeenCalled()
  })
})

describe('an event that the agent is told to leave to the user', () => {
  type Shop = ReturnType<typeof shopWith>

  const payloads: Record<string, object> = {
    SELECT_PAYMENT: { id: 'cash' },
    SET_SIZE: { size: 'large' },
    SELECT: { drinkId: 'espresso' },
  }
  const order = ({ open }: Shop) => open('order.place')
  const orderWithMenu = async ({ open, send }: Shop) => {
    const { instanceId } = await open('order.place')
    await send(instanceId, 'ADD_ITEM')
  }
  const tracker = ({ open }: Shop) => open('order.track', { orderId: '7' })
  const boxBesideSeat = async ({ open }: Shop) => {
    await open('box.make')
    await open('seat.hold')
  }
  const extraFlows = [
    machineFlow(
      'seat.hold',
      { asking: waitsFor('seat.pick', 'idle'), idle: {} },
      { onChildEnd: () => {} },
    ),
    machineFlow('seat.pick', picking, { displayMode: 'modal' }),
    machineFlow('box.make', {
      idle: { on: { PICK: 'asking' } },
      asking: waitsFor('gift.choose', 'done'),
      done: {},
    }),
    machineFlow('gift.choose', picking, { displayMode: 'modal' }),
  ]

  test.each<[string, (shop: Shop) => Promise<unknown>, 'never' | 'shown', string[], string[]]>([
    ['an order', order, 'never', [], ['ADD_ITEM', 'CONFIRM']],
    ['an order they saw', order, 'shown', ['order.place'], []],
    ['an order they did not see', order, 'shown', [], ['ADD_ITEM', 'CONFIRM']],
    ['a menu for an order', orderWithMenu, 'never', [], ['SELECT']],
    [
      'a menu they saw, for an order they saw',
      orderWithMenu,
      'shown',
      ['order.place', 'menu.browse'],
      [],
    ],
    [
      'a menu they saw, for an order they did not see',
      orderWithMenu,
      'shown',
      ['menu.browse'],
      ['SELECT'],
    ],
    ['a tracked order', tracker, 'never', [], ['REFRESH']],
    ['a tracked order they saw', tracker, 'shown', ['order.track'], []],
    ['a tracked order they did not see', tracker, 'shown', [], ['REFRESH']],
    ['a box that can close the choice of a seat', boxBesideSeat, 'never', [], ['PICK', 'PICK']],
    [
      'a box they saw, which can close the choice of a seat they did not see',
      boxBesideSeat,
      'shown',
      ['box.make'],
      ['PICK', 'PICK'],
    ],
  ])('is refused, and no other one is: %s', async (_, arrange, rule, seen, expected) => {
    /** Sends one of the events in a shop of its own, because it may change what the others do */
    async function probe(position: number) {
      let told: { type: string; onlyUser?: true }[] = []
      let result: AgentToolResult | undefined
      const shop = shopWith(
        async (call, turn) => {
          const all = turn.flows.flatMap(({ instanceId, events = [] }) =>
            events.map((event) => ({ instanceId, ...event })),
          )
          told = all
          const { instanceId, type: event } = all[position]!
          result = await call('send_event', { instanceId, event, payload: payloads[event] })
        },
        { agent: { consequentialEvents: rule }, extraFlows },
      )
      await arrange(shop)
      const all = snapshotsIn(await collect(shop.flows.sync({ session, threadId })))
      const shownRevisions = Object.fromEntries(
        all
          .filter(({ intentId }) => seen.includes(intentId))
          .map(({ instanceId, revision }) => [instanceId, revision]),
      )
      await shop.prompt('hello', { shownRevisions })
      return { told, isRefused: result?.error?.code === 'PERMISSION_DENIED' }
    }

    const { told } = await probe(0)
    expect(told.filter(({ onlyUser }) => onlyUser).map(({ type }) => type)).toEqual(expected)
    const probes = await Promise.all(told.map((__, position) => probe(position)))
    expect(probes.map(({ isRefused }) => isRefused)).toEqual(
      told.map(({ onlyUser }) => onlyUser === true),
    )
  })

  /** Sends the one event of a Flow whose end a handler of its parent hears of */
  async function sendTo(states: States, payload: { stars: number }) {
    const flow = defineFlow({
      intentId: 'visit.rate',
      meta: { title: 'Rate Visit', description: 'Rate a visit' },
      schema: z.object({}),
      events: { RATE: z.object({ stars: z.number() }) },
      machine: createMachine({ context: { stars: 0 }, initial: 'asking', states }) as never,
    })
    const rating = { flow, intent: defineIntent({ flow, examples: ['Rate it'] }) }
    let told: AgentTurn['flows'] = []
    const { prompt, open } = shopWith(
      async (call, turn) => {
        told = turn.flows
        const { instanceId } = turn.flows[0]!
        await call('send_event', { instanceId, event: 'RATE', payload })
      },
      {
        agent: { consequentialEvents: 'never' },
        extraFlows: [
          rating as FlowRegistration,
          machineFlow(
            'visit.end',
            { asking: waitsFor('visit.rate', 'idle'), idle: {} },
            { onChildEnd: () => {} },
          ),
        ],
      },
    )
    await open('visit.end')
    const [result] = resultsIn(await prompt()) as AgentToolResult[]
    return {
      isMarked: told[0]!.events![0]!.onlyUser === true,
      isRefused: result!.error?.code === 'PERMISSION_DENIED',
    }
  }

  const done = { type: 'final' } as const
  const keep = assign({
    stars: ({ event }: { event: Record<string, unknown> }) => event['stars'],
  }) as never

  test.each<[string, States]>([
    [
      'a guard that fails without it',
      {
        asking: {
          on: {
            RATE: [{ guard: ({ event }) => event['stars'].toFixed() === '5', target: 'done' }],
          },
        },
        done,
      },
    ],
    [
      'a guard that takes another way without it',
      {
        asking: {
          on: { RATE: [{ guard: ({ event }) => event['stars'] < 5, target: 'low' }, 'done'] },
        },
        low: {},
        done,
      },
    ],
    [
      'a guard after it was kept',
      {
        asking: { on: { RATE: { actions: keep, target: 'counted' } } },
        counted: {
          always: [{ guard: ({ context }) => context['stars'] < 5, target: 'low' }, 'done'],
        },
        low: {},
        done,
      },
    ],
    [
      'an action that raises an event',
      {
        asking: {
          on: {
            RATE: {
              actions: enqueueActions(({ event, enqueue }) => {
                if (!(event['stars'] < 5)) enqueue.raise({ type: 'END' })
              }),
            },
            END: 'done',
          },
        },
        done,
      },
    ],
  ])('is not one whose payload decides, which only a refusal can tell: %s', async (_, states) => {
    expect(await sendTo(states, { stars: 5 })).toEqual({ isMarked: false, isRefused: true })
    expect((await sendTo(states, { stars: 3 })).isMarked).toBe(false)
  })

  test('may be sent when its payload allows it', async () => {
    const states: States = {
      asking: {
        on: { RATE: [{ guard: ({ event }) => event['stars'] > 0, target: 'low' }, 'done'] },
      },
      low: {},
      done,
    }
    expect(await sendTo(states, { stars: 3 })).toEqual({ isMarked: false, isRefused: false })
  })

  test.each<[string, States]>([
    ['is only kept', { asking: { on: { RATE: { actions: keep, target: 'done' } } }, done }],
    [
      'is not what a guard reads',
      {
        asking: {
          on: { RATE: [{ guard: ({ context }) => context['stars'] > 0, target: 'low' }, 'done'] },
        },
        low: {},
        done,
      },
    ],
  ])('is one whose payload %s', async (_, states) => {
    expect(await sendTo(states, { stars: 5 })).toEqual({ isMarked: true, isRefused: true })
  })
})

const offerRefund = (input: unknown) => (call: Call) =>
  call('ask_clarification', {
    message: 'What can I do?',
    options: [
      { label: 'Show me my order', description: 'Only a look', tool: 'refund_run', input },
      { label: 'The menu', tool: 'menu_browse' },
    ],
  })
const optionsIn = (outputs: FlowOutput[]) =>
  outputs.flatMap((output) => (output.type === 'clarify' ? (output.clarify.options ?? []) : []))

describe('a question whose answer sets something off', () => {
  const refundFlows = [
    machineFlow(
      'refund.run',
      { asking: waitsFor('reason.ask', 'idle'), idle: {} },
      {
        onChildEnd: () => {},
        entities: z.object({
          order: z.string().describe('Order number; it is on the receipt'),
          note: z.string().optional(),
        }),
      },
    ),
    machineFlow('reason.ask', picking),
  ]
  test('says on its button what it does, whatever the model calls it', async () => {
    const { prompt } = shopWith(offerRefund({ order: 'A1", note "none', note: null }), {
      extraFlows: refundFlows,
    })
    expect(optionsIn(await prompt())).toEqual([
      {
        label: String.raw`refund.run, with order number "A1\", note \"none"`,
        description: 'This can change something as soon as it opens.',
        intentId: 'refund.run',
        entities: { order: 'A1", note "none' },
      },
      { label: 'The menu', intentId: 'menu.browse', entities: {} },
    ])
  })

  test('names what it is about by the schema, down to the entries of a list', async () => {
    const lineSchema = z
      .object({ item: z.string(), size: z.string().nullable().meta({ title: 'Cup size' }) })
      .meta({ id: 'refund-line' })
    const entities = z.looseObject({
      refundLines: z.array(lineSchema),
      giftCard: z.object({ PIN: z.int().meta({ title: 'PIN' }) }),
      isUrgent: z.boolean().describe('Right away'),
      tags: z.array(z.string()).describe('A sentence about the tags that is too long to be a name'),
    })
    const flow = machineFlow(
      'refund.run',
      { asking: waitsFor('reason.ask', 'idle'), idle: {} },
      { onChildEnd: () => {}, entities },
    )
    const input = {
      refundLines: [
        { item: 'latte', size: 'large' },
        { item: 'mocha', size: null },
      ],
      giftCard: { PIN: 1234 },
      isUrgent: true,
      tags: [],
      'order number': 'A1',
    }
    const extraFlows = [flow, machineFlow('reason.ask', picking)]
    const { prompt } = shopWith(offerRefund(input), { extraFlows })
    const [option] = optionsIn(await prompt())
    expect(option!.label).toBe(
      'refund.run, with refund lines (item "latte", cup size "large"; item "mocha", cup size (empty)), gift card (PIN 1234), right away yes, tags (empty), "order number" "A1"',
    )
  })

  test.each<[string, unknown, object]>([
    ['that its Flow does not take', {}, { issues: [{ path: 'order' }] }],
    ['too long to show', { order: 'A'.repeat(300) }, { message: expect.stringContaining('fewer') }],
  ])('is refused with input %s', async (_, input, error) => {
    const { prompt } = shopWith(offerRefund(input), { extraFlows: refundFlows })
    const outputs = await prompt()
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'INVALID_ENTITIES', ...error } }])
    expect(optionsIn(outputs)).toEqual([])
  })
})

describe('what the agent knows', () => {
  test('all open Flows and the finished ones, the last one changed first', async () => {
    let flows: AgentTurn['flows'] = []
    const { prompt, open, send, clock } = shopWith((_, turn) => {
      flows = turn.flows
    })
    const done = await open('order.place')
    await send(done.instanceId, 'CONFIRM')
    clock.time += 1000
    await open('menu.browse')
    clock.time += 1000
    await open('order.track', { orderId: '7' })
    await prompt()
    expect(flows.map(({ tool, status }) => [tool, status])).toEqual([
      ['order_track', 'open'],
      ['menu_browse', 'open'],
      ['order_place', 'finished'],
    ])
    expect(flows[0]!.data).toEqual({ props: { orderId: '7', status: 'brewing' }, context: {} })
  })

  test('nothing that a Flow shows, on request', async () => {
    const seen: unknown[] = []
    const { prompt, open } = shopWith(
      async (call, turn) => {
        seen.push(turn.flows)
        const { instanceId } = turn.flows[0]!
        seen.push(await call('send_event', { instanceId, event: 'CONFIRM' }))
      },
      { agent: { includeFlowData: false } },
    )
    await open('order.place')
    await prompt('confirm')
    expect(seen).toMatchObject([
      [{ state: 'review', events: expect.anything() }],
      { flow: { state: 'confirmed', followUp: { tool: 'order_track' } } },
    ])
    expect(JSON.stringify(seen)).not.toMatch(/visa|cash|Latte|order-1/)
  })

  test('only the start of a lot of data', async () => {
    let data: unknown
    const { prompt, open, shop } = shopWith((_, turn) => {
      data = turn.flows[0]!.data
    })
    shop.drinks = Array.from({ length: 200 }, (_, position) => ({
      id: `drink-${position}`,
      name: 'A drink with a long name',
      price: 3,
    }))
    await open('menu.browse')
    await prompt()
    expect(data).toMatch(/^\{"props":\{"drinks":\[.*\[cut off here: 4000 of \d+ characters\]$/s)
    expect((data as string).length).toBeLessThan(4100)
  })
})

describe('what the user gets', () => {
  test('text in pieces, a new message after each call, and the steps of the work', async () => {
    const { prompt } = shopWith(async (call, turn) => {
      turn.write('\n\nOne ')
      turn.write('moment.')
      await call('menu_browse')
      turn.write('\n')
      turn.write('Here it is.')
    })
    const outputs = await prompt()
    expect(typesOf(outputs)).toEqual([
      'think start',
      'textDelta',
      'textDelta',
      'think end',
      'toolCall',
      'hydrate start',
      'hydrate end',
      'flow',
      'toolResult',
      'think start',
      'textDelta',
      'think end',
    ])
    const deltas = outputs.flatMap((output) => (output.type === 'textDelta' ? [output] : []))
    expect(deltas.map(({ delta }) => delta)).toEqual(['One ', 'moment.', 'Here it is.'])
    expect(deltas[0]!.messageId).toBe(deltas[1]!.messageId)
    expect(deltas[2]!.messageId).not.toBe(deltas[1]!.messageId)
  })

  test('no more thinking once they were asked something', async () => {
    const { prompt } = shopWith((call) => call('ask_clarification', { message: 'Which one?' }))
    expect(typesOf(await prompt())).toEqual([
      'think start',
      'think end',
      'toolCall',
      'clarify',
      'toolResult',
    ])
  })

  const sorry = 'Sorry, I could not answer that just now. Please try again.'

  test.each<[string, (call: Call, turn: AgentTurn) => unknown]>([
    ['did nothing', () => {}],
    ['wrote only blanks', (_, turn) => turn.write(' \n')],
    ['was refused', (call) => call('order_track')],
    ['only looked something up', (_, turn) => turn.runTool('search', {}, () => ['oat'])],
    [
      'said that it would look, and no more',
      async (call, turn) => {
        turn.write('Let me see.')
        await call('order_track')
      },
    ],
    [
      'opened a Flow and closed it again',
      async (call) => {
        const { flow } = await call('menu_browse')
        await call('dismiss_flow', { instanceId: flow!.instanceId })
      },
    ],
  ])('a plain sentence when the agent %s, and the application hears of it', async (_, run) => {
    const { prompt, errors } = shopWith(run)
    expect(textsIn(await prompt())).toEqual([sorry])
    expect(errors).toMatchObject([
      {
        error: { cause: { message: 'The agent ended its turn without an answer' } },
        info: { operation: 'prompt', threadId },
      },
    ])
  })

  test('that sentence too when all it leaves is that a Flow of theirs is gone for another', async () => {
    const gift = machineFlow('gift.choose', picking, { displayMode: 'modal' })
    const { prompt, open } = shopWith(
      async (call) => {
        const { flow } = await call('gift_choose')
        await call('dismiss_flow', { instanceId: flow!.instanceId })
      },
      { extraFlows: [gift, machineFlow('seat.pick', picking, { displayMode: 'modal' })] },
    )
    await open('seat.pick')
    expect(textsIn(await prompt())).toEqual([sorry])
  })

  test('nothing more when the agent closed a Flow of theirs', async () => {
    const { prompt, open, errors } = shopWith((call, turn) =>
      call('dismiss_flow', { instanceId: turn.flows[0]!.instanceId }),
    )
    await open('order.place')
    const outputs = await prompt('forget it')
    expect(textsIn(outputs)).toEqual([])
    expect(lastSnapshot(outputs, 'order.place').status).toBe('dismissed')
    expect(errors).toEqual([])
  })

  test.each(['send_event', 'dismiss_flow'])(
    'that sentence too when %s came too late for the Flow',
    async (tool) => {
      const { registration, work } = counterRegistration()
      let late: AgentToolResult | undefined
      const { prompt, open, flows, errors } = shopWith(
        async (call, turn) => {
          const { instanceId } = turn.flows[0]!
          const calling = call(tool, { instanceId, event: 'TICK' })
          // Long enough for the call to wait behind the handler, which then changes the Flow
          await new Promise((resolve) => {
            setTimeout(resolve, 20)
          })
          work.finish()
          late = await calling
        },
        { extraFlows: [registration] },
      )
      const { instanceId } = await open('counter.run')
      const saving = collect(
        flows.send({
          instanceId,
          event: { type: 'SAVE' },
          eventId: 'save',
          session,
          threadId,
          byUser: true,
        }),
      )
      await vi.waitFor(() => expect(work.calls).toHaveLength(1))
      const outputs = await prompt()
      expect(late).toMatchObject({ error: { code: 'STATE_CONFLICT' } })
      expect(textsIn(outputs)).toEqual([sorry])
      expect(errors).toHaveLength(1)
      await saving
      expect(await flows.get({ instanceId, session, threadId })).toMatchObject({
        status: 'active',
        context: { ticks: 0 },
      })
    },
  )

  test('that sentence too when the user clicked meanwhile, but not when the agent acted elsewhere', async () => {
    let byUser = true
    const { prompt, open, flows, errors } = shopWith(async (_, turn) => {
      const { instanceId } = turn.flows[0]!
      const event = { type: 'SET_SIZE', size: byUser ? 'large' : 'small' }
      const eventId = `size-${byUser}`
      await collect(flows.send({ instanceId, event, eventId, session, threadId, byUser }))
      // Such as a page that comes back
      await collect(flows.sync({ session, threadId }))
    })
    await open('order.place')
    const clicked = await prompt()
    expect(textsIn(clicked)).toEqual([sorry])
    expect(lastSnapshot(clicked, 'order.place').context).toMatchObject({ size: 'large' })
    expect(errors).toHaveLength(1)

    byUser = false
    expect(textsIn(await prompt())).toEqual([])
    expect(errors).toHaveLength(1)
  })

  test('that sentence too when another connection of the agent opened a Flow and closed it', async () => {
    const { prompt, open, flows } = shopWith(async () => {
      const { instanceId } = await open('menu.browse')
      await collect(flows.dismiss({ instanceId, eventId: 'close', session, threadId }))
    })
    expect(textsIn(await prompt())).toEqual([sorry])
  })

  test.each<[string, (call: Call, turn: AgentTurn) => unknown]>([
    ['a tool of the server', (call) => call('menu_browse')],
    ["the agent's own tool", (_, turn) => turn.runTool('count', {}, () => 1).catch(() => {})],
  ])('that sentence too when all they got announces a call too many, of %s', async (_, last) => {
    const { prompt, errors } = shopWith(
      async (call, turn) => {
        await turn.runTool('count', {}, () => 1)
        turn.write('One more moment.')
        await last(call, turn)
      },
      { maximumToolCalls: 1 },
    )
    expect(textsIn(await prompt())).toEqual([sorry])
    // One report, which names the limit
    expect(errors).toMatchObject([
      {
        error: {
          cause: {
            message: 'The agent ended its turn without an answer',
            cause: { message: expect.stringContaining('maximumToolCalls') },
          },
        },
      },
    ])
  })

  test('as many calls as a message may take, of all tools together', async () => {
    const refused: unknown[] = []
    const work = vi.fn<() => number>(() => 1)
    const { prompt, flows, errors } = shopWith(
      async (call, turn) => {
        await call('menu_browse')
        await turn.runTool('count', {}, work)
        await call('menu_browse')
        refused.push(await call('menu_browse'))
        refused.push(await turn.runTool('count', {}, work).catch((error: unknown) => error))
        turn.write('That is all I could do.')
      },
      { maximumToolCalls: 3 },
    )
    const outputs = await prompt()
    expect(resultsIn(outputs)).toHaveLength(3)
    expect(refused).toMatchObject([
      { error: { code: 'RATE_LIMITED', message: expect.stringContaining('only so many steps') } },
      { code: 'RATE_LIMITED' },
    ])
    expect(work).toHaveBeenCalledTimes(1)
    // The user has an answer, and the application hears once that the limit was in the way
    expect(textsIn(outputs)).toEqual([])
    expect(errors).toMatchObject([
      { error: { cause: { message: expect.stringContaining('more than 3 tool calls') } } },
    ])
    const all = snapshotsIn(await collect(flows.sync({ session, threadId })))
    expect(all).toHaveLength(2)

    // Each message starts at zero
    expect(resultsIn(await prompt())).toHaveLength(3)
  })

  test("the calls of the agent's own tools, and a safe message when one fails", async () => {
    const { prompt, errors } = shopWith(async (_, turn) => {
      expect(await turn.runTool('search', { query: 'milk' }, () => ['oat', 'soy'])).toEqual([
        'oat',
        'soy',
      ])
      await turn.runTool('note', undefined, () => {})
      const failed = turn.runTool('search', { query: 'tea' }, () => {
        throw new Error('password=hunter2')
      })
      await expect(failed).rejects.toThrow('search did not work.')
      const refused = turn.runTool('search', { query: '' }, () => {
        throw new FlowError('INVALID_PAYLOAD', 'Search for something.')
      })
      await expect(refused).rejects.toThrow('Search for something.')
      turn.write('I found oat and soy.')
    })
    const outputs = await prompt()
    expect(outputs.find(({ type }) => type === 'toolCall')).toEqual({
      type: 'toolCall',
      toolCallId: expect.any(String),
      toolName: 'search',
      input: { query: 'milk' },
    })
    expect(resultsIn(outputs)).toEqual([
      ['oat', 'soy'],
      null,
      { error: { code: 'MUTATION_FAILED', message: 'search did not work.' } },
      { error: { code: 'INVALID_PAYLOAD', message: 'Search for something.' } },
    ])
    expect(textsIn(outputs)).toEqual([])
    expect(errors.map(({ error }) => (error.cause as Error).message)).toEqual(['password=hunter2'])
  })

  test('a plain sentence when the agent fails, or its own when it has one', async () => {
    const broken = shopWith((_, turn) => {
      turn.write('Let me')
      throw new Error('401 from api.example.com')
    })
    const outputs = await broken.prompt()
    expect(typesOf(outputs)).toEqual(['think start', 'textDelta', 'think end', 'text'])
    expect(textsIn(outputs)).toEqual(['Sorry, I could not answer that just now. Please try again.'])
    expect(broken.errors).toMatchObject([{ info: { operation: 'prompt', threadId } }])

    const limited = shopWith(() => {
      throw new FlowError('RATE_LIMITED', 'That was a lot. Try again in a minute.')
    })
    expect(textsIn(await limited.prompt())).toEqual(['That was a lot. Try again in a minute.'])
  })

  test('an end when the time is up, after which the agent can do nothing', async () => {
    const { promise, resolve } = deferred()
    const late: unknown[] = []
    const { prompt, errors, flows } = shopWith(
      async (call, turn) => {
        await new Promise((done) => {
          turn.signal.addEventListener('abort', done)
        })
        await promise
        turn.write('too late')
        late.push(await call('order_place'))
        resolve(undefined)
      },
      { agentTimeoutMs: 20 },
    )
    const outputs = await prompt()
    expect(textsIn(outputs)).toEqual(['This took too long. Please try again.'])
    expect(errors).toMatchObject([{ error: { code: 'TIMEOUT' } }])
    resolve(undefined)
    await vi.waitFor(() => expect(late).toMatchObject([{ error: expect.anything() }]))
    expect(snapshotsIn(await collect(flows.sync({ session, threadId })))).toEqual([])
  })

  test('an order that is being placed when the user leaves is saved, and nothing after it starts', async () => {
    const controller = new AbortController()
    const { promise, resolve } = deferred()
    const { prompt, open, shop, flows, errors } = shopWith(async (call, turn) => {
      const { instanceId } = turn.flows[0]!
      await call('send_event', { instanceId, event: 'CONFIRM' })
      await call('menu_browse')
    })
    shop.confirm = async () => {
      controller.abort()
      await promise
      return { event: { type: 'SUCCESS', orderId: 'order-9' } }
    }
    const { instanceId } = await open('order.place')
    const running = prompt('confirm', { signal: controller.signal })
    await vi.waitFor(() => expect(controller.signal.aborted).toBe(true))
    resolve(undefined)
    const outputs = await running
    expect(textsIn(outputs)).toEqual([])
    expect(errors).toEqual([])
    const all = snapshotsIn(await collect(flows.sync({ session, threadId })))
    expect(all).toMatchObject([{ instanceId, state: 'confirmed' }])
  })

  test('the Flows that the agent changes through another connection', async () => {
    const { prompt, open } = shopWith(async (_, turn) => {
      await open('menu.browse')
      turn.write('Here is the menu.')
    })
    const outputs = await prompt()
    expect(typesOf(outputs)).toEqual(['think start', 'flow', 'textDelta', 'think end'])
    expect(lastSnapshot(outputs, 'menu.browse').state).toBe('browsing')
  })
})

describe('an agent without an SDK, as in the README', () => {
  test('calls its model until there is nothing more to do', async () => {
    const callModel = vi
      .fn<Parameters<typeof ownAgent>[0]>()
      .mockResolvedValueOnce({
        text: 'One moment.',
        calls: [
          { id: 'c1', name: 'order_place', input: { drink: 'latte' } },
          { id: 'c2', name: 'nothing_like_it', input: {} },
        ],
      })
      .mockResolvedValueOnce({ text: 'Please confirm.', calls: [] })
    const { flows } = createShopServer({ agent: ownAgent(callModel) })
    const outputs = await collect(flows.prompt({ text: 'a latte', session, threadId }))
    expect(lastSnapshot(outputs, 'order.place').state).toBe('review')
    expect(
      outputs.flatMap((output) => (output.type === 'textDelta' ? [output.delta] : [])),
    ).toEqual(['One moment.', 'Please confirm.'])
    expect(callModel.mock.lastCall![0].entries).toMatchObject([
      { role: 'user', text: expect.stringContaining('a latte') },
      { role: 'assistant' },
      { role: 'tool', callId: 'c1', result: { flow: { status: 'open' } } },
      { role: 'tool', callId: 'c2', result: { error: expect.any(String) } },
    ])
  })
})

describe('createFlowServer', () => {
  test('takes an agent or a matcher', () => {
    expect(() => shopWith(() => {}, { matcher: keywordMatcher() })).toThrow('not both')
  })

  test.each(['send_event', 'ask_clarification', 'order_place'])(
    'refuses an agent whose own tool is called %s',
    (name) => {
      expect(() => shopWith(() => {}, { agent: { toolNames: ['search', name] } })).toThrow(name)
    },
  )

  test('refuses a time limit that cannot be kept', () => {
    expect(() => shopWith(() => {}, { agentTimeoutMs: 0 })).toThrow('agentTimeoutMs')
  })

  test.each([0, 1.5, Number.NaN])('refuses a limit of %s tool calls', (maximumToolCalls) => {
    expect(() => shopWith(() => {}, { maximumToolCalls })).toThrow('maximumToolCalls')
  })

  test('refuses an empty message before the agent is asked', async () => {
    const run = vi.fn<() => void>()
    const { prompt } = shopWith(run)
    expect(errorsIn(await prompt('  '))).toMatchObject([{ code: 'INVALID_MESSAGE' }])
    expect(run).not.toHaveBeenCalled()
  })
})
