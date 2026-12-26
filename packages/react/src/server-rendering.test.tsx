// @vitest-environment node
import { lazy } from 'react'
import { renderToStaticMarkup, renderToString } from 'react-dom/server'
import { expect, test } from 'vitest'
import { createAgUiClient } from './agui-client.ts'
import { createFlowClient } from './flow-client.ts'
import { FlowHost } from './flow-host.tsx'
import { useFlowProps, useFlowState, useIntentFlow, useRenderContext } from './hooks.ts'
import { orderSnapshot, type OrderFlow } from './order-flow.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'

function Order() {
  const { drink } = useFlowProps<OrderFlow>()
  const { value } = useFlowState<OrderFlow>()
  const { interactive } = useRenderContext()
  return <p>{`${drink}: ${value}${interactive ? ', interactive' : ''}`}</p>
}

const Status = () => useIntentFlow().status

const registry = createClientRegistry({
  'order.place': Order,
  'order.track': lazy(async () => ({ default: Order })),
})

test('a Flow renders its snapshot without a browser', () => {
  expect(typeof document).toBe('undefined')
  const { client } = createFlowClient(async () => {}, { snapshots: [orderSnapshot()] })
  const html = renderToStaticMarkup(
    <IntentFlowProvider client={client} registry={registry}>
      <FlowHost />
    </IntentFlowProvider>,
  )
  expect(html).toBe('<p>Latte: review</p>')
})

test('a lazy component and an unknown intent do not throw', () => {
  const { client } = createFlowClient(async () => {}, {
    snapshots: [
      orderSnapshot({ instanceId: 'lazy', intentId: 'order.track' }),
      orderSnapshot({ instanceId: 'unknown', intentId: 'order.cancel' }),
    ],
  })
  const html = renderToString(
    <IntentFlowProvider client={client} registry={registry}>
      <FlowHost />
    </IntentFlowProvider>,
  )
  expect(html).toContain('cannot be shown here')
})

test('a client that has not connected yet renders empty', () => {
  const client = createAgUiClient({ url: 'https://agent.test/' })
  expect(
    renderToString(
      <IntentFlowProvider client={client} registry={registry}>
        <Status />
        <FlowHost />
      </IntentFlowProvider>,
    ),
  ).toBe('idle')
})
