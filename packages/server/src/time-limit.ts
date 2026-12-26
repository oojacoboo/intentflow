import { FlowError } from '@intentflow/core'

/** The longest delay a timer can hold; it runs out at once with a longer one */
const maximumDelay = 2 ** 31 - 1

/** Throws a RangeError unless a timer can wait that long; `Infinity` stands for no timer */
export function assertDelay(name: string, milliseconds: number): void {
  if (milliseconds === Infinity || (milliseconds > 0 && milliseconds <= maximumDelay)) return
  throw new RangeError(`${name} must be between 1 and ${maximumDelay}, or Infinity`)
}

export interface TimeLimitOptions {
  /** `Infinity` for no limit */
  milliseconds: number
  /** What is running, for the application's log */
  name: string
  /** Ends the signal early; the work itself decides whether to stop */
  signal?: AbortSignal
  /** Called when the work succeeds after its time was up, so its result was not used */
  onLate?: (error: FlowError) => void
}

/** Runs work with a signal; throws TIMEOUT and aborts the signal when it takes too long */
export async function withTimeLimit<Result>(
  { milliseconds, name, signal, onLate }: TimeLimitOptions,
  work: (signal: AbortSignal) => Result | Promise<Result>,
): Promise<Result> {
  const limit = new AbortController()
  const running = (async () =>
    work(signal ? AbortSignal.any([signal, limit.signal]) : limit.signal))()
  if (!Number.isFinite(milliseconds)) return running

  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = timedOut(`${name} did not finish within ${milliseconds} ms`)
      reject(error)
      limit.abort(error)
      running.then(
        () =>
          onLate?.(timedOut(`${name} finished after its ${milliseconds} ms; its result is lost`)),
        () => {},
      )
    }, milliseconds)
  })
  try {
    return await Promise.race([running, expired])
  } finally {
    clearTimeout(timer)
  }
}

function timedOut(cause: string): FlowError {
  return new FlowError('TIMEOUT', 'This took too long. Please try again.', {
    cause: new Error(cause),
  })
}
