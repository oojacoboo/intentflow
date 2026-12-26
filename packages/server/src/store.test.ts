import { expect, test } from 'vitest'
import { createMemoryStore, type InstanceRecord } from './index.ts'

const start = Date.parse('2026-01-01T00:00:00Z')

function record(changes: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    instanceId: 'one',
    intentId: 'order.place',
    threadId: 'thread-1',
    revision: 1,
    machine: { value: 'review' },
    props: { drinks: ['latte'] },
    status: 'active',
    displayMode: 'inline',
    dismissable: true,
    processedEvents: [],
    createdAt: new Date(start).toISOString(),
    updatedAt: new Date(start).toISOString(),
    expiresAt: new Date(start + 1000).toISOString(),
    ...changes,
  }
}

test('update is a compare-and-set on the revision', async () => {
  const store = createMemoryStore({ now: () => start })
  await store.create(record())
  await expect(store.update(record({ revision: 2 }), 1)).resolves.toBe(true)
  await expect(store.update(record({ revision: 2 }), 1)).resolves.toBe(false)
  await expect(store.update(record({ instanceId: 'unknown' }), 1)).resolves.toBe(false)
  expect((await store.get('one'))?.revision).toBe(2)
})

test('records are copies', async () => {
  const store = createMemoryStore({ now: () => start })
  const original = record()
  await store.create(original)
  original.props.drinks = []
  const read = await store.get('one')
  read!.props.drinks = ['changed']
  expect((await store.get('one'))?.props).toEqual({ drinks: ['latte'] })
})

test('refuses a second record with the same id', async () => {
  const store = createMemoryStore({ now: () => start })
  await store.create(record())
  await expect(store.create(record())).rejects.toThrow('already exists')
})

test('expired records are gone', async () => {
  let time = start
  const store = createMemoryStore({ now: () => time })
  await store.create(record())
  await store.create(record({ instanceId: 'two', expiresAt: new Date(start + 5000).toISOString() }))
  time = start + 1000
  await expect(store.get('one')).resolves.toBeUndefined()
  await expect(store.update(record({ revision: 2 }), 1)).resolves.toBe(false)
  expect((await store.listByThread('thread-1')).map(({ instanceId }) => instanceId)).toEqual([
    'two',
  ])
  // A long-lived process sweeps the rest when something new is stored
  time = start + 60_000
  await store.create(record({ expiresAt: new Date(time + 1000).toISOString() }))
  expect(await store.listByThread('thread-1')).toHaveLength(1)
})

test('lists one thread and deletes', async () => {
  const store = createMemoryStore({ now: () => start })
  await store.create(record())
  await store.create(record({ instanceId: 'two', threadId: 'thread-2' }))
  expect((await store.listByThread('thread-2')).map(({ instanceId }) => instanceId)).toEqual([
    'two',
  ])
  await store.delete('two')
  expect(await store.listByThread('thread-2')).toEqual([])
})
