import { errorStatus, FlowError } from '@intentflow/core'
import type { FlowMcpServerFactory } from '@intentflow/mcp'
import { createMcpHandler } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { localOnly } from '../server/local-only.ts'
import type { ProgramRuns } from '../server/program/runs.ts'
import { resolveDemoSession } from '../server/session.ts'

/** The MCP server over HTTP, for programs on this computer */
export function createMcpApp(mcp: FlowMcpServerFactory, runs?: ProgramRuns) {
  const handler = createMcpHandler(mcp)
  const app = new Hono()
  app.use(localOnly)
  app.get('/health', (context) => context.json({ status: 'ok' }))
  app.all('/mcp', (context) => {
    const request = context.req.raw
    // Where a real application verifies the access token
    if (!runs?.find(request)) resolveDemoSession(request)
    return handler.fetch(request)
  })
  app.onError((thrown, context) => {
    const error = FlowError.from(thrown)
    if (error.category === 'internal') console.error(thrown)
    return context.json(error.toPayload(), errorStatus(error.code) as ContentfulStatusCode)
  })
  return app
}
