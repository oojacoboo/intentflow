import { agUiAgent, createFlowClient } from '@intentflow/react'
import { shop } from './shop.test.fixture.ts'

export const client = createFlowClient({
  registry: shop,
  agent: agUiAgent({ url: '/agent' }),
})
