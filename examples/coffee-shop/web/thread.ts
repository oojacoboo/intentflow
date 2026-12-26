const storageKey = 'coffee-shop.thread'

/** The conversation of this tab, which a reload goes on with */
export function currentThreadId(): string {
  const stored = sessionStorage.getItem(storageKey)
  if (stored) return stored
  // Unlike randomUUID, this also works on a plain http page that is not localhost
  const random = crypto.getRandomValues(new Uint8Array(16))
  const threadId = [...random].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  sessionStorage.setItem(storageKey, threadId)
  return threadId
}
