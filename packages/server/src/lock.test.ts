import { expect, test } from 'vitest'
import { createLock } from './lock.ts'

test('runs work under one name in order, and other names at the same time', async () => {
  const lock = createLock()
  const log: string[] = []
  const work = (name: string, turns: number) => async () => {
    log.push(`${name} starts`)
    for (let turn = 0; turn < turns; turn += 1) await Promise.resolve()
    log.push(`${name} ends`)
  }
  await Promise.all([
    lock('a', work('first', 20)),
    lock('a', work('second', 1)),
    lock('b', work('other', 1)),
  ])
  expect(log).toEqual([
    'first starts',
    'other starts',
    'other ends',
    'first ends',
    'second starts',
    'second ends',
  ])
})

test('a failure reaches its own caller only', async () => {
  const lock = createLock()
  const failing = lock('a', () => Promise.reject(new Error('no')))
  const following = lock('a', async () => 'done')
  await expect(failing).rejects.toThrow('no')
  await expect(following).resolves.toBe('done')
})
