/** Runs work under a name one at a time, in the order it was asked for */
export type Lock = <Result>(name: string, work: () => Promise<Result>) => Promise<Result>

export function createLock(): Lock {
  const lastByName = new Map<string, Promise<unknown>>()

  return async (name, work) => {
    const previous = lastByName.get(name) ?? Promise.resolve()
    const running = previous.then(work)
    const settled = running.catch(() => {})
    lastByName.set(name, settled)
    try {
      return await running
    } finally {
      if (lastByName.get(name) === settled) lastByName.delete(name)
    }
  }
}
