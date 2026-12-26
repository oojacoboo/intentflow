import { createAgUiClient } from '@intentflow/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { loadFonts } from '../components/fonts.ts'
// oxlint-disable-next-line import/no-unassigned-import -- a style sheet has nothing to assign
import '../components/styles.css'
import { definitions } from '../flows/index.ts'
import { connectAgent, readHealth } from './agent.ts'
import { App } from './app.tsx'
import { createRecorder } from './inspector/recorder.ts'
import { currentThreadId } from './thread.ts'

loadFonts()
const health = await readHealth()
const agent = connectAgent()
const client = createAgUiClient({ agent, flows: definitions, threadId: currentThreadId() })
const recorder = createRecorder({ agent, client, definitions })

createRoot(document.querySelector('#root')!).render(
  <StrictMode>
    <App client={client} recorder={recorder} health={health} />
  </StrictMode>,
)
