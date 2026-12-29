// @vitest-environment happy-dom
import { IntentFlowProvider } from '@intentflow/react'
import { act, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { components } from '../../flows/index.ts'
import { modelAgent } from '../../server/agent.ts'
import { scriptedModel } from '../../server/scripted-model.ts'
import { openServer, shopUrl, type CoffeeShopOptions } from '../../server/testing.ts'
import { connectShop } from '../agent.ts'
import { Inspector } from './inspector.tsx'

function openInspector(options: CoffeeShopOptions = {}) {
  const { client, recorder } = connectShop({
    url: shopUrl,
    fetch: openServer(options).fetch,
    health: {
      status: 'ok',
      agent: options.model ? 'anthropic' : 'keywords',
      description: 'a stand-in',
    },
  })
  render(
    <IntentFlowProvider client={client} registry={components}>
      <Inspector recorder={recorder} />
    </IntentFlowProvider>,
  )
  return client
}

/** What is said of the thing that happened last */
const newest = () => {
  const [entry] = within(screen.getByRole('region', { name: 'What Happened' })).getAllByRole(
    'group',
  )
  return within(entry!)
}
/** The value beside a name */
const fact = (name: string) => newest().getByText(name).nextElementSibling?.textContent

test('a press without a request says so, with the state before and after', async () => {
  const client = openInspector()
  await act(() => client.invoke('order.place', { lines: [{ item: 'latte' }] }))
  const { instanceId } = client.getState().flows[0]!
  await act(() => client.send(instanceId, { type: 'CHANGE_SIZE', size: 'large' }))
  expect(fact('Requests')).toBe('No request')
  expect(fact('State')).toBe('reviewing → reviewing')
  expect(fact('Payload')).toBe('{"size":"large"}')

  await act(() => client.send(instanceId, 'CONFIRM'))
  // The order, and then what the shop has of it
  expect(fact('Requests')).toBe("2 requests to the shop's API")
  const request = newest().getByRole('list', { name: 'Requests' })
  expect(request.textContent).toMatch(/^POST \/api\/orders 201Idempotency key ./)
})

test('a judgement shows its confidence, the minimum and what had no place', async () => {
  const client = openInspector()
  await act(() => client.prompt('a large latte and a frappe'))
  expect(fact('Intent')).toBe('order.place')
  expect(fact('Confidence')).toMatch(/^[01]\.\d\d, of at least 0\.50$/)
  expect(fact('Unmatched')).toBe('frappe')
  expect(fact('Outcome')).toBe('Asked first')
  expect(fact('Requests')).toBe('No request')
})

test('a message to a model lists its requests, and the tools with what they answered', async () => {
  const client = openInspector({ model: (connect) => modelAgent(scriptedModel(), connect) })
  await act(() => client.prompt('a large latte'))
  expect(fact('Requests')).toBe("2 requests to the model's endpoint, 1 request to the shop's API")
  expect(await newest().findByText('Asked for order_place')).toBeDefined()
  const [call] = within(newest().getByRole('list', { name: 'Tool Calls' })).getAllByRole('listitem')
  expect(call?.textContent).toMatch(/^order_place Done.*"size": "large"/s)
})

test('Clear empties the list, and the open Flows stay', async () => {
  const client = openInspector()
  await act(() => client.invoke('menu.browse'))
  await userEvent.click(screen.getByRole('button', { name: 'Clear' }))
  expect(screen.getByText('Say something to the shop first.')).toBeDefined()
  expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
  expect(screen.getByRole('article', { name: 'menu.browse' })).toBeDefined()
})
