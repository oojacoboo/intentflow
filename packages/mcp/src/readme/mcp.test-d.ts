import { readFile } from 'node:fs/promises'
import { createMcpServer, type McpServerOptions } from '@intentflow/mcp'
import { flows } from './flows.test-d.ts'

const html = await readFile(new URL('./dist/view/index.html', import.meta.url), 'utf8')

export const createMcp = (resolveSession: McpServerOptions['resolveSession']) =>
  createMcpServer({
    flows,
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession,
    view: { html },
    // At least 32 random bytes. Leave it out while one process and the memory store will do
    secret: process.env.MCP_SECRET,
  })
