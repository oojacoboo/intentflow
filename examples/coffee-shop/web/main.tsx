import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { loadFonts } from '../components/fonts.ts'
// oxlint-disable-next-line import/no-unassigned-import -- a style sheet has nothing to assign
import '../components/styles.css'
import { connectShop, readHealth } from './agent.ts'
import { App } from './app.tsx'

loadFonts()
const health = await readHealth()
const { client, recorder } = connectShop({ health, storage: sessionStorage })

createRoot(document.querySelector('#root')!).render(
  <StrictMode>
    <App client={client} recorder={recorder} health={health} />
  </StrictMode>,
)
