// @vitest-environment node
import { createFlowClient } from '@intentflow/core/runtime'
import { lazy } from 'react'
import { renderToStaticMarkup, renderToString } from 'react-dom/server'
import { expect, test } from 'vitest'
import { createFakeClient } from './fake-client.test.fixture.ts'
import { FlowHost } from './flow-host.tsx'
import {
  useCollapsedFlows,
  useFlowProps,
  useFlowState,
  useIntentFlow,
  useRenderContext,
} from './hooks.ts'
import { orderSnapshot, type OrderFlow } from './order-flow.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'
import { shop } from './shop.test.fixture.ts'

function Order() {
  const { drink } = useFlowProps<OrderFlow>()
  const { value } = useFlowState<OrderFlow>()
  const { interactive } = useRenderContext()
  return <p>{`${drink}: ${value}${interactive ? ', interactive' : ''}`}</p>
}

const Status = () => useIntentFlow().status
const FirstOrder = () => (useCollapsedFlows().isCollapsed('order-1') ? 'collapsed' : 'open')

const registry = createClientRegistry({
  'order.place': Order,
  'order.track': lazy(async () => ({ default: Order })),
})

test('a Flow renders its snapshot without a browser', () => {
  expect(typeof document).toBe('undefined')
  const { client } = createFakeClient([orderSnapshot()])
  const html = renderToStaticMarkup(
    <IntentFlowProvider client={client} registry={registry}>
      <FlowHost />
    </IntentFlowProvider>,
  )
  expect(html).toBe('<p>Latte: review</p>')
})

test('a lazy component and an unknown intent do not throw', () => {
  const { client } = createFakeClient([
    orderSnapshot({ instanceId: 'lazy', intentId: 'order.track' }),
    orderSnapshot({ instanceId: 'unknown', intentId: 'order.cancel' }),
  ])
  const html = renderToString(
    <IntentFlowProvider client={client} registry={registry}>
      <FlowHost />
    </IntentFlowProvider>,
  )
  expect(html).toContain('cannot be shown here')
})

test('an older Flow is collapsed in static HTML too', () => {
  const { client } = createFakeClient([orderSnapshot(), orderSnapshot({ instanceId: 'order-2' })])
  const html = renderToStaticMarkup(
    <IntentFlowProvider client={client} registry={registry}>
      <FirstOrder />
    </IntentFlowProvider>,
  )
  expect(html).toBe('collapsed')
})

test('a client without a Flow renders empty', () => {
  const client = createFlowClient({ registry: shop })
  expect(
    renderToString(
      <IntentFlowProvider client={client} registry={registry}>
        <Status />
        <FlowHost />
      </IntentFlowProvider>,
    ),
  ).toBe('idle')
})
