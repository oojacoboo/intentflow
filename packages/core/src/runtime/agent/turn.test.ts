import { describe, expect, test, vi } from 'vitest'
import { assign, createMachine, enqueueActions } from 'xstate'
import * as z from 'zod'
import { defineFlow, FlowError, type FlowSnapshot } from '../../index.ts'
import {
  defineHydrator,
  defineIntent,
  type AgentToolResult,
  type AgentTurn,
  type FlowRegistration,
  type Reading,
} from '../../runtime.ts'
import {
  createShopClient,
  scriptedAgent,
  withFit,
  type Call,
  type ShopClientOptions,
} from '../testing/client.ts'
import { openAnswer } from '../testing/engine.ts'
import { findsNothing, machineFlow, picking, waitsFor, type States } from '../testing/machines.ts'
import { browseMenuFlow, counterRegistration, cupRegistration } from '../testing/registry.ts'
import { ownAgent } from './own-agent-example.test-d.ts'

/** A shop whose agent does what the test says, and what the answer to each message was */
function shopWith(run: (call: Call, turn: AgentTurn) => unknown, options: ShopClientOptions = {}) {
  const { agent, verify } = scriptedAgent(run)
  const shop = createShopClient({ ...options, agent })
  const { client } = shop
  async function answerTo(asking: () => Promise<void>) {
    const before = client.getState()
    const texts = shop.texts().length
    await asking()
    verify()
    const { flows, toolCalls, clarification, errors } = client.getState()
    return {
      calls: toolCalls.slice(before.toolCalls.length),
      results: shop.results().slice(before.toolCalls.length),
      texts: shop.texts().slice(texts),
      changed: flows.filter((flow) => !before.flows.includes(flow)),
      clarification,
      errors: Object.values(errors),
    }
  }
  return {
    ...shop,
    prompt: (text = 'hello') => answerTo(() => client.prompt(text)),
    /** The message was written before what `change` does, and is answered after it */
    promptBefore: (change: () => unknown, text?: string) =>
      answerTo(() => shop.promptBefore(change, text)),
  }
}

type Answer = Awaited<ReturnType<ReturnType<typeof shopWith>['prompt']>>

const resultsIn = ({ results }: Answer) => results
const textsIn = ({ texts }: Answer) => texts
const errorsIn = ({ errors }: Answer) => errors
const snapshotsIn = ({ changed }: Answer) => changed
const lastSnapshot = ({ changed }: Answer, intentId: string): FlowSnapshot =>
  changed.findLast((flow) => flow.intentId === intentId)!
/** The names of the tools that an agent gets for a session */
const namesFor = async (options: ShopClientOptions = {}) => {
  let names: string[] = []
  const { prompt } = shopWith((_, turn) => {
    names = turn.tools.map(({ name }) => name)
  }, options)
  await prompt()
  return names
}

