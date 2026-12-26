import type { ZodType } from 'zod'

/** Reads JSON from `localStorage`. Undefined where there is none, or the sandbox of the host has no storage */
export function readStored<Value>(key: string, schema: ZodType<Value>): Value | undefined {
  try {
    const text = localStorage.getItem(key)
    return text === null ? undefined : schema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** Does nothing where that is not possible */
export function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // The sandbox of the host may have no storage, or it is full
  }
}
