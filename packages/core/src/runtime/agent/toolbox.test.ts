import { describe, expect, test, vi } from 'vitest'
import type { FlowRegistration } from '../../runtime.ts'
import { createShopClient, scriptedAgent, type Call } from '../testing/client.ts'
import { openAnswer, settled } from '../testing/engine.ts'
import { machineFlow, picking, seatRegistrations, waitsFor } from '../testing/machines.ts'
import { counterRegistration, cupRegistration } from '../testing/registry.ts'

/** A shop with cups, whose agent does this for the message */
function cupsWith(run: (call: Call) => unknown, extraFlows: FlowRegistration[] = []) {
  const cup = cupRegistration()
  const { agent, verify } = scriptedAgent(async (call, turn) => {
    await run(call)
    turn.write('Done.')
  })
  const shop = createShopClient({ agent, extraFlows: [cup.registration, ...extraFlows] })
  return {
    ...shop,
    ...cup,
    prompt: async (text = 'a chai instead') => {
      await shop.client.prompt(text)
      verify()
      return shop.results()
    },
    ids: () => shop.client.getState().flows.map(({ instanceId }) => instanceId),
  }
}

const how =
  'Ask with ask_clarification. Give each answer that leads to a Flow its tool and the complete input for it, so that pressing it opens the Flow. That ends your turn.'

describe('replaces, from a model', () => {
  test('opens the new one first and closes the old one after it', async () => {
    let old = ''
    const { open, prompt, client, feed, flow } = cupsWith((call) =>
      call('cup_fill', { drink: 'chai', replaces: old }),
    )
    old = (await open('cup.fill')).instanceId
    const seen: number[] = []
    client.subscribe(() => seen.push(client.getState().flows.length))
    const [result] = await prompt()
    expect(result).toMatchObject({
      flow: { status: 'open', data: { props: { drink: 'chai' } } },
      otherFlows: [{ instanceId: old, status: 'closed' }],
    })
    expect(result).not.toHaveProperty('notice')
    expect(feed()).toEqual(['> a chai instead', '[cup.fill filling]', 'Done.'])
    expect(flow('cup.fill').instanceId).not.toBe(old)
    // Nobody ever saw none
    expect(new Set(seen)).toEqual(new Set([1]))
  })

  test('a new one that cannot open leaves the old one', async () => {
    let old = ''
    const { open, prompt, shop, ids } = cupsWith((call) => call('menu_browse', { replaces: old }))
    old = (await open('cup.fill')).instanceId
    shop.readMenu = () => {
      throw new Error('no menu')
    }
    expect(await prompt()).toMatchObject([{ error: { code: 'HYDRATION_FAILED' } }])
    expect(ids()).toEqual([old])
  })

  test('an unknown one opens nothing, and the open ones are named', async () => {
    const { open, prompt, ids } = cupsWith((call) => call('cup_fill', { replaces: 'nowhere' }))
    const { instanceId } = await open('cup.fill')
    const [result] = await prompt()
    expect(result).toEqual({
      error: {
        code: 'INSTANCE_NOT_FOUND',
        message: 'This is no longer available. Use the instanceId of a Flow that is open.',
      },
      otherFlows: [expect.objectContaining({ instanceId, status: 'open' })],
    })
    expect(ids()).toEqual([instanceId])
  })

  test('a finished one stays, and the result says so', async () => {
    let old = ''
    const { open, send, prompt, feed } = cupsWith((call) => call('cup_fill', { replaces: old }))
    old = (await open('order.place')).instanceId
    await send(old, 'CONFIRM')
    const [result] = await prompt()
    expect(result).toMatchObject({
      flow: { status: 'open' },
      notice:
        '"Place Order" is finished, so it stays where it is, and this one opened beside it. Tell the user so in a few words.',
    })
    expect(feed()).toEqual(['> a chai instead', '[cup.fill filling]', 'Done.'])
  })

  test('one with a handler at work stays, and nothing opens', async () => {
    const { registration, work } = counterRegistration()
    let old = ''
    const { open, send, prompt, ids } = cupsWith(
      (call) => call('cup_fill', { replaces: old }),
      [registration],
    )
    old = (await open('counter.run')).instanceId
    const saving = send(old, 'SAVE')
    expect(await prompt()).toMatchObject([
      {
        error: {
          code: 'INVALID_TRANSITION',
          message:
            'Nothing was opened, because "Counter" is being worked on right now. Tell the user, and wait for how it ends.',
        },
        flow: { instanceId: old },
      },
    ])
    expect(ids()).toEqual([old])
    work.finish()
    await saving
  })

  test('a child stays, and nothing opens', async () => {
    let child = ''
    const { open, send, prompt, flow } = cupsWith((call) => call('cup_fill', { replaces: child }))
    const { instanceId } = await open('order.place')
    await send(instanceId, 'ADD_ITEM')
    child = flow('menu.browse').instanceId
    expect(await prompt()).toMatchObject([
      {
        error: {
          code: 'INVALID_TRANSITION',
          message:
            'Nothing was opened, because "Browse Menu" belongs to another Flow and cannot be replaced by itself. Change it with send_event.',
        },
        flow: { instanceId: child },
      },
    ])
    expect(flow('menu.browse').instanceId).toBe(child)
  })

  test('takes one that the user has not seen, because closing it sets nothing off', async () => {
    let order = ''
    const { open, promptBefore, find, results } = cupsWith((call) =>
      call('cup_fill', { replaces: order }),
    )
    await promptBefore(async () => {
      order = (await open('order.place')).instanceId
    })
    expect(results()).toMatchObject([{ flow: { status: 'open' } }])
    expect(find('order.place')).toBeUndefined()
  })

  test('is judged after the reading', async () => {
    const { prompt } = cupsWith((call) =>
      call('cup_fill', { replaces: 'nowhere', unmatched: ['honey'] }),
    )
    const [result] = await prompt()
    expect(result?.error).toMatchObject({
      code: 'NEEDS_CLARIFICATION',
      message: expect.stringContaining(`\n\n${how}`),
    })
  })
})

