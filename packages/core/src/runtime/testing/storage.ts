import type { FlowStorage } from '../../runtime.ts'

export type Answers = 'at once' | 'with a promise'

/** A storage that outlasts the client, as that of a page or of an app */
export function memory(answers: Answers = 'at once') {
  const texts = new Map<string, string>()
  const written: string[] = []
  const later = <Value>(value: Value) => (answers === 'at once' ? value : Promise.resolve(value))
  const storage: FlowStorage = {
    getItem: (key) => later(texts.get(key) ?? null),
    setItem: (key, text) => {
      texts.set(key, text)
      written.push(text)
      return later(undefined)
    },
    removeItem: (key) => {
      texts.delete(key)
      return later(undefined)
    },
  }
  return { storage, texts, written }
}
