import {
  FlowHost,
  IntentFlowProvider,
  type FlowClient,
  type FlowHostContainerProps,
} from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { useEffect, useState } from 'react'
import { CloseButton } from '../components/close-button.tsx'
import { ShopMark } from '../components/marks.tsx'
import { components } from '../flows/index.ts'
import type { Health } from '../server/app.ts'
import { followCancellations } from './after-cancelling.ts'
import { hasModel } from './agent.ts'
import { useAsides } from './answers.ts'
import { useComposer } from './composer.ts'
import { forgetChoices } from './collapse-choices.ts'
import { Conversation } from './conversation.tsx'
import { Inspector } from './inspector/inspector.tsx'
import type { Recorder } from './inspector/recorder.ts'
import { openAsides } from './kept-asides.ts'
import { NewChatButton } from './new-chat-button.tsx'
import { PromptBox } from './prompt-box.tsx'
import { SuggestionList } from './suggestion-list.tsx'

export interface AppProps {
  client: FlowClient
  recorder: Recorder
  /** Who answers, when the server said so */
  health?: Health
}

const unknownDescription = "keywords, because the shop's server does not answer"

/** Whether the inspector has room beside the conversation, as in app.css */
const hasRoomBeside = () => matchMedia('(min-width: 64rem)').matches

export function App({ client, recorder, health }: AppProps) {
  const [isInspecting, setIsInspecting] = useState(hasRoomBeside)
  const [chat, setChat] = useState(1)
  const [asides, asideStore] = useAsides(client, openAsides)
  const [composerState, composer] = useComposer(client, asideStore.noteStop)
  useEffect(() => followCancellations(client), [client])

  function startNewChat(): void {
    void composer.startNewChat()
    forgetChoices()
    setChat(chat + 1)
    if (!hasRoomBeside()) setIsInspecting(false)
  }

  const answeredBy = (
    <p className="mode-note">
      Answered by <Description text={health?.description ?? unknownDescription} />
    </p>
  )
  return (
    <IntentFlowProvider client={client} registry={components}>
      <div className="app" data-inspecting={isInspecting || undefined}>
        <header className="masthead">
          <ShopMark />
          <div className="shop-name">
            <h1>Friendly Face</h1>
            <p>Orders for pickup</p>
          </div>
          <div className="masthead-buttons">
            <NewChatButton state={composerState} onStart={startNewChat} />
            <button
              type="button"
              aria-expanded={isInspecting}
              aria-controls="inspector"
              onClick={() => setIsInspecting(!isInspecting)}
            >
              Under <span>the Hood</span>
            </button>
          </div>
        </header>
        <main>
          <Conversation key={chat} asides={asides} onChoose={asideStore.choose}>
            <SuggestionList composer={composer} state={composerState} hasModel={hasModel(health)} />
          </Conversation>
          <PromptBox composer={composer} state={composerState} chat={chat} />
          {answeredBy}
        </main>
        <aside id="inspector" aria-label="Under the Hood" hidden={!isInspecting}>
          {/* A low window has no room for it below the conversation */}
          {answeredBy}
          <Inspector recorder={recorder} />
        </aside>
      </div>
      <FlowHost container={ShopOverlay} filter={({ displayMode }) => displayMode !== 'inline'} />
    </IntentFlowProvider>
  )
}

/** `FlowContainer` with the shop's own button. The rest of its look is in components/overlay.css */
const ShopOverlay = (props: FlowHostContainerProps) => (
  <FlowContainer {...props} closeButton={CloseButton} />
)

/** Text with commands between backticks */
const Description = ({ text }: { text: string }) =>
  text
    .split('`')
    .map((part, position) => (position % 2 === 1 ? <code key={part}>{part}</code> : part))