describe('the tools of a turn', () => {
  test('open a Flow, act in it, and close it', async () => {
    const { prompt, find } = shopWith(async (call) => {
      const opened = await call('order_place', { drink: 'latte', quantity: null })
      const { instanceId } = opened.flow!
      await call('send_event', { instanceId, event: 'SET_SIZE', payload: { size: 'large' } })
      await call('dismiss_flow', { instanceId })
    })
    const outputs = await prompt()
    const [opened, sized, closed] = resultsIn(outputs)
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
    expect(find('order.place')).toBeUndefined()
  })

  test('are one for each Flow the user may start, and those that act on them', async () => {
    const always = ['send_event', 'dismiss_flow', 'ask_clarification']
    expect(await namesFor()).toEqual([
      'order_place',
      'menu_browse',
      'order_track',
      'order_rush',
      ...always,
    ])
    expect(await namesFor({ session: {} })).toEqual([
      'menu_browse',
      'order_track',
      'order_rush',
      ...always,
    ])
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

  test('cannot see or reach a Flow that the user may not use', async () => {
    const { client, open } = createShopClient()
    const { instanceId } = await open('order.place')
    const { shop, prompt } = shopWith(
      async (call, turn) => {
        expect(turn.flows).toEqual([])
        await call('send_event', { instanceId, event: 'CONFIRM' })
      },
      { session: {}, records: client.getRecords(), consequentialEvents: 'always' },
    )
    expect(resultsIn(await prompt())).toMatchObject([{ error: { code: 'AUTH_REQUIRED' } }])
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
    expect(outputs.clarification).toEqual({
      message: 'Order or track?',
      options: [
        { label: 'Order', intentId: 'order.place', entities: { drink: 'latte' } },
        { label: 'Neither', text: 'Neither' },
      ],
    })
    expect(snapshotsIn(outputs)).toEqual([])
    // The question is what is said, and nothing after it
    expect(textsIn(outputs)).toEqual(['Order or track?'])
  })

  test('a question without words is refused, and the turn goes on', async () => {
    const { prompt } = shopWith(async (call) => {
      expect(await call('ask_clarification')).toMatchObject({ error: { code: 'INVALID_PAYLOAD' } })
      expect(await call('menu_browse')).toHaveProperty('flow')
    })
    expect(resultsIn(await prompt())).toHaveLength(2)
  })

  test('run one at a time, in the order of the calls', async () => {
    const { prompt, client } = shopWith(async (call) => {
      await Promise.all([call('order_place'), call('menu_browse'), call('order_track')])
    })
    const seen: string[] = []
    client.subscribe(() => {
      const { toolCalls } = client.getState()
      seen.push(toolCalls.map(({ name, status }) => `${name} ${status}`).join())
    })
    await prompt()
    expect([...new Set(seen)]).toEqual([
      '',
      'order_place running',
      'order_place done',
      'order_place done,menu_browse running',
      'order_place done,menu_browse done',
      'order_place done,menu_browse done,order_track running',
      'order_place done,menu_browse done,order_track failed',
    ])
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
    const [, refused] = resultsIn(await prompt('order a latte and pay'))
    expect(refused).toMatchObject({
      error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('confirm') },
      flow: { state: 'review' },
    })
    expect(refused!.flow!.events).toContainEqual({ type: 'CONFIRM', onlyUser: true })
    expect(shop.placed).toEqual([])
  })

  test('does not reach one that has changed since, whoever changed it', async () => {
    const { prompt, open, send, shop } = shopWith(async (call, turn) => {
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
    await open('order.track', { orderId: '7' })
    const [, byAgent, byUser] = resultsIn(await prompt())
    expect(byAgent).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect(byUser).toMatchObject({ error: { code: 'PERMISSION_DENIED' } })
    expect(shop.placed).toEqual([])
  })

  test('needs the Flow as the user saw it', async () => {
    const { prompt, promptBefore, open, send, shop } = shopWith(confirm)
    const { instanceId } = await open('order.place')
    const outputs = await promptBefore(
      () => send(instanceId, { type: 'SET_SIZE', size: 'large' }),
      'confirm it',
    )
    expect(resultsIn(outputs)).toMatchObject([
      { error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('has not seen') } },
    ])
    expect(shop.placed).toEqual([])

    await prompt('confirm it')
    expect(shop.placed).toHaveLength(1)
  })

  test('is marked for the agent by the same rule', async () => {
    const told: unknown[] = []
    const { prompt, promptBefore, open, send } = shopWith((_, turn) => {
      told.push(turn.flows[0]!.events!.find(({ type }) => type === 'CONFIRM'))
    })
    const { instanceId } = await open('order.place')
    await promptBefore(() => send(instanceId, { type: 'SET_SIZE', size: 'large' }))
    await prompt()
    expect(told).toEqual([{ type: 'CONFIRM', onlyUser: true }, { type: 'CONFIRM' }])
  })

  test('that failed after the message was written is not sent again for it', async () => {
    const { promptBefore, open, send, shop } = shopWith(confirm)
    const { instanceId } = await open('order.place')
    shop.confirm = () => {
      throw new Error('declined')
    }
    const outputs = await promptBefore(async () => {
      await send(instanceId, 'CONFIRM')
      shop.confirm = undefined
    }, 'and pay')
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
    expect(shop.placed).toHaveLength(1)
  })

  test('that ends a child needs its parent to have been seen as well', async () => {
    const release = vi.fn<() => void>()
    const { prompt, promptBefore, open, send, flow } = shopWith(
      (call) => call('send_event', { instanceId: flow('seat.pick').instanceId, event: 'PICK' }),
      {
        extraFlows: [
          machineFlow(
            'seat.hold',
            {
              asking: { ...waitsFor('seat.pick', 'idle', { PICK: { actions: () => {} } }) },
              idle: {},
            },
            { onChildEnd: release },
          ),
          machineFlow('seat.pick', picking),
        ],
      },
    )
    const { instanceId } = await open('seat.hold')
    const outputs = await promptBefore(() => send(instanceId, 'PICK'), 'this one')
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
    expect(flow('seat.pick').revision).toBe(1)
    expect(release).not.toHaveBeenCalled()

    await prompt('this one')
    expect(release).toHaveBeenCalledTimes(1)
  })

  test('is left to the user with "never", and to the agent with "always"', async () => {
    const never = shopWith(confirm, { consequentialEvents: 'never' })
    await never.open('order.place')
    expect(resultsIn(await never.prompt('confirm'))).toMatchObject([
      { error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('Only the user') } },
    ])
    expect(never.shop.placed).toEqual([])

    const always = shopWith(confirm, { consequentialEvents: 'always' })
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
      { consequentialEvents: 'never' },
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
      consequentialEvents: 'never',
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
      machineFlow('reason.ask', picking, { hydrate: findsNothing }),
    ]
    const options = { consequentialEvents: rule, extraFlows }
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
      consequentialEvents: 'always',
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
      const { promptBefore, open } = shopWith((call) => call('box_make'), {
        consequentialEvents: rule,
        extraFlows,
      })
      // The user has not seen it, so 'shown' holds back as much as 'never'
      const outputs = await promptBefore(() => open('seat.hold'), 'a gift box')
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
        { consequentialEvents: 'never', extraFlows },
      )
      await open('seat.hold')
      await open('wizard.run')
      expect(resultsIn(await prompt())).toMatchObject([{ error: { code: 'PERMISSION_DENIED' } }])
      expect(release).not.toHaveBeenCalled()
    },
  )
})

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

