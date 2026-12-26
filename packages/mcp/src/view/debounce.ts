const halfSecond = 500

/** Does the work once for several quick requests, half a second after the last one */
export function debounce(work: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined

  function run(): void {
    clearTimeout(timer)
    timer = undefined
    work()
  }

  return {
    request(): void {
      clearTimeout(timer)
      timer = setTimeout(run, halfSecond)
    },
    /** Does at once what is still to be done */
    flush(): void {
      if (timer !== undefined) run()
    },
  }
}
