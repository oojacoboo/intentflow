// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { isReplaced, joinNeighbours, type Neighbour, type News } from './neighbours.ts'

const flow = (instanceId: string, fields: Partial<Neighbour> = {}): Neighbour => ({
  instanceId,
  intentId: 'order.place',
  openedAt: '2026-01-01T09:00:00.000Z',
  ...fields,
})
const later = { openedAt: '2026-01-01T09:00:01.000Z' }

beforeEach(() => localStorage.clear())
afterEach(() => vi.unstubAllGlobals())

test('one is replaced by the one that names it, or a newer one with its key', () => {
  const own = flow('b', { instanceKey: 'A1' })
  const byOther = (other: Neighbour) => isReplaced(own, [own, other])
  expect(byOther(flow('a', { replaces: 'b', openedAt: '2020-01-01T00:00:00.000Z' }))).toBe(true)
  expect(byOther(flow('c', { replaces: 'x', ...later }))).toBe(false)
  expect(byOther(flow('a', { instanceKey: 'A1', ...later }))).toBe(true)
  expect(byOther(flow('a', { instanceKey: 'A2', ...later }))).toBe(false)
  expect(byOther(flow('a', { instanceKey: 'A1', intentId: 'order.track', ...later }))).toBe(false)
  expect(byOther(flow('c', { instanceKey: 'A1', openedAt: '2020-01-01T00:00:00.000Z' }))).toBe(
    false,
  )
  // Of two with one time the later id counts as the newer one, for both of them
  expect(byOther(flow('c', { instanceKey: 'A1' }))).toBe(true)
  expect(byOther(flow('a', { instanceKey: 'A1' }))).toBe(false)
  expect(isReplaced(flow('a'), [flow('a'), flow('b', later)])).toBe(false)
})

test('the list goes by time, and holds the 50 latest', () => {
  const neighbours = joinNeighbours('shop', () => {})
  neighbours.open(flow('late', { openedAt: '2027-01-01T00:00:00.000Z' }))
  for (let index = 0; index < 60; index += 1) {
    const openedAt = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString()
    neighbours.open(flow(`flow-${index}`, { openedAt }))
  }
  neighbours.leave()
  const another = joinNeighbours('shop', () => {})
  const ids = another.list().map(({ instanceId }) => instanceId)
  expect(ids).toHaveLength(50)
  expect(ids[0]).toBe('flow-11')
  expect(ids.at(-1)).toBe('late')
  another.close('late')
  expect(another.list().at(-1)?.instanceId).toBe('flow-59')
  expect(joinNeighbours('another shop', () => {}).list()).toEqual([])
})

test('hears of a Flow that opens and closes in another view', async () => {
  vi.stubGlobal('localStorage', undefined)
  const onNews = vi.fn<(news: News) => void>()
  const listening = joinNeighbours('shop', onNews)
  const speaking = joinNeighbours('shop', () => {})
  speaking.open(flow('a'))
  await vi.waitFor(() => expect(onNews).toHaveBeenCalledTimes(1))
  expect(listening.list()).toEqual([flow('a')])
  speaking.close('a')
  await vi.waitFor(() => expect(onNews).toHaveBeenCalledTimes(2))
  expect(listening.list()).toEqual([])
  listening.leave()
  speaking.open(flow('b'))
  await new Promise((resolve) => {
    setTimeout(resolve, 50)
  })
  expect(onNews).toHaveBeenCalledTimes(2)
  speaking.leave()
})

test('a list or a message that it cannot read counts as none', async () => {
  localStorage.setItem('intentflow.neighbours:shop', '[{"instanceId": 7}]')
  const onNews = vi.fn<(news: News) => void>()
  const neighbours = joinNeighbours('shop', onNews)
  expect(neighbours.list()).toEqual([])
  const stranger = new BroadcastChannel('intentflow.neighbours:shop')
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a channel has one origin
  stranger.postMessage('hello')
  // From a newer version
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  stranger.postMessage({ painted: { record: 'order', id: '1001' } })
  await new Promise((resolve) => {
    setTimeout(resolve, 50)
  })
  expect(onNews).not.toHaveBeenCalled()
  stranger.close()
  neighbours.leave()
})

test('carries what a Flow is about, and the news that a record has changed', async () => {
  const about = { record: 'order', id: '1001' }
  const onNews = vi.fn<(news: News) => void>()
  const listening = joinNeighbours('shop', onNews)
  const speaking = joinNeighbours('shop', () => {})
  speaking.open(flow('a'))
  speaking.open(flow('a', { about }))
  speaking.change(about)
  speaking.close('a')
  await vi.waitFor(() => expect(onNews).toHaveBeenCalledTimes(4))
  expect(onNews.mock.calls.map(([news]) => news)).toEqual([
    { opened: flow('a') },
    { opened: flow('a', { about }) },
    { changed: about },
    { closed: 'a' },
  ])
  speaking.open(flow('b', { about }))
  listening.leave()
  speaking.leave()
  // A view that is drawn later has it from the list, where no change is written down
  const another = joinNeighbours('shop', () => {})
  expect(another.list()).toEqual([flow('b', { about })])
  another.leave()
})
