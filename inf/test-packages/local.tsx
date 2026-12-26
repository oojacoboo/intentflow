import { createFlowClient, keywordMatcher } from '@intentflow/core/runtime'
import { createClientRegistry, FlowHost, IntentFlowProvider } from '@intentflow/react'
import { FlowContainer } from '@intentflow/ui'
import { createRoot } from 'react-dom/client'
import { PlaceOrder } from './place-order.tsx'
import { createShop } from './registry.ts'

/** A page that needs no server: keywords find the Flow, and its handler runs here */
const client = createFlowClient({ registry: createShop(), matcher: keywordMatcher() })
const registry = createClientRegistry({ 'order.place': PlaceOrder })

createRoot(document.querySelector('#root')!).render(
  <IntentFlowProvider client={client} registry={registry}>
    <button type="button" onClick={() => void client.prompt('Order a mocha')}>
      Order a Mocha
    </button>
    <FlowHost container={FlowContainer} />
  </IntentFlowProvider>,
)
