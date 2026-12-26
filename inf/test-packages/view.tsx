import { mountFlowView } from '@intentflow/mcp/view'
import { createClientRegistry } from '@intentflow/react'
import { orderFlow } from './order-flow.ts'
import { PlaceOrder } from './place-order.tsx'

/** The page that an MCP host shows. It has the definition of the Flow, and none of its handlers */
mountFlowView({
  flows: [orderFlow],
  registry: createClientRegistry({ 'order.place': PlaceOrder }),
})
