import type { FlowClient } from '@intentflow/react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { beforeEach, expect, test, vi } from 'vitest'
import { openChoices } from './collapse-choices.ts'

const key = 'coffee-shop.collapsed'

/** As much of a client as the choices read */
const clientWith = (...instanceIds: string[]) =>
  ({
    getState: () => ({ flows: instanceIds.map((instanceId) => ({ instanceId })) }),
  }) as unknown as FlowClient

beforeEach(() => AsyncStorage.clear())

test('drops what was chosen for a Flow that is gone', async () => {
  await AsyncStorage.setItem(key, JSON.stringify({ gone: false, first: false }))
  const { initial, keep } = await openChoices(clientWith('first', 'second'))
  expect(initial).toEqual({ gone: false, first: false })
  keep('second', true)
  await vi.waitFor(async () =>
    expect(JSON.parse((await AsyncStorage.getItem(key))!)).toEqual({ first: false, second: true }),
  )
})

test('the last of two quick choices is the one that is kept', async () => {
  const { keep } = await openChoices(clientWith('first'))
  const write = vi.spyOn(AsyncStorage, 'setItem')
  let finishFirst: (() => void) | undefined
  write.mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
  keep('first', false)
  keep('first', true)
  await vi.waitFor(() => expect(finishFirst).toBeDefined())
  // A device may finish two writes in either order, so the second waits for the first
  expect(write).toHaveBeenCalledTimes(1)
  finishFirst!()
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(key)).toBe('{"first":true}'))
})

test('starts without choices when what was kept cannot be read', async () => {
  await AsyncStorage.setItem(key, '{"first":')
  expect((await openChoices(clientWith('first'))).initial).toEqual({})
  vi.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('No storage'))
  expect((await openChoices(clientWith('first'))).initial).toEqual({})
})

test('goes on after a choice that could not be written', async () => {
  const { keep } = await openChoices(clientWith('first'))
  vi.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('The disk is full'))
  keep('first', false)
  keep('first', true)
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(key)).toBe('{"first":true}'))
})

test('has nothing after clear', async () => {
  const { keep, clear } = await openChoices(clientWith('first'))
  keep('first', true)
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(key)).toBe('{"first":true}'))
  clear()
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(key)).toBe('{}'))
})

test('has nothing after clear when a choice was still being written', async () => {
  const { keep, clear } = await openChoices(clientWith('first', 'second'))
  const { setItem } = AsyncStorage
  let finishFirst: (() => void) | undefined
  vi.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async (...given) => {
    await new Promise<void>((resolve) => (finishFirst = resolve))
    return setItem(...given)
  })
  keep('first', true)
  await vi.waitFor(() => expect(finishFirst).toBeDefined())
  keep('second', true)
  clear()
  finishFirst!()
  await vi.waitFor(async () => expect(await AsyncStorage.getItem(key)).toBe('{}'))
})
