import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
} from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { createRoot } from 'react-dom/client'
import { PlaceOrder } from './place-order.tsx'

const client = createAgUiClient({ url: '/agent' })
const registry = createClientRegistry({ 'order.place': PlaceOrder })

createRoot(document.querySelector('#root')!).render(
  <IntentFlowProvider client={client} registry={registry}>
    <FlowHost container={FlowContainer} />
  </IntentFlowProvider>,
)
