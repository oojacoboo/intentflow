interface Place {
  start: () => void
  isBehindFailure: boolean
}

interface Line {
  /** What has its turn after the work that runs now */
  places: Place[]
  /** Who waits for the end of the line, without a turn in it */
  onlookers: (() => void)[]
}

export type Lock = ReturnType<typeof createLock>

/** Runs work under a name one at a time, in the order it was asked for */
export function createLock() {
  const lines = new Map<string, Line>()

  return {
    isBusy: (name: string): boolean => lines.has(name),

    /** With nothing before it, the work starts within this call. It hears whether something before it called `fail` */
    async run<Result>(
      name: string,
      work: (isBehindFailure: boolean) => Promise<Result>,
    ): Promise<Result> {
      const line = lines.get(name)
      const place: Place = { start: () => {}, isBehindFailure: false }
      if (line) {
        await new Promise<void>((resolve) => {
          place.start = resolve
          line.places.push(place)
        })
      } else {
        lines.set(name, { places: [], onlookers: [] })
      }
      try {
        return await work(place.isBehindFailure)
      } finally {
        leave(name)
      }
    },

    /**
     * Resolves when nothing runs or waits under a name any more
     *
     * Something else may have started by the time that the caller goes on, so it has to look again.
     */
    async whenFree(name: string): Promise<void> {
      const line = lines.get(name)
      if (line) await new Promise<void>((resolve) => line.onlookers.push(resolve))
    },

    /** Tells the work that waits under a name now that what it was built on did not happen */
    fail(name: string): void {
      for (const place of lines.get(name)?.places ?? []) place.isBehindFailure = true
    },
  }

  function leave(name: string): void {
    const line = lines.get(name)
    const next = line?.places.shift()
    if (next) {
      next.start()
      return
    }
    lines.delete(name)
    for (const resolve of line?.onlookers ?? []) resolve()
  }
}