describe('a Flow whose place a child takes', () => {
  const waiting: States = { asking: waitsFor('row.pick', 'idle'), idle: {} }

  test.each<[string, States | undefined]>([
    ['open', undefined],
    ['waiting for a child of its own', waiting],
  ])('is closed only when the user has seen it, while it is %s', async (_, seatStates) => {
    const release = vi.fn<() => void>()
    const { prompt, promptBefore, open } = shopWith(
      async (call, turn) => {
        const { instanceId } = turn.flows.find(({ tool }) => tool === 'box_make')!
        await call('send_event', { instanceId, event: 'PICK' })
      },
      { extraFlows: seatAndBox(release, { seatStates }) },
    )
    await open('box.make')
    const outputs = await promptBefore(() => open('seat.hold'), 'a gift')
    expect(resultsIn(outputs)).toMatchObject([
      {
        error: {
          code: 'PERMISSION_DENIED',
          message: expect.stringContaining('it can close "seat.pick", which the user has not seen'),
        },
        flow: { tool: 'seat_pick' },
      },
    ])
    expect(release).not.toHaveBeenCalled()

    // Now they have all of them before them
    const allowed = await prompt('a gift')
    expect(lastSnapshot(allowed, 'gift.choose').status).toBe('active')
    expect(release).toHaveBeenCalledTimes(1)
  })

  test.each<[string, States | undefined]>([
    ['open', undefined],
    ['waiting for a child of its own', waiting],
  ])('is not closed for a Flow that the agent opens, while it is %s', async (_, seatStates) => {
    const release = vi.fn<() => void>()
    const { prompt, open } = shopWith((call) => call('gift_choose'), {
      consequentialEvents: 'never',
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

type Shop = ReturnType<typeof shopWith>
type Step = (shop: Shop) => unknown

const payloads: Record<string, object> = {
  SELECT_PAYMENT: { id: 'cash' },
  SET_SIZE: { size: 'large' },
  SELECT: { drinkId: 'espresso' },
}
const nothing: Step = () => {}
const order: Step = ({ open }) => open('order.place')
const menu: Step = ({ flow, send }) => send(flow('order.place').instanceId, 'ADD_ITEM')
const orderWithMenu: Step = async (shop) => {
  await order(shop)
  await menu(shop)
}
const tracker: Step = ({ open }) => open('order.track', { orderId: '7' })
const box: Step = ({ open }) => open('box.make')
const seat: Step = ({ open }) => open('seat.hold')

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
      consequentialEvents: 'never',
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
  const [result] = resultsIn(await prompt())
  return {
    isMarked: told[0]!.events![0]!.onlyUser === true,
    isRefused: result!.error?.code === 'PERMISSION_DENIED',
  }
}

describe('an event that the agent is told to leave to the user', () => {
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

  test.each<[string, 'never' | 'shown', Step, Step, string[]]>([
    ['an order', 'never', order, nothing, ['ADD_ITEM', 'CONFIRM']],
    ['an order they saw', 'shown', order, nothing, []],
    ['an order they did not see', 'shown', nothing, order, ['ADD_ITEM', 'CONFIRM']],
    ['a menu for an order', 'never', orderWithMenu, nothing, ['SELECT']],
    ['a menu they saw, for an order they saw', 'shown', orderWithMenu, nothing, []],
    ['a menu they did not see, for an order they saw', 'shown', order, menu, ['SELECT']],
    ['a tracked order', 'never', tracker, nothing, ['REFRESH']],
    ['a tracked order they saw', 'shown', tracker, nothing, []],
    ['a tracked order they did not see', 'shown', nothing, tracker, ['REFRESH']],
    [
      'a box that can close the choice of a seat',
      'never',
      async (shop) => {
        await box(shop)
        await seat(shop)
      },
      nothing,
      ['PICK', 'PICK'],
    ],
    [
      'a box they saw, which can close the choice of a seat they did not see',
      'shown',
      box,
      seat,
      ['PICK', 'PICK'],
    ],
  ])('is refused, and no other one is: %s', async (_, rule, before, after, expected) => {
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
        { consequentialEvents: rule, extraFlows },
      )
      await before(shop)
      await shop.promptBefore(() => after(shop))
      return { told, isRefused: result?.error?.code === 'PERMISSION_DENIED' }
    }

    const { told } = await probe(0)
    expect(told.filter(({ onlyUser }) => onlyUser).map(({ type }) => type)).toEqual(expected)
    const probes = await Promise.all(told.map((__, position) => probe(position)))
    expect(probes.map(({ isRefused }) => isRefused)).toEqual(
      told.map(({ onlyUser }) => onlyUser === true),
    )
  })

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
const optionsIn = ({ clarification }: Answer) => clarification?.options ?? []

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
  test('all open Flows and the finished ones, the last one in the feed first', async () => {
    let flows: AgentTurn['flows'] = []
    const { prompt, open, send } = shopWith((_, turn) => {
      flows = turn.flows
    })
    const done = await open('order.place')
    await send(done.instanceId, 'CONFIRM')
    await open('menu.browse')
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
      { includeFlowData: false },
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
  test('text in pieces, and a new message after each call', async () => {
    const { prompt, feed, client } = shopWith(async (call, turn) => {
      turn.write('\n\nOne ')
      turn.write('moment.')
      await call('menu_browse')
      turn.write('\n')
      turn.write('Here it is.')
    })
    const seen: (string | undefined)[] = []
    client.subscribe(() => seen.push(feed()[1]))
    const outputs = await prompt()
    expect(feed()).toEqual(['> hello', 'One moment.', '[menu.browse browsing]', 'Here it is.'])
    expect(textsIn(outputs)).toEqual(['One moment.', 'Here it is.'])
    // The message grows while it is written
    expect(seen).toContain('One ')
  })

  const sorry = 'Sorry, I could not answer that just now. Please try again.'

  test.each<[string, (call: Call, turn: AgentTurn) => unknown]>([
    ['did nothing', () => {}],
    ['wrote only blanks', (_, turn) => turn.write(' \n')],
    ['was refused', (call) => call('order_track')],
    ['only looked something up', (_, turn) => turn.runTool('search', {}, () => ['oat'])],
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
        info: { operation: 'prompt' },
      },
    ])
  })

  test('that sentence too after a text that only announced a call', async () => {
    const { prompt } = shopWith(async (call, turn) => {
      turn.write('Let me see.')
      await call('order_track')
    })
    expect(textsIn(await prompt())).toEqual(['Let me see.', sorry])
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
    const { prompt, open, errors, find } = shopWith((call, turn) =>
      call('dismiss_flow', { instanceId: turn.flows[0]!.instanceId }),
    )
    await open('order.place')
    const outputs = await prompt('forget it')
    expect(textsIn(outputs)).toEqual([])
    expect(find('order.place')).toBeUndefined()
    expect(errors).toEqual([])
  })

  test('that sentence too when the call came too late for the Flow', async () => {
    const { registration, work } = counterRegistration()
    let late: AgentToolResult | undefined
    const { prompt, open, send, flow, errors } = shopWith(
      async (call, turn) => {
        const { instanceId } = turn.flows[0]!
        const calling = call('dismiss_flow', { instanceId })
        // Behind the handler that the user has set off, which then changes the Flow
        work.finish()
        late = await calling
      },
      { extraFlows: [registration] },
    )
    const { instanceId } = await open('counter.run')
    const saving = send(instanceId, 'SAVE')
    const outputs = await prompt()
    expect(late).toMatchObject({ error: { code: 'STATE_CONFLICT' } })
    expect(textsIn(outputs)).toEqual([sorry])
    // That is between the agent and its tools
    expect(errorsIn(outputs)).toEqual([])
    expect(errors).toHaveLength(1)
    expect(await saving).toBe(true)
    expect(flow('counter.run')).toMatchObject({ status: 'active', context: { ticks: 0 } })
  })

  test('that sentence too when only the user did something meanwhile', async () => {
    const { prompt, open, send, flow } = shopWith(async (_, turn) => {
      await send(turn.flows[0]!.instanceId, { type: 'SET_SIZE', size: 'large' })
    })
    await open('order.place')
    expect(textsIn(await prompt())).toEqual([sorry])
    expect(flow('order.place').context).toMatchObject({ size: 'large' })
  })

  test('nothing at all when the answer comes somewhere else', async () => {
    const { client, errors, feed } = createShopClient({
      agent: { run: async () => ({ isAnsweredElsewhere: true }) },
    })
    await client.prompt('hello')
    expect(feed()).toEqual(['> hello'])
    expect(errors).toEqual([])
  })

  test.each<[string, (call: Call, turn: AgentTurn) => unknown]>([
    ['a tool of the client', (call) => call('menu_browse')],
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
    expect(textsIn(await prompt())).toEqual(['One more moment.', sorry])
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
    const { prompt, client, errors } = shopWith(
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
    expect(textsIn(outputs)).toEqual(['That is all I could do.'])
    expect(errors).toMatchObject([
      { error: { cause: { message: expect.stringContaining('more than 3 tool calls') } } },
    ])
    expect(client.getState().flows).toHaveLength(2)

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
    expect(outputs.calls[0]).toEqual({
      id: expect.any(String),
      name: 'search',
      input: { query: 'milk' },
      status: 'done',
      result: ['oat', 'soy'],
      messageId: 'id_1',
    })
    expect(outputs.calls.map(({ status }) => status)).toEqual(['done', 'done', 'failed', 'failed'])
    expect(resultsIn(outputs)).toEqual([
      ['oat', 'soy'],
      null,
      { error: { code: 'MUTATION_FAILED', message: 'search did not work.' } },
      { error: { code: 'INVALID_PAYLOAD', message: 'Search for something.' } },
    ])
    expect(textsIn(outputs)).toEqual(['I found oat and soy.'])
    expect(errorsIn(outputs)).toEqual([])
    expect(errors.map(({ error }) => (error.cause as Error).message)).toEqual(['password=hunter2'])
  })

  test('a plain sentence when the agent fails', async () => {
    const { prompt, errors } = shopWith((_, turn) => {
      turn.write('Let me')
      throw new Error('401 from api.example.com')
    })
    const outputs = await prompt()
    expect(textsIn(outputs)).toEqual(['Let me', sorry])
    expect(errorsIn(outputs)).toEqual([])
    expect(errors).toMatchObject([
      { error: { cause: new Error('401 from api.example.com') }, info: { operation: 'prompt' } },
    ])
  })

  test('the error of the agent when it is one for the user, with what they can do', async () => {
    const recovery = [{ type: 'retry' as const, label: 'Sign In' }]
    const { prompt, errors, client, open } = shopWith(() => {
      throw new FlowError('AUTH_REQUIRED', 'Please sign in to continue.', { recovery })
    })
    const outputs = await prompt()
    expect(textsIn(outputs)).toEqual([])
    expect(client.getState().errors).toMatchObject({
      '': { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.', recovery },
    })
    expect(errors).toEqual([])
    // Until they do something else
    await open('menu.browse')
    expect(client.getState().errors).toEqual({})
  })

  test('an end when the time is up, after which the agent can do nothing', async () => {
    const { promise, answer } = openAnswer()
    const late: unknown[] = []
    const { prompt, errors, client } = shopWith(
      async (call, turn) => {
        await promise
        expect(turn.signal.aborted).toBe(true)
        turn.write('too late')
        late.push(await call('order_place'))
        late.push(await turn.runTool('search', {}, () => 'found'))
      },
      { agentTimeoutMs: 20 },
    )
    const outputs = await prompt()
    expect(errorsIn(outputs)).toMatchObject([
      { code: 'TIMEOUT', message: 'This took too long. Please try again.' },
    ])
    expect(errors).toMatchObject([{ error: { code: 'TIMEOUT' } }])
    const state = client.getState()
    answer(undefined)
    await vi.waitFor(() => expect(late).toMatchObject([{ error: expect.anything() }, 'found']))
    expect(client.getState()).toBe(state)
    expect(state.flows).toEqual([])
  })
})

const adding = (instanceId: string, more: object = {}) => ({
  instanceId,
  event: 'ADD',
  payload: { what: 'milk' },
  ...more,
})

describe('how well a call fits', () => {
  type Limits = Parameters<typeof cupRegistration>[0]
  const honey: Reading = { confidence: 1, unmatched: ['honey'] }
  const unsure: Reading = { confidence: 0.2, unmatched: [] }

  /** An agent that can fill cups, of which one is open */
  async function counterWith(
    run: (call: Call, cupId: string) => Promise<unknown>,
    limits: Limits = {},
  ) {
    let cupId = ''
    const cup = cupRegistration(limits)
    const shop = shopWith(
      async (call, turn) => {
        await run(call, cupId)
        turn.write('That is all.')
      },
      { extraFlows: [cup.registration] },
    )
    ;({ instanceId: cupId } = await shop.open('cup.fill'))
    const outputs = await shop.prompt('a chai with honey')
    return { ...shop, ...cup, cupId, outputs }
  }
  const advice =
    'First work out what the user most likely wants it for. Then compare that with what the tools take and with what their descriptions say. If a field does hold it, call this tool again with it in that field. If something else would serve the same purpose, tell the user in a few words that you do not have what they asked for, and offer the closest, best first. Going on without it can be one of the answers. If nothing comes close, tell them so, and offer to go on without it or what else you can do. Do not drop it silently, and do not claim to have it.'
  const howForFlow =
    'Ask with ask_clarification. Give each answer that leads to a Flow its tool and the complete input for it, so that pressing it opens the Flow. That ends your turn.'
  const howForEvent =
    "Ask with ask_clarification. Give each answer as a label only: it comes back to you as the user's next message. That ends your turn."
  const settle =
    'is what the user wants. Do not call it again with a higher number. Ask one question that settles it, with the likeliest meanings as the answers.'

  test('A and B: nothing opens, and the agent is told how to ask', async () => {
    const { outputs } = await counterWith(async (call) => {
      await call('cup_fill', { drink: 'chai', ...honey })
      await call('cup_fill', { drink: 'mocha', ...unsure })
    })
    expect(resultsIn(outputs)).toEqual([
      {
        error: {
          code: 'NEEDS_CLARIFICATION',
          message: `Nothing was opened, because "Fill Cup" has no place for: "honey". ${advice}\n\n${howForFlow}`,
        },
      },
      {
        error: {
          code: 'NEEDS_CLARIFICATION',
          message: `Nothing was opened, because you are not sure enough that "Fill Cup" ${settle}\n\n${howForFlow}`,
        },
      },
    ])
    expect(snapshotsIn(outputs)).toEqual([])
  })

  test('the same for an event, whether it has consequences or not', async () => {
    const { outputs, served, cupId, flow } = await counterWith(async (call, instanceId) => {
      await call('send_event', adding(instanceId, honey))
      await call('send_event', { instanceId, event: 'SERVE', ...unsure })
    })
    expect(resultsIn(outputs)).toMatchObject([
      {
        error: {
          code: 'NEEDS_CLARIFICATION',
          message: `Nothing was sent, because "Fill Cup" has no place for: "honey". ${advice}\n\n${howForEvent}`,
        },
        flow: { instanceId: cupId, state: 'filling' },
      },
      {
        error: {
          code: 'NEEDS_CLARIFICATION',
          message: `Nothing was sent, because you are not sure enough that "Fill Cup" ${settle}\n\n${howForEvent}`,
        },
      },
    ])
    expect(served).toEqual([])
    expect(flow('cup.fill').context).toEqual({ added: [] })
  })

  test('C: the same input again is refused, and a corrected one goes ahead', async () => {
    const { outputs } = await counterWith(async (call, cupId) => {
      await call('cup_fill', honey)
      await call('cup_fill')
      await call('cup_fill', { drink: 'chai' })
      await call('send_event', adding(cupId, honey))
      await call('send_event', adding(cupId))
      await call('send_event', { ...adding(cupId), payload: { what: 'foam' } })
    })
    const [, again, corrected, , eventAgain, otherEvent] = resultsIn(outputs)
    const same =
      'This is the same input as before, and only what you say about it has changed. Before, you said that this had no place in it: "honey". Ask the user now.'
    expect(again!.error).toEqual({
      code: 'NEEDS_CLARIFICATION',
      message: `Nothing was opened. ${same}\n\n${howForFlow}`,
    })
    expect(corrected).toMatchObject({ flow: { tool: 'cup_fill', status: 'open' } })
    expect(eventAgain!.error!.message).toBe(`Nothing was sent. ${same}\n\n${howForEvent}`)
    expect(otherEvent).toMatchObject({ flow: { data: { context: { added: ['foam'] } } } })
  })

  test('D: a call that does not say it does nothing, and is no fault of the application', async () => {
    const missing =
      'Nothing was done, because the call does not say how well it fits. Give "unmatched": what the user asked for that this input does not hold, or an empty list when it holds everything. Give "confidence": a number from 0 to 1.'
    const none = { unmatched: undefined, confidence: undefined }
    const { outputs, errors } = await counterWith(async (call, cupId) => {
      await call('cup_fill', { drink: 'chai', ...none })
      await call('send_event', adding(cupId, none))
    })
    const issues = [
      expect.objectContaining({ path: 'unmatched' }),
      expect.objectContaining({ path: 'confidence' }),
    ]
    const refused = { error: { code: 'INVALID_PAYLOAD', message: missing, issues } }
    expect(resultsIn(outputs)).toEqual([refused, refused])
    expect(snapshotsIn(outputs)).toEqual([])
    expect(errors).toEqual([])
  })

  test('E: an input that does not parse', async () => {
    const misfit =
      'Nothing was done, because the input does not fit. If you misread the user, correct it. If they want a value that is not listed, the application does not have it: leave it out, put their words in "unmatched", and offer what comes close. If something is missing that only they know, ask them for it.'
    const { outputs } = await counterWith(async (call, cupId) => {
      await call('cup_fill', { drink: 'tea', ...honey })
      await call('send_event', { ...adding(cupId), payload: { what: 'honey' } })
    })
    expect(resultsIn(outputs)).toMatchObject([
      { error: { code: 'INVALID_ENTITIES', message: misfit, issues: [{ path: 'drink' }] } },
      { error: { code: 'INVALID_PAYLOAD', message: misfit, issues: [{ path: 'what' }] } },
    ])
  })

  test('an event that is not possible now is refused for that, not for how it fits', async () => {
    const { outputs } = await counterWith((call, instanceId) =>
      call('send_event', { instanceId, event: 'TAKE_BACK', ...honey }),
    )
    expect(resultsIn(outputs)).toMatchObject([{ error: { code: 'INVALID_TRANSITION' } }])
  })

  test.each([
    [0.3, 0.4, 'open'],
    [0.85, 0.7, 'NEEDS_CLARIFICATION'],
  ])(
    'a minimum of the intent of %d replaces the general one of 0.5: %d leads to %s',
    async (minimumConfidence, confidence, expected) => {
      const { outputs } = await counterWith((call) => call('cup_fill', { confidence }), {
        minimumConfidence,
      })
      const [result] = resultsIn(outputs)
      expect(result!.error?.code ?? result!.flow?.status).toBe(expected)
    },
  )

  test('nobody is asked to confirm what would then be refused', async () => {
    const { outputs } = await counterWith(async (call, cupId) => {
      await call('send_event', adding(cupId))
      // Changed since the user saw it, so it would be left to them
      await call('send_event', { instanceId: cupId, event: 'SERVE', ...honey })
      await call('send_event', { instanceId: cupId, event: 'SERVE', confidence: 0.9 })
    })
    expect(resultsIn(outputs).slice(1)).toMatchObject([
      { error: { code: 'NEEDS_CLARIFICATION' } },
      { error: { code: 'NEEDS_CLARIFICATION' } },
    ])
  })

  test('with proceed the call goes on, and the agent is to say what was left out', async () => {
    const { outputs, hydrated } = await counterWith(
      async (call, cupId) => {
        await call('cup_fill', { drink: 'chai', ...honey })
        await call('send_event', adding(cupId, { unmatched: ['honey', 'a straw'] }))
        await call('cup_fill')
      },
      { whenUnmatched: 'proceed' },
    )
    const [opened, sent, fitting] = resultsIn(outputs)
    expect(opened).toMatchObject({
      flow: { status: 'open' },
      notice:
        'This has no place for "honey", and the Flow went on without it. Tell the user so in a few words.',
    })
    expect(sent!.notice).toBe(
      'This has no place for "honey", "a straw", and the Flow went on without it. Tell the user so in a few words.',
    )
    expect(fitting).not.toHaveProperty('notice')
    expect(hydrated).toEqual([[], ['honey'], []])
  })

  test('the tools ask for it, except those that need none', async () => {
    const { prompt } = shopWith((_, { tools }) => {
      const required = (name: string) =>
        tools.find((tool) => tool.name === name)!.inputSchema.required
      expect(required('order_place')).toEqual(['unmatched', 'confidence'])
      expect(required('send_event')).toEqual(['unmatched', 'instanceId', 'event', 'confidence'])
      expect(required('dismiss_flow')).toEqual(['instanceId'])
      expect(tools.find(({ name }) => name === 'ask_clarification')!.description).toBe(
        'Asks the user one question and shows the answers as buttons. It ends your turn. When you ask because the application does not have something, say that first. Name the choices in the question too.',
      )
    })
    await prompt()
  })
})

const asking = (input: object) => ({
  message: 'We have no tea. A latte?',
  options: [{ label: 'Yes, Tea', tool: 'order_place', input }, { label: 'No' }],
})

describe('a question of the agent', () => {
  test('is refused when an answer could not open its Flow, and can be put right', async () => {
    const { prompt, errors } = shopWith(async (call) => {
      expect(await call('ask_clarification', asking({ drink: 'tea' }))).toEqual({
        error: {
          code: 'INVALID_ENTITIES',
          message:
            'The answer "Yes, Tea" cannot open order_place, because its input does not fit. Correct it, or give the label alone.',
          issues: [expect.objectContaining({ path: 'drink' })],
        },
      })
      const corrected = asking({ drink: 'latte', unmatched: ['tea'], confidence: 0.4 })
      expect(await call('ask_clarification', corrected)).toEqual({ endsTurn: true })
    })
    const outputs = await prompt()
    expect(outputs.clarification).toEqual({
      message: 'We have no tea. A latte?',
      options: [
        { label: 'Yes, Tea', intentId: 'order.place', entities: { drink: 'latte' } },
        { label: 'No', text: 'No' },
      ],
    })
    expect(textsIn(outputs)).toEqual(['We have no tea. A latte?'])
    expect(errors).toEqual([])
  })

  test('ends what the agent says and does at once, also while another tool still works', async () => {
    const { promise, answer } = openAnswer()
    const { prompt, errors, client } = shopWith(async (call, turn) => {
      const searching = turn.runTool('search', {}, () => promise)
      await call('ask_clarification', { message: 'Which one?' })
      // The turn goes on until the search has ended
      expect(turn.signal.aborted).toBe(false)
      turn.write('It is on its way!')
      await expect(turn.runTool('count', {}, () => 1)).rejects.toThrow(
        'You asked the user a question',
      )
      answer('found')
      await searching
    })
    const outputs = await prompt()
    expect(textsIn(outputs)).toEqual(['Which one?'])
    expect(client.getState().toolCalls.map(({ name, status }) => [name, status])).toEqual([
      ['search', 'done'],
      ['ask_clarification', 'done'],
    ])
    expect(errors).toEqual([])
  })

  test('a failure while another tool still works is reported, and the question stands', async () => {
    const { prompt, errors } = shopWith(async (call, turn) => {
      void turn.runTool('search', {}, () => openAnswer().promise)
      await call('ask_clarification', { message: 'Which one?' })
      throw new Error('the model is gone')
    })
    const outputs = await prompt()
    expect(textsIn(outputs)).toEqual(['Which one?'])
    expect(errorsIn(outputs)).toEqual([])
    expect(errors).toMatchObject([{ error: { cause: new Error('the model is gone') } }])
  })

  test('ends the turn, though the agent goes on', async () => {
    const { promise } = openAnswer()
    const { prompt, errors } = shopWith(async (call, turn) => {
      turn.write('Let me see.')
      await call('ask_clarification', { message: 'Which one?' })
      expect(turn.signal.aborted).toBe(true)
      turn.write('It is on its way!')
      expect(await call('order_place')).toEqual({
        error: {
          code: 'INVALID_TRANSITION',
          message:
            'You asked the user a question. Wait for the answer before you do anything else.',
        },
        endsTurn: true,
      })
      await expect(turn.runTool('search', {}, async () => 'found')).rejects.toThrow(
        'You asked the user a question',
      )
      await promise
    })
    const outputs = await prompt()
    expect(textsIn(outputs)).toEqual(['Let me see.', 'Which one?'])
    expect(outputs.calls.map(({ name, status }) => [name, status])).toEqual([
      ['ask_clarification', 'done'],
    ])
    expect(errors).toEqual([])
  })
})

describe('an agent without an SDK, as in the README', () => {
  test('calls its model until there is nothing more to do', async () => {
    const callModel = vi
      .fn<Parameters<typeof ownAgent>[0]>()
      .mockResolvedValueOnce({
        text: 'One moment.',
        calls: [
          { id: 'c1', name: 'order_place', input: withFit('order_place', { drink: 'latte' }) },
          { id: 'c2', name: 'nothing_like_it', input: {} },
        ],
      })
      .mockResolvedValueOnce({ text: 'Please confirm.', calls: [] })
    const { client, flow, texts } = createShopClient({ agent: ownAgent(callModel) })
    await client.prompt('a latte')
    expect(flow('order.place').state).toBe('review')
    expect(texts()).toEqual(['One moment.', 'Please confirm.'])
    expect(callModel.mock.lastCall![0].entries).toMatchObject([
      { role: 'user', text: expect.stringContaining('a latte') },
      { role: 'assistant' },
      { role: 'tool', callId: 'c1', result: { flow: { status: 'open' } } },
      { role: 'tool', callId: 'c2', result: { error: expect.any(String) } },
    ])
  })
})
