import type { FlowSnapshot } from '@intentflow/core'
import { act, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { StrictMode, useState } from 'react'
import { expect, test } from 'vitest'
import { createFakeClient } from './fake-client.test.fixture.ts'
import { FlowHost, type FlowHostContainerProps, type FlowHostProps } from './flow-host.tsx'
import { createGate } from './gate.test.fixture.ts'
import { useFlow } from './hooks.ts'
import { orderSnapshot } from './order-flow.test.fixture.ts'
import { IntentFlowProvider } from './provider.tsx'
import { createClientRegistry } from './registry.ts'

const InstanceId = () => <p>{useFlow().instanceId}</p>
const registry = createClientRegistry({ 'order.place': InstanceId })

function renderHost(snapshots: FlowSnapshot[], props?: FlowHostProps) {
  const connected = createFakeClient(snapshots)
  render(
    <StrictMode>
      <IntentFlowProvider client={connected.client} registry={registry}>
        <FlowHost {...props} />
      </IntentFlowProvider>
    </StrictMode>,
  )
  return connected
}

const flow = (instanceId: string, changes?: Partial<FlowSnapshot>) =>
  orderSnapshot({ instanceId, ...changes })

const renderedIds = () => screen.queryAllByText(/^flow-/).map(({ textContent }) => textContent)

test('renders Flows in the order of the feed, whatever changes later', () => {
  const { put } = renderHost([flow('flow-b'), flow('flow-a')])
  expect(renderedIds()).toEqual(['flow-b', 'flow-a'])
  act(() => {
    put(flow('flow-c'))
    put(flow('flow-b', { revision: 2 }))
  })
  expect(renderedIds()).toEqual(['flow-b', 'flow-a', 'flow-c'])
  act(() => put(flow('flow-a', { revision: 2, status: 'dismissed' })))
  expect(renderedIds()).toEqual(['flow-b', 'flow-c'])
})

test('renders a child after its parent, also when it stands before it', () => {
  renderHost([
    flow('flow-grandchild', { parentInstanceId: 'flow-child' }),
    flow('flow-child', { parentInstanceId: 'flow-parent' }),
    flow('flow-other'),
    flow('flow-parent'),
    flow('flow-orphan', { parentInstanceId: 'gone' }),
  ])
  expect(renderedIds()).toEqual([
    'flow-other',
    'flow-parent',
    'flow-child',
    'flow-grandchild',
    'flow-orphan',
  ])
})

test('leaves out what the filter refuses', () => {
  renderHost(
    [
      flow('flow-inline'),
      flow('flow-modal', { displayMode: 'modal', parentInstanceId: 'flow-inline' }),
    ],
    { filter: ({ displayMode }) => displayMode !== 'inline' },
  )
  expect(renderedIds()).toEqual(['flow-modal'])
})

function Dialog(props: FlowHostContainerProps) {
  const { onDismiss, displayMode, dismissable, accessibilityLabel, instanceId, children } = props
  const [isClosing, setClosing] = useState(false)
  const close = async () => {
    setClosing(true)
    await onDismiss()
    setClosing(false)
  }
  return (
    <section aria-label={accessibilityLabel} aria-busy={isClosing} data-instance={instanceId}>
      <h2>{displayMode}</h2>
      {dismissable && (
        <button type="button" onClick={() => void close()}>
          Close
        </button>
      )}
      {children}
    </section>
  )
}

test('gives the container what it needs, and a promise that waits until the Flow has closed', async () => {
  const answer = createGate()
  const { client } = renderHost(
    [
      flow('flow-1', { displayMode: 'sheet' }),
      flow('flow-2', { title: 'Fixed', dismissable: false }),
    ],
    { container: Dialog },
  )
  client.dismiss.mockReturnValue(answer.opened)
  const dialog = screen.getByRole('region', { name: 'Place Order' })
  expect(dialog.dataset.instance).toBe('flow-1')
  expect(dialog.textContent).toBe('sheetCloseflow-1')
  expect(screen.getByRole('region', { name: 'Fixed' }).textContent).toBe('inlineflow-2')

  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(client.dismiss.mock.calls[0]?.[0]).toBe('flow-1')
  expect(dialog.getAttribute('aria-busy')).toBe('true')
  await act(async () => answer.open())
  expect(dialog.getAttribute('aria-busy')).toBe('false')
})

test('draws a child that has ended until it closes, and it cannot be dismissed meanwhile', () => {
  const child = flow('flow-child', { title: 'Question', parentInstanceId: 'flow-parent' })
  const { put, change } = renderHost(
    // The parent is rendered elsewhere
    [flow('flow-parent'), child, flow('flow-done', { title: 'Receipt', status: 'done' })],
    { container: Dialog, filter: ({ instanceId }) => instanceId !== 'flow-parent' },
  )
  const question = screen.getByRole('region', { name: 'Question' })
  expect(question.textContent).toBe('inlineCloseflow-child')
  // Its own handler is at work in its last state, and can still fail
  act(() => {
    put({ ...child, revision: 2, status: 'done' })
    change({ pending: { 'flow-child': ['SAVE'] } })
  })
  expect(question.textContent).toBe('inlineCloseflow-child')
  act(() => change({ pending: { 'flow-parent': ['done.saved'] } }))
  expect(screen.getByRole('region', { name: 'Question' })).toBe(question)
  expect(question.textContent).toBe('inlineflow-child')
  // One that nobody waits for is put away by the user
  expect(screen.getByRole('region', { name: 'Receipt' }).textContent).toBe('inlineCloseflow-done')
  act(() => put({ ...child, revision: 3, status: 'dismissed' }))
  expect(screen.queryByRole('region', { name: 'Question' })).toBeNull()
})
