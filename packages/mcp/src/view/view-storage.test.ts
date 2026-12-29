// @vitest-environment jsdom
import { createFlowEngine, type FlowRecord } from '@intentflow/core/runtime'
import type { App } from '@modelcontextprotocol/ext-apps'
import { beforeEach, expect, test, vi } from 'vitest'
import { ada, createCoffeeShop } from '../coffee.test.fixture.ts'
import { createViewStorage } from './view-storage.ts'

/** A view in a host that keeps what `viewState` allows, or that has no view state */
function createApp(viewState?: { maxBytes: number; readOnly?: boolean }, kept?: unknown) {
  const setViewState = vi.fn<(state: unknown) => Promise<void>>(async () => {})
  const app = {
    getHostCapabilities: () => ({ ...(viewState && { viewState }) }),
    getHostContext: () => ({ viewState: kept }),
    setViewState,
  }
  return { app: app as unknown as App, setViewState }
}

async function createRecords(id: string): Promise<FlowRecord[]> {
  const { registry } = createCoffeeShop()
  const engine = createFlowEngine({ registry, session: ada, generateId: () => id })
  await engine.open({ intentId: 'order.place', entities: { drink: 'latte' } })
  return engine.getRecords()
}

beforeEach(() => localStorage.clear())

test('`localStorage` holds the 20 Flows that were saved last', async () => {
  const { app } = createApp()
  const records = await createRecords('order')
  const save = (index: number) => createViewStorage(app, `order-${index}`).save({ records })
  for (let index = 0; index < 20; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- in their order
    await save(index)
  }
  // One that changed again counts as new, and does not take a second place
  await save(0)
  await save(20)
  const load = (index: number) => createViewStorage(app, `order-${index}`).load()
  expect(load(1)).toBeUndefined()
  expect(load(0)).toEqual({ records })
  expect(load(2)).toEqual({ records })
  expect(load(20)).toEqual({ records })
})

test('what the host keeps is taken for the Flow it is about, and nothing else', async () => {
  const records = await createRecords('order-1')
  const viewState = { maxBytes: 100_000 }
  const { app, setViewState } = createApp(viewState)
  await createViewStorage(app, 'order-1').save({ records })
  const kept = setViewState.mock.calls[0]?.[0] as object
  const load = (state: unknown, instanceId = 'order-1') =>
    createViewStorage(createApp(viewState, state).app, instanceId).load()
  expect(load(kept)).toEqual({ records })
  expect(load(kept, 'order-2')).toBeUndefined()
  expect(load({ ...kept, version: 2 })).toBeUndefined()
  expect(load({ ...kept, records: [{ instanceId: 7 }] })).toBeUndefined()
  expect(load(null)).toBeUndefined()
  expect(load(undefined)).toBeUndefined()
  expect(localStorage).toHaveLength(0)
})

test('the host gets no more bytes than it takes, and nothing when it only reads', async () => {
  const records = await createRecords('bestellung-für-ö')
  const id = 'bestellung-für-ö'
  const size = new TextEncoder().encode(
    JSON.stringify({ version: 1, instanceId: id, records }),
  ).length
  const save = async (viewState: { maxBytes: number; readOnly?: boolean }) => {
    const { app, setViewState } = createApp(viewState)
    await createViewStorage(app, id).save({ records })
    return setViewState.mock.calls.length
  }
  expect(await save({ maxBytes: size })).toBe(1)
  expect(await save({ maxBytes: size - 1 })).toBe(0)
  expect(await save({ maxBytes: size, readOnly: true })).toBe(0)
})

test('a host that refuses to keep something is no fault of the Flow', async () => {
  const report = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { app, setViewState } = createApp({ maxBytes: 100_000 })
  setViewState.mockRejectedValue(new Error('No'))
  await createViewStorage(app, 'order-1').save({ records: await createRecords('order-1') })
  expect(report).toHaveBeenCalledTimes(1)
  report.mockRestore()
})
