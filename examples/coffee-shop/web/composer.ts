import { useIntentFlow, type FlowClient } from '@intentflow/react'
import { useState, useSyncExternalStore } from 'react'

export interface ComposerState {
  text: string
  /** Whether the text was sent off during an answer. It goes out after that, unless it is changed before */
  isWaiting: boolean
  isStopping: boolean
}

export type Composer = ReturnType<typeof createComposer>

/**
 * What the visitor writes, and when it goes out
 *
 * The next message waits for the answer to the one before, so the conversation reads in that order. `onStop` is
 * called once an answer has been stopped, before the next message goes out.
 */
export function createComposer(client: FlowClient, onStop: () => void) {
  let state: ComposerState = { text: '', isWaiting: false, isStopping: false }
  const listeners = new Set<() => void>()
  let chats = 1

  function update(changes: Partial<ComposerState>): void {
    state = { ...state, ...changes }
    for (const listener of listeners) listener()
  }

  const isBusy = () => state.isStopping || client.getState().isAnswering

  function sendWaiting(): void {
    if (!state.isWaiting || isBusy()) return
    const { text } = state
    update({ text: '', isWaiting: false })
    void client.prompt(text)
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      const unsubscribe = client.subscribe(sendWaiting)
      return () => {
        listeners.delete(listener)
        unsubscribe()
      }
    },

    write: (text: string) => update({ text, isWaiting: false }),

    send(): void {
      if (state.text.trim() === '') return
      update({ isWaiting: true })
      sendWaiting()
    },

    /** Sends a suggestion, unless the shop is still answering */
    suggest(suggestion: string): void {
      if (!isBusy()) void client.prompt(suggestion)
    },

    async stop(): Promise<void> {
      if (isBusy()) await stopAnswer()
    },

    /** Leaves the conversation for a new one, with nothing written yet. The shop keeps its orders */
    async startNewChat(): Promise<void> {
      chats += 1
      // First, or the text that waits for the answer would go out into the new chat
      update({ text: '', isWaiting: false, isStopping: false })
      await client.clear()
    },
  }

  async function stopAnswer(): Promise<void> {
    const chat = chats
    update({ isStopping: true })
    await client.stop()
    if (chat !== chats) return
    onStop()
    update({ isStopping: false })
    sendWaiting()
  }
}

export function useComposer(client: FlowClient, onStop: () => void): [ComposerState, Composer] {
  const [composer] = useState(() => createComposer(client, onStop))
  return [useSyncExternalStore(composer.subscribe, composer.getState, composer.getState), composer]
}

/** Whether there is nothing to leave: nothing was said, opened or written yet, and nothing is under way */
export function useIsNewChat({ text }: ComposerState): boolean {
  const { messages, flows, errors, status } = useIntentFlow()
  return (
    messages.length === 0 && flows.length === 0 && !errors[''] && status === 'idle' && text === ''
  )
}
