import { errorStatus, FlowError } from '@intentflow/core'
import { createAgentHandler } from '@intentflow/server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Shop } from '../shop/shop.ts'
import type { ChosenAgent } from './agent.ts'
import { createShopApi } from './api.ts'
import { localOnly } from './local-only.ts'
import type { ProgramRuns } from './program/runs.ts'
import { createProgramTools } from './program/tools.ts'
import { resolveDemoSession } from './session.ts'

const oneMegabyte = 1024 * 1024

/** What the shop's web page shows about whoever answers */
export interface Health {
  status: 'ok'
  /** The value of INTENTFLOW_AGENT */
  agent: ChosenAgent['name']
  description: string
}

export interface AppOptions {
  shop: Shop
  chosen: ChosenAgent
  /** The programs that answer on the page, which get its tools here */
  runs?: ProgramRuns
}

/** The shop's API, and the endpoint of the model that answers on its page */
export function createApp({ shop, chosen: { name, description, agent }, runs }: AppOptions) {
  const app = new Hono()
  app.use(localOnly)
  app.get('/health', (context) => context.json<Health>({ status: 'ok', agent: name, description }))
  app.use('/api/*', bodyLimit({ maxSize: oneMegabyte }))
  app.route('/api', createShopApi(shop))
  // Keywords are matched in the page, so without a model there is nothing to ask here
  if (agent) {
    const answer = createAgentHandler(agent, { resolveSession: resolveDemoSession })
    app.all('/agent', bodyLimit({ maxSize: oneMegabyte }), (context) => answer(context.req.raw))
  }
  if (runs) {
    const serveTools = createProgramTools(runs)
    app.all('/program-tools', (context) => serveTools(context.req.raw))
  }
  app.onError((thrown, context) => {
    if (thrown instanceof HTTPException) return thrown.getResponse()
    const error = FlowError.from(thrown)
    if (error.category === 'internal') console.error(thrown)
    return context.json(error.toPayload(), errorStatus(error.code) as ContentfulStatusCode)
  })
  return app
}
