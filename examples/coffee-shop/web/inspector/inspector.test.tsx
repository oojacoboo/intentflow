// @vitest-environment happy-dom
import { createAgUiClient, IntentFlowProvider } from '@intentflow/react'
import { createLocalAgent, type FlowAgent } from '@intentflow/server'
import { act, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { components, definitions } from '../../flows/index.ts'
import { createCoffeeShopFlows } from '../../server/registry.ts'
import { demoSession } from '../../server/session.ts'
import { createShop } from '../../shop/shop.ts'
import { Inspector } from './inspector.tsx'
import { createRecorder } from './recorder.ts'

/** Begins an answer, and says nothing until it is stopped */
const silentAgent: FlowAgent = {
  run: ({ signal }) =>
    new Promise((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    }),
}

test('an answer that was stopped before its first word is not called an answer', async () => {
  const flows = createCoffeeShopFlows({ agent: silentAgent, shop: createShop() })
  const agent = createLocalAgent(flows, { session: demoSession() })
  const client = createAgUiClient({ agent, flows: definitions })
  const recorder = createRecorder({ agent, client, definitions })
  render(
    <IntentFlowProvider client={client} registry={components}>
      <Inspector recorder={recorder} />
    </IntentFlowProvider>,
  )
  let answered: Promise<void> | undefined
  act(() => {
    answered = client.prompt('hello')
  })
  expect(await screen.findByText('None yet')).toBeDefined()
  await act(async () => {
    await vi.waitFor(() => expect(recorder.getState().prompt).toMatchObject({ isAgent: true }))
    await client.stop()
    await answered
  })
  expect(screen.getByText('None, stopped before an answer')).toBeDefined()
})