/** Asks a question with one answer */
const asking = (option: object) => (call: Call) =>
  call('ask_clarification', { message: 'This one?', options: [{ label: 'Yes', ...option }] })

describe('an answer with replaces', () => {
  test('closes the open Flow, and nothing closes before the answer', async () => {
    let old = ''
    const { open, prompt, client, ids, flow } = cupsWith((call) =>
      call('ask_clarification', {
        message: 'We have no honey. A plain chai?',
        options: [
          {
            label: 'A Chai',
            tool: 'cup_fill',
            input: { drink: 'chai', replaces: old, unmatched: ['honey'], confidence: 0.4 },
          },
        ],
      }),
    )
    old = (await open('cup.fill')).instanceId
    await prompt('a chai with honey instead')
    expect(ids()).toEqual([old])

    const [option] = client.getState().clarification!.options!
    expect(option).toEqual({
      label: 'A Chai',
      intentId: 'cup.fill',
      entities: { drink: 'chai' },
      replaces: old,
    })
    await client.invoke(option!.intentId!, option!.entities, { replaces: option!.replaces })
    expect(ids()).toEqual([flow('cup.fill').instanceId])
    expect(ids()).not.toEqual([old])
    expect(client.getState().clarification).toBeUndefined()
  })

  test('that names no open Flow is not asked, and the open ones are named', async () => {
    const { open, prompt, client } = cupsWith(
      asking({ tool: 'cup_fill', input: { replaces: 'nowhere' } }),
    )
    const { instanceId } = await open('cup.fill')
    expect(await prompt()).toMatchObject([
      {
        error: { code: 'INSTANCE_NOT_FOUND' },
        otherFlows: [{ instanceId, status: 'open' }],
      },
    ])
    expect(client.getState().clarification).toBeUndefined()
  })

  test('that names a child is not asked', async () => {
    let child = ''
    const { open, send, prompt, flow, client } = cupsWith((call) =>
      asking({ tool: 'cup_fill', input: { replaces: child } })(call),
    )
    await send((await open('order.place')).instanceId, 'ADD_ITEM')
    child = flow('menu.browse').instanceId
    expect(await prompt()).toMatchObject([
      {
        error: {
          code: 'INVALID_TRANSITION',
          message:
            'Nothing was opened, because "Browse Menu" belongs to another Flow and cannot be replaced by itself. Change it with send_event.',
        },
        flow: { instanceId: child },
      },
    ])
    expect(client.getState().clarification).toBeUndefined()
  })

  test('that opens a Flow which needs another one is asked only while that is open', async () => {
    const { open, prompt, client } = cupsWith(asking({ tool: 'order_rush' }))
    expect(await prompt()).toMatchObject([
      {
        error: {
          code: 'INVALID_TRANSITION',
          message: 'This is possible only while "Place Order" is open.',
        },
      },
    ])
    expect(client.getState().clarification).toBeUndefined()
    await open('order.place')
    await prompt()
    expect(client.getState().clarification).toMatchObject({ options: [{ intentId: 'order.rush' }] })
  })

  test('a pressed answer whose Flow is gone opens all the same', async () => {
    const { open, client, ids } = cupsWith(() => {})
    const { instanceId } = await open('cup.fill')
    await client.dismiss(instanceId)
    await client.invoke('cup.fill', { drink: 'chai' }, { replaces: instanceId })
    expect(ids()).toHaveLength(1)
    expect(client.getState().errors).toEqual({})
  })
})

