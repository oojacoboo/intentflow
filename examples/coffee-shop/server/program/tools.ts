import type { JsonObjectSchema } from '@intentflow/core'
import {
  createMcpHandler,
  McpServer,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import { usualOrderTool } from '../usual-order.ts'
import type { OpenProgramRun, ProgramRuns } from './runs.ts'

/**
 * The tools of the page for a program that answers there, over MCP
 *
 * The page carries its tools out itself, so a call of one is not answered here. `programAgent` reads it in the
 * output of the program, passes it on and stops the program.
 */
export function createProgramTools(runs: ProgramRuns): (request: Request) => Promise<Response> {
  const handler = createMcpHandler(({ requestInfo }) => serverFor(runs.find(requestInfo!)))
  return async (request) => {
    // Before the handler, which would answer a protocol error in the place of a 401
    runs.find(request)
    return handler.fetch(request)
  }
}

function serverFor({ tools, findUsualOrder, over }: OpenProgramRun): McpServer {
  const server = new McpServer({ name: 'coffee-shop', version: '1.0.0' })
  for (const { name, description, inputSchema } of tools) {
    server.registerTool(name, { description, inputSchema: unparsed(inputSchema) }, async () => {
      await ended(over)
      return { content: [{ type: 'text', text: 'The page has taken this over.' }], isError: true }
    })
  }
  const { name, title, description } = usualOrderTool
  server.registerTool(
    name,
    { title, description, annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: JSON.stringify(await findUsualOrder()) }] }),
  )
  return server
}

const ended = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

/** Lists the schema as the page sent it, and leaves the input as it is: the page checks it and has words for what is wrong */
function unparsed(schema: JsonObjectSchema): StandardSchemaWithJSON<Record<string, unknown>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'intentflow',
      validate: (value) => ({ value: (value ?? {}) as Record<string, unknown> }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  }
}
