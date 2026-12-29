import type { FlowClient, FlowClientOptions } from './client-types.ts'
import { createConversation, type Conversation } from './conversation.ts'
import { createKeeper } from './storage.ts'

/** Holds the Flows of one user and runs them. Failures land in the state; no method rejects */
export function createFlowClient(options: FlowClientOptions): FlowClient {
  const { storage, storageKey = 'intentflow' } = options
  // Replaced, never changed, so that a listener may subscribe or unsubscribe while others are called
  let listeners: readonly (() => void)[] = []
  let conversations = 1
  let conversation = begin(conversations)
  const keeper =
    storage &&
    createKeeper({
      storage,
      key: storageKey,
      collect: () => conversation.getKept(),
      report: (error, operation, record) => conversation.report(error, { operation, ...record }),
    })

  function begin(number: number): Conversation {
    return createConversation({
      ...options,
      number,
      onChange: tellListeners,
      // The new conversation may show it as it was before
      onLateChange: (about) => void conversation.refresh(about),
    })
  }

  function tellListeners(): void {
    keeper?.save()
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        reportListenerError(error)
      }
    }
  }

  conversation.start(keeper?.read(), () => keeper?.begin())

  return {
    getState: () => conversation.getState(),

    subscribe(listener) {
      // The same function may listen twice, and each of them ends by itself
      const entry = () => listener()
      listeners = [...listeners, entry]
      return () => {
        listeners = listeners.filter((other) => other !== entry)
      }
    },

    prompt: (text) => conversation.prompt(text),
    stop: () => conversation.stop(),
    invoke: (...given) => conversation.invoke(...given),
    send: (...given) => conversation.send(...given),
    dismiss: (...given) => conversation.dismiss(...given),
    refresh: (about) => conversation.refresh(about),
    getRecords: () => conversation.getRecords(),

    async clear() {
      conversation.end()
      conversations += 1
      conversation = begin(conversations)
      const forgotten = keeper?.forget()
      tellListeners()
      await forgotten
    },
  }
}

/** Lets the application's error handling see it, without failing the request or the listeners that follow */
function reportListenerError(error: unknown): void {
  // Not every runtime has it
  if (typeof reportError === 'function') reportError(error)
  else {
    queueMicrotask(() => {
      throw error
    })
  }
}