test('a model that changes the order may not confirm it in the same answer', async () => {
  let order = ''
  const { open, prompt, flow, shop, errors } = cupsWith(async (call) => {
    const change = { event: 'SET_SIZE', payload: { size: 'large' } }
    await call('send_event', { instanceId: order, ...change })
    await call('send_event', { instanceId: order, event: 'CONFIRM' })
  })
  order = (await open('order.place')).instanceId
  const [changed, refused] = await prompt('make it large and place it')
  expect(changed).toMatchObject({ flow: { data: { context: { size: 'large' } } } })
  expect(refused).toMatchObject({
    error: {
      code: 'PERMISSION_DENIED',
      message:
        'Nothing was sent. The user has not seen "Place Order" as it is now, so only they can do this. Ask them to look at it and to confirm, and end your turn.',
    },
  })
  expect(flow('order.place')).toMatchObject({ state: 'review', context: { size: 'large' } })
  expect(shop.placed).toEqual([])
  expect(errors).toEqual([])
})

test('an event that waits for the handler of the user is refused when that has changed the Flow', async () => {
  const { registration, work } = counterRegistration()
  let counter = ''
  const { open, send, prompt, flow, client } = cupsWith(
    async (call) => {
      const calling = call('send_event', { instanceId: counter, event: 'SAVE' })
      work.finish()
      await calling
    },
    [registration],
  )
  counter = (await open('counter.run')).instanceId
  const saving = send(counter, 'SAVE')
  // Written after the press, so the Flow is as the user saw it
  expect(await prompt()).toMatchObject([{ error: { code: 'STATE_CONFLICT' } }])
  expect(await saving).toBe(true)
  expect(work.calls).toHaveLength(1)
  expect(flow('counter.run').status).toBe('active')
  expect(client.getState().errors).toEqual({})
})

test('an answer that comes when the user has stopped it opens nothing', async () => {
  const { promise, answer } = openAnswer()
  const { client, shop, results } = cupsWith((call) => call('menu_browse'))
  shop.readMenu = () => promise.then(() => ({ drinks: [] }))
  const prompted = client.prompt('the menu')
  await Promise.resolve()
  const stopped = client.stop()
  await prompted
  answer(undefined)
  await stopped
  expect(client.getState()).toMatchObject({ flows: [], errors: {}, status: 'idle' })
  expect(results()).toMatchObject([{ error: { code: 'SERVICE_UNAVAILABLE' } }])
})

describe('what the user does while a call waits is judged when its turn comes', () => {
  const conflict = [{ error: { code: 'STATE_CONFLICT' } }]

  test('a Flow that opened during a hydrator does not close for the new one', async () => {
    const release = vi.fn<() => void>()
    const { promise, answer } = openAnswer()
    const { open, prompt, find } = cupsWith(
      (call) => call('gift_choose'),
      [
        ...seatRegistrations(release, { displayMode: 'modal' }),
        machineFlow('gift.choose', picking, { displayMode: 'modal', hydrate: () => promise }),
      ],
    )
    const prompted = prompt()
    await settled()
    await open('seat.hold')
    answer(undefined)
    expect(await prompted).toMatchObject(conflict)
    expect(find('gift.choose')).toBeUndefined()
    expect(find('seat.pick')).toBeDefined()
    expect(release).not.toHaveBeenCalled()
  })

  test('nor for a child that an event opened', async () => {
    const release = vi.fn<() => void>()
    const { promise, answer } = openAnswer()
    let box = ''
    const { open, prompt, find, flow } = cupsWith(
      (call) => call('send_event', { instanceId: box, event: 'PICK' }),
      [
        ...seatRegistrations(release, { displayMode: 'modal' }),
        machineFlow('box.make', {
          idle: { on: { PICK: 'asking' } },
          asking: waitsFor('gift.choose', 'idle'),
        }),
        machineFlow('gift.choose', picking, { displayMode: 'modal', hydrate: () => promise }),
      ],
    )
    box = (await open('box.make')).instanceId
    const prompted = prompt()
    await settled()
    await open('seat.hold')
    answer(undefined)
    await prompted
    expect(find('gift.choose')).toBeUndefined()
    expect(flow('box.make').state).toBe('idle')
    expect(find('seat.pick')).toBeDefined()
    expect(release).not.toHaveBeenCalled()
  })

  test.each([
    ['send_event', { event: 'PICK' }],
    ['dismiss_flow', {}],
  ])('%s does not act on a parent that changed', async (name, input) => {
    const release = vi.fn<() => void>()
    const { promise, answer } = openAnswer()
    let child = ''
    const { open, send, prompt, flow } = cupsWith(
      (call) => call(name, { instanceId: child, ...input }),
      seatRegistrations(release, { onNote: () => promise }),
    )
    const { instanceId } = await open('seat.hold')
    child = flow('seat.pick').instanceId
    const noting = send(instanceId, 'NOTE')
    const prompted = prompt()
    await settled()
    answer(undefined)
    await noting
    expect(await prompted).toMatchObject(conflict)
    expect(flow('seat.pick').state).toBe('picking')
    expect(release).not.toHaveBeenCalled()
  })
})
