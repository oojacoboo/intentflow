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
  const running = [lock.run('a', work('first', 20)), lock.run('a', work('second', 1))]
  // Within the call, so that a press shows at once
  expect(log).toEqual(['first starts'])
  expect([lock.isBusy('a'), lock.isBusy('b')]).toEqual([true, false])
  await Promise.all([...running, lock.run('b', work('other', 1))])
  expect(log).toEqual([
    'first starts',
    'other starts',
    'other ends',
    'first ends',
    'second starts',
    'second ends',
  ])
  expect(lock.isBusy('a')).toBe(false)
})

test('a failure reaches its own caller only', async () => {
  const lock = createLock()
  const failing = lock.run('a', () => Promise.reject(new Error('no')))
  const following = lock.run('a', async (isBehindFailure) => isBehindFailure)
  await expect(failing).rejects.toThrow('no')
  await expect(following).resolves.toBe(false)
})

test('what waits hears that the work before it failed, and what comes later does not', async () => {
  const lock = createLock()
  const first = lock.run('a', async () => {
    await Promise.resolve()
    lock.fail('a')
  })
  const waiting = lock.run('a', async (isBehindFailure) => isBehindFailure)
  await first
  const later = lock.run('a', async (isBehindFailure) => isBehindFailure)
  expect(await Promise.all([waiting, later])).toEqual([true, false])
})

test('two that wait for the end of the line do not keep each other waiting', async () => {
  const lock = createLock()
  const log: string[] = []
  const waitForEnd = async (name: string) => {
    while (lock.isBusy('a')) {
      // oxlint-disable-next-line no-await-in-loop -- as whoever takes the place of a Flow does
      await lock.whenFree('a')
    }
    log.push(name)
  }
  const work = lock.run('a', async () => {
    await Promise.resolve()
    log.push('work')
  })
  const onlookers = [waitForEnd('first'), waitForEnd('second')]
  const next = lock.run('a', async () => void log.push('next'))
  await Promise.all([work, ...onlookers, next])
  expect(log).toEqual(['work', 'next', 'first', 'second'])
})
