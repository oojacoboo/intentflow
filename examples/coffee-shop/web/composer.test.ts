import type { FlowClient } from '@intentflow/react'
import { expect, test, vi } from 'vitest'
import { openCoffeeShop } from '../server/testing.ts'
import { createComposer } from './composer.ts'

/** A composer while an answer is written, whose client stops only when the test says so */
function openAnswering() {
  const { client } = openCoffeeShop()
  const listeners = new Set<() => void>()
  let isAnswering = true
  let finishStop: (() => void) | undefined
  const prompt = vi.fn<FlowClient['prompt']>(async () => {})
  const change = (next: boolean) => {
    isAnswering = next
    for (const listener of listeners) listener()
  }
  const onStop = vi.fn<() => void>()
  const composer = createComposer(
    {
      ...client,
      getState: () => ({ ...client.getState(), isAnswering }),
      subscribe(listener) {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      },
      prompt,
      stop: () => new Promise<void>((resolve) => (finishStop = resolve)),
      clear: async () => change(false),
    },
    onStop,
  )
  composer.subscribe(() => {})
  return { composer, prompt, onStop, finishStop: () => finishStop?.() }
}

const nothing = { text: '', isWaiting: false, isStopping: false }

test('a message that waits for the answer is not sent into a new chat', async () => {
  const { composer, prompt } = openAnswering()
  composer.write('and a cake')
  composer.send()
  expect(composer.getState().isWaiting).toBe(true)
  await composer.startNewChat()
  expect(composer.getState()).toEqual(nothing)
  expect(prompt).not.toHaveBeenCalled()
})

test('a stop that ends after that says nothing in the new chat', async () => {
  const { composer, prompt, onStop, finishStop } = openAnswering()
  const stopping = composer.stop()
  expect(composer.getState().isStopping).toBe(true)
  await composer.startNewChat()
  expect(composer.getState()).toEqual(nothing)
  composer.suggest('Show the Menu')
  expect(prompt).toHaveBeenCalledExactlyOnceWith('Show the Menu')
  composer.write('a latte')
  finishStop()
  await stopping
  expect(onStop).not.toHaveBeenCalled()
  expect(composer.getState()).toEqual({ ...nothing, text: 'a latte' })
})
