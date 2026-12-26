import { expect, test } from 'vitest'
import {
  collect,
  createShopServer,
  customer,
  lastSnapshot,
  snapshotsIn,
  thread,
} from './testing/fixtures.ts'

const session = customer
const threadId = thread

test('a watch gets every change of a Flow in the thread from the call on, in order', async () => {
  const { flows, open, send } = createShopServer()
  const before = await open('order.place')
  const controller = new AbortController()
  const watched = flows.watch({ threadId, session, signal: controller.signal })

  await send(before.instanceId, { type: 'SET_SIZE', size: 'large' })
  await open('order.track', { orderId: '7' })
  await collect(flows.invoke({ intentId: 'menu.browse', session, threadId: 'another' }))
  await collect(
    flows.dismiss({ instanceId: before.instanceId, eventId: 'close', session, threadId }),
  )
  controller.abort()

  const outputs = await collect(watched)
  expect(snapshotsIn(outputs).map(({ intentId, status }) => [intentId, status])).toEqual([
    ['order.place', 'active'],
    ['order.track', 'active'],
    ['order.place', 'dismissed'],
  ])
  expect(lastSnapshot(outputs, 'order.place').context).toMatchObject({ size: 'large' })
})

test('a reader that waits is woken, and one that stops ends the watch', async () => {
  const { flows, open } = createShopServer()
  const watched = flows.watch({ threadId, session })[Symbol.asyncIterator]()
  const next = watched.next()
  await open('menu.browse')
  expect(await next).toMatchObject({ done: false, value: { type: 'flow' } })
  await watched.return?.()
  await open('menu.browse')
  expect(await watched.next()).toEqual({ done: true, value: undefined })
})

test('a watch ends while it waits, and one whose signal is aborted already is empty', async () => {
  const { flows } = createShopServer()
  const controller = new AbortController()
  const { signal } = controller
  const waiting = flows.watch({ threadId, session, signal })[Symbol.asyncIterator]().next()
  controller.abort()
  expect(await waiting).toEqual({ done: true, value: undefined })
  expect(await collect(flows.watch({ threadId, session, signal }))).toEqual([])
})

test('nobody hears what another user does, or sees a Flow that is not for them', async () => {
  const { flows } = createShopServer()
  const controller = new AbortController()
  const { signal } = controller
  const byOther = flows.watch({ threadId, session: { userId: 'bob', roles: ['customer'] }, signal })
  const withoutRole = flows.watch({ threadId, session: { userId: 'ada' }, signal })
  await collect(flows.invoke({ intentId: 'order.place', session, threadId }))
  await collect(flows.invoke({ intentId: 'menu.browse', session: {}, threadId }))
  controller.abort()
  const intentsIn = async (outputs: typeof byOther) =>
    snapshotsIn(await collect(outputs)).map(({ intentId }) => intentId)
  expect(await intentsIn(byOther)).toEqual(['menu.browse'])
  expect(await intentsIn(withoutRole)).toEqual(['menu.browse'])
})

test('a watch gets the Flows of an agent, not what the agent did to them', async () => {
  const { flows } = createShopServer({
    agent: {
      async run({ tools, write }) {
        await tools.find(({ name }) => name === 'order_place')!.execute({ drink: 'latte' })
        await tools.find(({ name }) => name === 'menu_browse')!.execute({})
        write('Here you are.')
      },
    },
  })
  const controller = new AbortController()
  const { signal } = controller
  const watched = flows.watch({ threadId, session: { userId: 'ada' }, signal })
  await collect(flows.prompt({ text: 'a latte', session, threadId }))
  controller.abort()
  const outputs = await collect(watched)
  expect(outputs).toMatchObject([{ type: 'flow', snapshot: { intentId: 'menu.browse' } }])
  expect(JSON.stringify(outputs)).not.toContain('visa')
})

test('a watch that nobody reads ends by itself, and says so once', async () => {
  const { flows, open, send } = createShopServer()
  const { instanceId } = await open('order.place')
  const watched = flows.watch({ threadId, session })[Symbol.asyncIterator]()
  for (let count = 0; count < 1001; count += 1) {
    // oxlint-disable-next-line no-await-in-loop
    await send(instanceId, { type: 'SET_SIZE', size: 'large' })
  }
  await expect(watched.next()).rejects.toThrow('1000 changes waited for its reader')
  expect(await watched.next()).toEqual({ done: true, value: undefined })
})
