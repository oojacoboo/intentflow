import { createFlowClient } from '@intentflow/core/runtime'
import { agUiAgent, createClientRegistry, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { createRoot } from 'react-dom/client'
import { PlaceOrder } from './place-order.tsx'
import { createShop } from './registry.ts'

/** A page that asks a model on a server, and runs its Flows itself */
const client = createFlowClient({ registry: createShop(), agent: agUiAgent({ url: '/agent' }) })
const registry = createClientRegistry({ 'order.place': PlaceOrder })

createRoot(document.querySelector('#root')!).render(
  <IntentFlowProvider client={client} registry={registry}>
    <FlowHost container={FlowContainer} />
  </IntentFlowProvider>,
)
