import { useIsNewChat, type ComposerState } from '@intentflow/coffee-shop/web/composer.ts'
import { announce } from '../components/accessibility.ts'
import { Button } from '../components/button.tsx'

export interface NewChatButtonProps {
  state: ComposerState
  onStart: () => void
}

/** Leaves the conversation for a new one. It keeps its place while there is nothing to leave */
export function NewChatButton({ state, onStart }: NewChatButtonProps) {
  const isNew = useIsNewChat(state)
  return (
    <Button
      variant="secondary"
      disabled={isNew}
      onPress={() => {
        onStart()
        announce('A new chat has started.')
      }}
    >
      New Chat
    </Button>
  )
}
