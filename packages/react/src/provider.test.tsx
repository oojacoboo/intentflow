import { render } from '@testing-library/react'
import { StrictMode } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, test } from 'vitest'
import { createFakeClient } from './fake-client.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'

test('rendering asks nothing of the client, on a page and in static HTML', () => {
  const { client } = createFakeClient()
  const page = (
    <StrictMode>
      <IntentFlowProvider client={client} registry={createClientRegistry({})} />
    </StrictMode>
  )
  render(page)
  renderToString(page)
  for (const act of [client.prompt, client.stop, client.invoke, client.send, client.dismiss]) {
    expect(act).not.toHaveBeenCalled()
  }
})
