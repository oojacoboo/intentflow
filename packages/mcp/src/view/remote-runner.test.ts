import type { App } from '@modelcontextprotocol/ext-apps'
import { expect, test, vi } from 'vitest'
import type { ViewMeta } from '../ui-protocol.ts'
import { createRemoteRunner } from './remote-runner.ts'

const meta: ViewMeta = {
  token: 'token',
  records: [],
  handles: { 'order.place': ['CONFIRM', 'done.*'], 'menu.browse': ['done.picked'] },
  readOnly: ['menu.browse'],
  server: 'shop',
}

test('has the handlers that the result names, also one for every end of a child', () => {
  const runner = createRemoteRunner(
    { callServerTool: vi.fn<App['callServerTool']>() } as unknown as App,
    meta,
  )
  const handles = (intentId: string, type: string) => runner.handles(intentId, type)
  expect(handles('order.place', 'CONFIRM')).toBe(true)
  expect(handles('order.place', 'done.dismissed')).toBe(true)
  expect(handles('order.place', 'SET_NOTE')).toBe(false)
  expect(handles('menu.browse', 'done.picked')).toBe(true)
  expect(handles('menu.browse', 'done.dismissed')).toBe(false)
  expect(handles('order.track', 'REFRESH')).toBe(false)
  expect(runner.isReadOnly('menu.browse')).toBe(true)
  expect(runner.isReadOnly('order.place')).toBe(false)
})

test('waits for the host as long as Claude does, and no longer than the Flow', async () => {
  const callServerTool = vi.fn<App['callServerTool']>(async () => ({
    content: [],
    structuredContent: { result: { props: {}, openedAt: '2026-01-01T09:00:00.000Z' } },
  }))
  const runner = createRemoteRunner({ callServerTool } as unknown as App, meta)
  const { signal } = new AbortController()
  const request = { intentId: 'order.place', entities: {}, unmatched: [] }
  expect(await runner.hydrate(request, signal)).toEqual({
    props: {},
    openedAt: '2026-01-01T09:00:00.000Z',
  })
  expect(callServerTool).toHaveBeenCalledWith(
    {
      name: 'flow_ui_run',
      arguments: { viewToken: 'token', type: 'hydrate', intentId: 'order.place', entities: {} },
    },
    { signal, timeout: 240_000 },
  )
})

test('asks the server for a record, which it may not have', async () => {
  const callServerTool = vi.fn<App['callServerTool']>()
  const runner = createRemoteRunner({ callServerTool } as unknown as App, meta)
  const { signal } = new AbortController()
  const read = () => runner.read?.({ intentId: 'order.place', id: '1001' }, signal)
  const answerWith = (structuredContent: Record<string, unknown>) =>
    callServerTool.mockResolvedValueOnce({ content: [], structuredContent })

  answerWith({ result: { value: { id: '1001' } } })
  expect(await read()).toEqual({ id: '1001' })
  expect(callServerTool).toHaveBeenCalledWith(
    {
      name: 'flow_ui_run',
      arguments: { viewToken: 'token', type: 'read', intentId: 'order.place', id: '1001' },
    },
    { signal, timeout: 240_000 },
  )
  answerWith({ result: {} })
  expect(await read()).toBeUndefined()
  // What a server from before there were records says
  const message = 'This could not be read.'
  answerWith({
    error: { code: 'INVALID_MESSAGE', message, category: 'validation', recoverable: false },
  })
  await expect(read()).rejects.toMatchObject({ code: 'INVALID_MESSAGE', message })
})
