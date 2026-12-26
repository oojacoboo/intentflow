import { render } from '@testing-library/react'
import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { FlowClient } from './client.ts'
import { createFakeClient } from './fake-client.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'

const registry = createClientRegistry({})

const strict = (client: FlowClient, syncOnMount?: boolean) => (
  <StrictMode>
    <IntentFlowProvider client={client} registry={registry} syncOnMount={syncOnMount} />
  </StrictMode>
)

test('each client is synced once, also under StrictMode', async () => {
  const first = createFakeClient()
  const second = createFakeClient()
  const { rerender } = render(strict(first.client))
  rerender(strict(first.client))
  await first.client.sync()
  expect(first.requests).toHaveBeenCalledTimes(2)
  rerender(strict(second.client))
  await second.client.sync()
  expect(second.requests).toHaveBeenCalledTimes(2)
})

test('nothing is synced when syncOnMount is off', () => {
  const { client } = createFakeClient()
  render(strict(client, false))
  expect(client.getState().status).toBe('idle')
})

test('rendering alone starts no request', () => {
  const { client } = createFakeClient()
  renderToString(strict(client))
  expect(client.getState().status).toBe('idle')
})
