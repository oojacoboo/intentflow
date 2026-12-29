import { useState } from 'react'
import { useIsNewChat, type ComposerState } from './composer.ts'

export interface NewChatButtonProps {
  state: ComposerState
  onStart: () => void
}

/** Leaves the conversation for a new one. It keeps its place and its focus while there is nothing to leave */
export function NewChatButton({ state, onStart }: NewChatButtonProps) {
  const isNew = useIsNewChat(state)
  const [hasJustStarted, setHasJustStarted] = useState(false)
  if (hasJustStarted && !isNew) setHasJustStarted(false)
  return (
    <>
      <button
        type="button"
        aria-disabled={isNew}
        // The second press of a double click would take the focus from the message box
        onMouseDown={(event) => {
          if (isNew) event.preventDefault()
        }}
        onClick={() => {
          if (isNew) return
          onStart()
          setHasJustStarted(true)
        }}
      >
        New Chat
      </button>
      <output className="visually-hidden">{hasJustStarted && 'A new chat has started.'}</output>
    </>
  )
}
