import AsyncStorage from '@react-native-async-storage/async-storage'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { connect } from './connection.ts'

const fetch = vi.hoisted(() => vi.fn<(url: string, init: RequestInit) => Promise<Response>>())
vi.mock('expo/fetch', () => ({ fetch }))

beforeEach(async () => {
  fetch.mockReset()
  await AsyncStorage.clear()
})

afterEach(() => vi.unstubAllGlobals())

const healthy = (agent: string) =>
  new Response(JSON.stringify({ status: 'ok', agent, description: agent }))
const asked = () => fetch.mock.calls.map(([url]) => url)

test('asks the endpoint of the server for a model, and follows no redirect', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // On a phone AG-UI sends nothing, unless it is told that this fetch hands back a redirect
  vi.stubGlobal('navigator', { product: 'ReactNative' })
  fetch.mockImplementation(async (url) =>
    url.endsWith('/health')
      ? healthy('anthropic')
      : new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }),
  )
  const client = await connect()
  await client.prompt('A latte, please')

  expect(asked()).toEqual(['http://localhost:4101/health', 'http://localhost:4101/agent'])
  const [, { method, redirect }] = fetch.mock.calls[1]!
  expect({ method, redirect }).toEqual({ method: 'POST', redirect: 'manual' })
  expect(client.getState().errors['']).toBeDefined()
})

test('matches keywords in the app when the server has no model', async () => {
  fetch.mockResolvedValue(healthy('keywords'))
  const client = await connect()
  await client.prompt('Show me the menu')
  expect(client.getState().flows.map(({ intentId }) => intentId)).toEqual(['menu.browse'])
  expect(asked()).toEqual(['http://localhost:4101/health'])
})

test.for([
  ['refuses', async () => new Response(null, { status: 403 })],
  ['cannot be reached', () => Promise.reject(new Error('fetch failed'))],
] as const)('matches keywords when the server %s', async ([, answer]) => {
  fetch.mockImplementation(answer)
  const client = await connect()
  await client.prompt('Show me the menu')
  expect(client.getState().flows).toHaveLength(1)
})

test('waits two seconds for a server that does not answer, and no longer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    fetch.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    let isConnected = false
    const connecting = connect().then(() => (isConnected = true))
    await vi.advanceTimersByTimeAsync(1900)
    expect(isConnected).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await connecting
    expect(isConnected).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})

test('is there once the storage has answered, and not before', async () => {
  fetch.mockResolvedValue(healthy('keywords'))
  const first = await connect()
  await first.prompt('Show me the menu')
  await vi.waitFor(async () => expect(await AsyncStorage.getItem('coffee-shop')).toContain('menu'))

  const kept = await AsyncStorage.getItem('coffee-shop')
  let answer: ((text: string | null) => void) | undefined
  vi.spyOn(AsyncStorage, 'getItem').mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  let isConnected = false
  const connecting = connect()
  void connecting.then(() => (isConnected = true))
  await vi.waitFor(() => expect(answer).toBeDefined())
  expect(isConnected).toBe(false)
  answer?.(kept)
  const { flows, messages } = (await connecting).getState()
  expect(flows.map(({ intentId }) => intentId)).toEqual(['menu.browse'])
  expect(messages.map(({ role }) => role)).toEqual(['user', 'flow'])
})

test('goes on in memory when the storage fails', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {})
  fetch.mockResolvedValue(healthy('keywords'))
  vi.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('No storage'))
  const client = await connect()
  await client.prompt('Show me the menu')
  expect(client.getState().flows).toHaveLength(1)
  expect(report).toHaveBeenCalled()
})
