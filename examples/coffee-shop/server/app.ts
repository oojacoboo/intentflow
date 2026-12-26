import { createAgentHandler, type FlowServer } from '@intentflow/server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { ChosenAgent } from './agent.ts'
import { localOnly } from './local-only.ts'
import { resolveDemoSession } from './session.ts'

const oneMegabyte = 1024 * 1024

/** What the shop's web page shows about whoever answers */
export interface Health {
  status: 'ok'
  /** The value of INTENTFLOW_AGENT */
  agent: ChosenAgent['name']
  description: string
}

/** The endpoint of the shop's web page, over AG-UI */
export function createApp({
  flows,
  chosen: { name, description },
}: {
  flows: FlowServer
  chosen: ChosenAgent
}) {
  const agent = createAgentHandler(flows, { resolveSession: resolveDemoSession })
  const app = new Hono()
  app.use(localOnly)
  app.get('/health', (context) => context.json<Health>({ status: 'ok', agent: name, description }))
  app.all('/agent', bodyLimit({ maxSize: oneMegabyte }), (context) => agent(context.req.raw))
  return app
}
