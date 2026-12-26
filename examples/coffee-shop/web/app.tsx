import {
  FlowHost,
  IntentFlowProvider,
  type FlowClient,
  type FlowHostContainerProps,
} from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { useState } from 'react'
import { CloseButton } from '../components/close-button.tsx'
import { ShopMark } from '../components/marks.tsx'
import { components } from '../flows/index.ts'
import type { Health } from '../server/app.ts'
import { hasModel } from './agent.ts'
import { useAsides } from './answers.ts'
import { useComposer } from './composer.ts'
import { Conversation } from './conversation.tsx'
import { Inspector } from './inspector/inspector.tsx'
import type { Recorder } from './inspector/recorder.ts'
import { openAsides } from './kept-asides.ts'
import { PromptBox } from './prompt-box.tsx'
import { SuggestionList } from './suggestion-list.tsx'

export interface AppProps {
  client: FlowClient
  recorder: Recorder
  /** Who answers, when the server said so */
  health?: Health
}

const unknownDescription = "keywords, because the shop's server does not answer"

export function App({ client, recorder, health }: AppProps) {
  const [isInspecting, setIsInspecting] = useState(() => matchMedia('(min-width: 64rem)').matches)
  const [asides, asideStore] = useAsides(client, openAsides)
  const [composerState, composer] = useComposer(client, asideStore.noteStop)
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
          <div>
            <h1>Friendly Face</h1>
            <p>Orders for pickup</p>
          </div>
          <button
            type="button"
            className="inspector-toggle"
            aria-expanded={isInspecting}
            aria-controls="inspector"
            onClick={() => setIsInspecting(!isInspecting)}
          >
            Under the Hood
          </button>
        </header>
        <main>
          <Conversation asides={asides} onChoose={asideStore.choose}>
            <SuggestionList composer={composer} state={composerState} hasModel={hasModel(health)} />
          </Conversation>
          <PromptBox composer={composer} state={composerState} />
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
