import { afterEach, expect, test, vi } from 'vitest'

const getRandomValues = vi.hoisted(() => vi.fn<(array: Uint8Array) => Uint8Array>())
vi.mock('expo-crypto', () => ({ getRandomValues }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

test.for([undefined, {}])('installs what React Native is missing in %s', async (crypto) => {
  vi.stubGlobal('crypto', crypto)
  await import('./random-values.ts')
  expect(globalThis.crypto).toEqual({ getRandomValues })
})

test('leaves one that is there', async () => {
  const own = vi.fn<(array: Uint8Array) => Uint8Array>()
  vi.stubGlobal('crypto', { getRandomValues: own })
  await import('./random-values.ts')
  expect(globalThis.crypto).toEqual({ getRandomValues: own })
})
