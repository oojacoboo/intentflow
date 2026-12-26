import { useIntentFlow } from '@intentflow/react'
import { useEffect, useRef } from 'react'
import { Button } from '../components/button.tsx'
import type { Composer, ComposerState } from './composer.ts'

export interface PromptBoxProps {
  composer: Composer
  state: ComposerState
}

/** Where the visitor writes */
export function PromptBox({ composer, state: { text, isWaiting } }: PromptBoxProps) {
  const { status, isAnswering } = useIntentFlow()
  const inputRef = useRef<HTMLInputElement>(null)

  const isRunning = status === 'running'

  // From here, or from a button that is gone now that the server has answered. A visitor who has moved
  // on to something else stays there
  useEffect(() => {
    if (isRunning) return
    const { activeElement } = document
    const isLeft =
      activeElement === document.body || activeElement?.closest('.composer, .suggestions')
    if (isLeft) returnFocus(inputRef.current)
  }, [isRunning])

  return (
    <div className="composer">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          composer.send()
        }}
      >
        <div className="message-field">
          <input
            ref={inputRef}
            aria-label="Message"
            placeholder="Two small cappuccinos, please"
            autoComplete="off"
            enterKeyHint="send"
            maxLength={500}
            value={text}
            onChange={(event) => composer.write(event.target.value)}
          />
          {isAnswering && (
            <button type="button" className="stop" onClick={() => void composer.stop()}>
              Stop
            </button>
          )}
        </div>
        <Button type="submit">Send</Button>
      </form>
      <output className="waiting">{isWaiting && 'Goes out when this answer is finished.'}</output>
    </div>
  )
}

/** Not on a touch screen, where focus would open the keyboard over the answer */
function returnFocus(input: HTMLInputElement | null): void {
  if (matchMedia('(pointer: fine)').matches) input?.focus({ preventScroll: true })
}
