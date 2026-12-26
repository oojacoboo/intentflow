import type { Session } from '@intentflow/core'
import { createRegistry, defineHydrator } from '@intentflow/core/runtime'
import { expect, test, vi } from 'vitest'
import { ada, createCoffeeShop, orderFlow } from './coffee.test.fixture.ts'
import { createRefund } from './flows.test.fixture.ts'
import { createReplay } from './replay.ts'

const reading = { unmatched: [], confidence: 1 }

function startReplay(session: Session = ada) {
  const shop = createCoffeeShop()
  const call = new AbortController()
  const replay = createReplay({
    flow: orderFlow,
    registry: shop.registry,
    session,
    instanceId: 'order-1',
    isReadOnly: () => false,
    signal: call.signal,
    onError: () => {},
  })
  return { ...shop, replay, call }
}

test('nothing is ordered in a call that the host has given up', async () => {
  const { replay, call, charges } = startReplay()
  const { event, needsYes } = await replay.build(
    { drink: 'latte' },
    [{ event: 'CONFIRM' }],
    reading,
  )
  expect(needsYes).toBe(true)
  call.abort()
  await expect(replay.finish(event, reading)).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'The call was cancelled.',
  })
  expect(charges).toEqual([])
})

test('nor does a Flow open in one, or run the handler of its child', async () => {
  const { registrations, refund } = createRefund()
  const call = new AbortController()
  const [run, reason] = registrations
  const hydrate = vi.fn<() => Record<string, unknown>>(() => ({ order: 'A1' }))
  const registry = createRegistry({
    name: 'shop',
    version: '1.0.0',
    flows: [
      { ...run!, hydrator: defineHydrator({ flow: run!.flow, hydrate }) },
      {
        ...reason!,
        hydrator: defineHydrator({
          flow: reason!.flow,
          hydrate() {
            // The host gives up while the child is about to open
            call.abort()
            throw new Error('There is no reason today')
          },
        }),
      },
    ],
  })
  const start = () =>
    createReplay({
      flow: run!.flow,
      registry,
      session: ada,
      instanceId: 'refund-1',
      isReadOnly: () => false,
      signal: call.signal,
      onError: () => {},
    })
  await start().open({ order: 'A1' })
  expect(hydrate).toHaveBeenCalledTimes(1)
  expect(refund).not.toHaveBeenCalled()

  await expect(start().open({ order: 'A1' })).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    message: 'The call was cancelled.',
  })
  expect(hydrate).toHaveBeenCalledTimes(1)
})

test('a Flow has the id that it is given', async () => {
  const { replay } = startReplay()
  await replay.open({ drink: 'latte' })
  expect(replay.getSnapshots().map(({ instanceId }) => instanceId)).toEqual(['order-1'])
})
