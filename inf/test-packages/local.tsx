import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
} from '@intentflow/react'
import { createLocalAgent } from '@intentflow/server'
import { FlowContainer } from '@intentflow/ui'
import { createRoot } from 'react-dom/client'
import { createShop } from './flow-server.ts'
import { PlaceOrder } from './place-order.tsx'

/** A page that runs its Flow server itself */
const client = createAgUiClient({
  agent: createLocalAgent(createShop(), { session: { userId: 'ada' } }),
})
const registry = createClientRegistry({ 'order.place': PlaceOrder })

createRoot(document.querySelector('#root')!).render(
  <IntentFlowProvider client={client} registry={registry}>
    <button type="button" onClick={() => void client.prompt('Order a mocha')}>
      Order a Mocha
    </button>
    <FlowHost container={FlowContainer} />
  </IntentFlowProvider>,
)
