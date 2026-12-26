import type { FlowSnapshot } from '@intentflow/core'
import { vi } from 'vitest'
import type { FlowTransport } from './client.ts'
import { createFlowClient } from './flow-client.ts'

/** A client whose server is a mock, for tests that only look at what is rendered and asked for */
export function createFakeClient(snapshots: FlowSnapshot[] = [], transport?: FlowTransport) {
  const requests = vi.fn<FlowTransport>(transport ?? (async () => {}))
  return { ...createFlowClient(requests, { snapshots }), requests }
}
