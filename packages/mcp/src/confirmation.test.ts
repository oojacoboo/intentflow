import type { FlowDefinition, FlowSnapshot } from '@intentflow/core'
import type { ServerContext } from '@modelcontextprotocol/server'
import { expect, test } from 'vitest'
import { createConfirmation } from './confirmation.ts'
import { createSigner } from './signer.ts'
import { createThreads } from './threads.ts'

test('a yes counts only in the thread of its question, also for an anonymous user who has two', async () => {
  const signer = createSigner()
  const confirmation = createConfirmation(signer, createThreads(signer))
  const snapshot = { instanceId: 'order-1', title: 'Order', revision: 3, props: {} } as FlowSnapshot
  const event = { type: 'CONFIRM' }
  const flow = { events: { CONFIRM: null } } as unknown as FlowDefinition
  const ask = (threadId: string, mcpReq: object) =>
    confirmation.ofEvent(
      { flow, snapshot, event, threadId },
      {
        session: {},
        capabilities: { elicitation: { form: {} } },
        context: { mcpReq } as ServerContext,
      },
    )
  const asked = await ask('mcp_anonymous_1', {})
  if (asked.type !== 'question') throw new Error('The user was not asked')
  const { requestState } = asked.result
  const answer = {
    inputResponses: { confirm: { action: 'accept', content: { confirm: true } } },
    requestState: () => requestState,
  }
  await expect(ask('mcp_anonymous_2', answer)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  expect(await ask('mcp_anonymous_1', answer)).toMatchObject({
    type: 'confirmed',
    threadId: 'mcp_anonymous_1',
    revision: 3,
  })
})
